import { randomUUID } from "node:crypto";

import type { Session } from "@site-saathi/auth";
import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { publishTestPriceList } from "@site-saathi/db/test/prices";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import type { Context } from "../../context";
import { router, siteProcedure } from "../../index";
import { callerFor as callerWith, denied, sessionFor } from "../../test/access-world";
import { createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryJobs } from "../../test/memory-jobs";
import { memoryLive } from "../../test/memory-live";
import { PRICE_TAKE_EFFECT_JOB, takeEffectJobId } from "./jobs";
import { publishInput } from "./schema";
import { publishPrices } from "./service";
import { TEST_KYC_KEYS } from "../../test/kyc-keys";
import { memoryFileStore } from "../../test/memory-file-store";

// Spec 0010, milestone 2: scheduled versions, withdraw, discard, and history, against real Postgres.
const app = createTestClient({ poolMax: 10 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

let w: BookingWorld;
let live: ReturnType<typeof memoryLive>;
let jobs: ReturnType<typeof memoryJobs>;

beforeEach(async () => {
  w = await createBookingWorld(fixtures, { plotCount: 3 });
  live = memoryLive();
  jobs = memoryJobs();
});

const as = (userId: string) => callerWith(resolver, userId, live.live, jobs.jobs).caller;
const inMs = (ms: number) => new Date(Date.now() + ms);
const MINUTE = 60_000;

/** A saved draft on site A at this base rate, ready to publish. */
async function savedDraft(baseRatePaisePerSqft: bigint) {
  const admin = as(w.admin1).prices;
  const started = await admin.startDraft({ siteId: w.siteA });
  const saved = await admin.saveDraft({
    siteId: w.siteA,
    priceListId: started.priceListId,
    updatedAt: started.updatedAt,
    note: null,
    baseRatePaisePerSqft,
    premiums: [],
    charges: [],
  });
  if (saved.outcome !== "saved") throw new Error(`save: ${saved.outcome}`);
  return { priceListId: started.priceListId, updatedAt: saved.updatedAt };
}

const publishAt = async (at: Date, rate = 400_000n) =>
  as(w.admin1).prices.publish({ siteId: w.siteA, ...(await savedDraft(rate)), when: { kind: "at", at } });

/** Publish with a 1 second minimum lead, as the spec's time in tests allows, through a site procedure. */
const quickRouter = router({
  publish: siteProcedure("site.set_prices")
    .input(publishInput)
    .mutation(({ ctx, input }) => publishPrices({ ...ctx, scheduleMinLeadSeconds: 1 }, input)),
});
const quickCaller = (userId: string) => {
  const ctx: Context = {
    session: sessionFor(userId) as unknown as Session,
    resolver,
    log: null,
    requestId: `request-${randomUUID()}`,
    live: live.live,
    jobs: jobs.jobs,
    kyc: TEST_KYC_KEYS,
    fileStore: memoryFileStore().store,
    forwardedFor: null,
    selfRegistration: false,
  };
  return quickRouter.createCaller(ctx);
};

describe("publishing at a time (AC-6, AC-7)", () => {
  it("schedules the version, leaves the list in force alone, and adds its delayed job", async () => {
    live.published.length = 0;
    const at = inMs(2 * MINUTE);
    const result = await publishAt(at);

    expect(result).toMatchObject({ outcome: "published", effectiveFrom: at });
    const current = await as(w.customer1.userId).prices.current({ siteId: w.siteA });
    expect(current.list?.id).toBe(w.priceListA);
    const overview = await as(w.admin1).prices.overview({ siteId: w.siteA });
    expect(overview.upcoming).toMatchObject({ version: 2, effectiveFrom: at });
    // Start, save, and publish each tell open Prices pages; nothing tells Plots or the counter yet.
    expect(live.published.at(-1)).toMatchObject({ type: "prices.changed", scope: "versions" });
    expect(live.published.filter((event) => event.type === "prices.changed" && event.scope === "in_force")).toEqual([]);
    const job = jobs.added.find((each) => each.name === PRICE_TAKE_EFFECT_JOB);
    expect(job).toMatchObject({
      queue: "maintenance",
      id: takeEffectJobId(overview.upcoming!.id),
      data: { siteId: w.siteA, priceListId: overview.upcoming!.id },
    });
    expect(job!.delayMs).toBeGreaterThan(2 * MINUTE - 5_000);
    expect(job!.delayMs).toBeLessThanOrEqual(2 * MINUTE);
  });

  it("refuses a time under a minute or over a year ahead with bad_time, and publishes nothing", async () => {
    expect(await publishAt(inMs(10_000))).toEqual({ outcome: "bad_time" });
    expect(await publishAt(inMs(366 * 24 * 60 * MINUTE))).toEqual({ outcome: "bad_time" });
    expect(await fixtures.priceList.count({ where: { siteId: w.siteA, status: "published" } })).toBe(1);
  });

  it("takes effect at its time with no action by anyone, and the one before becomes past", async () => {
    const draft = await savedDraft(400_000n);
    const result = await quickCaller(w.admin1).publish({
      siteId: w.siteA,
      ...draft,
      when: { kind: "at", at: inMs(1_200) },
    });
    expect(result.outcome).toBe("published");
    expect((await as(w.customer1.userId).prices.current({ siteId: w.siteA })).list?.id).toBe(w.priceListA);

    await new Promise((resolve) => setTimeout(resolve, 1_500));

    expect((await as(w.customer1.userId).prices.current({ siteId: w.siteA })).list?.id).toBe(draft.priceListId);
    const history = await as(w.accountant).prices.history({ siteId: w.siteA });
    expect(history.versions.map((version) => version.id)).toEqual([w.priceListA]);
  });

  it("answers upcoming_exists while one is scheduled", async () => {
    await publishAt(inMs(5 * MINUTE));
    const draft = await savedDraft(500_000n);
    expect(await as(w.admin1).prices.publish({ siteId: w.siteA, ...draft, when: { kind: "now" } })).toMatchObject({
      outcome: "upcoming_exists",
    });
  });
});

describe("withdrawing an upcoming version (AC-8)", () => {
  it("withdraws it, removes its job, and it never takes effect", async () => {
    const draft = await savedDraft(400_000n);
    await quickCaller(w.admin1).publish({ siteId: w.siteA, ...draft, when: { kind: "at", at: inMs(1_500) } });
    live.published.length = 0;

    expect(await as(w.admin1).prices.withdraw({ siteId: w.siteA, priceListId: draft.priceListId })).toEqual({
      outcome: "withdrawn",
    });
    expect(jobs.removed).toEqual([{ queue: "maintenance", id: takeEffectJobId(draft.priceListId) }]);
    expect(live.published).toMatchObject([{ type: "prices.changed", scope: "versions" }]);
    await new Promise((resolve) => setTimeout(resolve, 1_700));
    expect((await as(w.customer1.userId).prices.current({ siteId: w.siteA })).list?.id).toBe(w.priceListA);
    expect(await fixtures.priceList.findUniqueOrThrow({ where: { id: draft.priceListId } })).toMatchObject({
      status: "withdrawn",
      withdrawnBy: w.admin1,
    });
  });

  it("answers not_upcoming for the version in force, and refuses anyone but an admin", async () => {
    expect(await as(w.admin1).prices.withdraw({ siteId: w.siteA, priceListId: w.priceListA })).toEqual({
      outcome: "not_upcoming",
    });
    await denied(
      as(w.accountant).prices.withdraw({ siteId: w.siteA, priceListId: w.priceListA }),
      "FORBIDDEN",
      "no_permission",
    );
  });
});

describe("discarding a draft (AC-2, AC-3)", () => {
  it("discards it, never reuses its version number, and refuses a second discard", async () => {
    const draft = await savedDraft(400_000n);

    expect(await as(w.admin1).prices.discard({ siteId: w.siteA, priceListId: draft.priceListId })).toEqual({
      outcome: "discarded",
    });
    expect(await as(w.admin1).prices.discard({ siteId: w.siteA, priceListId: draft.priceListId })).toEqual({
      outcome: "not_draft",
    });
    const next = await as(w.admin1).prices.startDraft({ siteId: w.siteA });
    expect(await as(w.admin1).prices.version({ siteId: w.siteA, priceListId: next.priceListId })).toMatchObject({
      version: 3,
    });
    await denied(
      as(w.accountant).prices.discard({ siteId: w.siteA, priceListId: next.priceListId }),
      "FORBIDDEN",
      "no_permission",
    );
  });
});

describe("history (AC-1)", () => {
  it("lists past, withdrawn, and discarded versions newest first, without the one in force, the upcoming one, or the draft", async () => {
    // v1 (the world's, past once v2 is in force), v2 in force, v3 withdrawn, v4 discarded, v5 upcoming, v6 the draft.
    const v2 = await publishTestPriceList(
      fixtures,
      { tenantId: w.t1, siteId: w.siteA },
      { effectiveFrom: inMs(-MINUTE) },
    );
    const v3 = await savedDraft(300_000n);
    await as(w.admin1).prices.publish({ siteId: w.siteA, ...v3, when: { kind: "at", at: inMs(10 * MINUTE) } });
    await as(w.admin1).prices.withdraw({ siteId: w.siteA, priceListId: v3.priceListId });
    const v4 = await savedDraft(300_000n);
    await as(w.admin1).prices.discard({ siteId: w.siteA, priceListId: v4.priceListId });
    await publishAt(inMs(20 * MINUTE));
    await savedDraft(300_000n);

    const page = await as(w.accountant).prices.history({ siteId: w.siteA });
    expect(page.versions.map((version) => [version.version, version.status])).toEqual([
      [4, "discarded"],
      [3, "withdrawn"],
      [1, "published"],
    ]);
    expect(page.versions[1]).toMatchObject({ withdrawnByName: "admin1" });
    expect(page.nextCursor).toBeNull();
    expect((await as(w.accountant).prices.overview({ siteId: w.siteA })).inForce?.id).toBe(v2.id);

    const first = await as(w.accountant).prices.history({ siteId: w.siteA, limit: 2 });
    expect(first.versions.map((version) => version.version)).toEqual([4, 3]);
    expect(first.nextCursor).toBe(3);
    const second = await as(w.accountant).prices.history({ siteId: w.siteA, limit: 2, cursor: 3 });
    expect(second.versions.map((version) => version.version)).toEqual([1]);
    expect(second.nextCursor).toBeNull();

    await denied(as(w.staffA).prices.history({ siteId: w.siteA }), "FORBIDDEN", "no_permission");
  });
});
