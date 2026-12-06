import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { publishTestPriceList } from "@site-saathi/db/test/prices";
import { TRPCError } from "@trpc/server";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor, denied } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryJobs } from "../../test/memory-jobs";
import { memoryLive } from "../../test/memory-live";
import { EMPTY_DOC } from "../maps/doc";

// Spec 0012, AC-14, against real Postgres as the app login: on a Closed site every setup write answers `site_closed`
// and writes nothing, while collecting money, changing a booking's plan, and dating a stage keep working. What each
// write needs (a draft, a booking) is made while the site is open; the test then closes it directly, since the moves
// that get there are sites.pg.test.ts's. The profile cards' refusals are in record.pg.test.ts and owners.pg.test.ts.
const app = createTestClient({ poolMax: 10 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

let w: BookingWorld;

beforeEach(async () => {
  w = await createBookingWorld(fixtures, { plotCount: 3 });
});

const as = (userId: string) => callerFor(resolver, userId, memoryLive().live, memoryJobs().jobs).caller;

const closeA = () => fixtures.site.update({ where: { id: w.siteA }, data: { status: "closed" } });

/** A layout plan upload on site A, as the files route stores it. */
async function storedFile(kind: "layout_plan" | "layout_background") {
  const id = randomUUID();
  await fixtures.storedFile.create({
    data: {
      id,
      key: `${w.t1}/${w.siteA}/${kind}/${id}.png`,
      kind,
      size: 1,
      mime: "image/png",
      sha256: "0".repeat(64),
      tenantId: w.t1,
      siteId: w.siteA,
    },
  });
  return id;
}

/**
 * Everything a setup write on site A acts on, made while the site is open: a prepared map draft locked by admin1, a
 * price list draft, an upcoming price list version, a second payment plan, and a stage.
 */
async function setupOnOpenSite() {
  const admin = as(w.admin1);
  const { layoutMapId } = await admin.maps.startDraft({
    siteId: w.siteA,
    from: { kind: "upload", sourceFileId: await storedFile("layout_plan") },
  });
  // What the worker's prepare job leaves behind, so a save reaches its transaction.
  await fixtures.layoutMap.update({
    where: { id: layoutMapId },
    data: {
      prepStatus: "ready",
      backgroundFileId: await storedFile("layout_background"),
      canvasWidth: 1000,
      canvasHeight: 800,
    },
  });
  const { lockToken } = await admin.maps.lock({ siteId: w.siteA, layoutMapId });
  // Before the draft: the helper publishes through a draft of its own, and a site keeps one draft at a time.
  const upcoming = await publishTestPriceList(
    fixtures,
    { tenantId: w.t1, siteId: w.siteA },
    { effectiveFrom: new Date(Date.now() + 3_600_000) },
  );
  const priceDraft = await admin.prices.startDraft({ siteId: w.siteA });
  const spare = await fixtures.paymentPlan.create({
    data: {
      tenantId: w.t1,
      siteId: w.siteA,
      name: "Pay in 30 days",
      type: "full_payment",
      rules: { discountBp: 0, dueDays: 30 },
    },
    select: { id: true, version: true },
  });
  const created = await admin.milestones.create({ siteId: w.siteA, name: "Boundary wall" });
  if (created.outcome !== "saved") throw new Error(`stage: ${created.outcome}`);
  return { layoutMapId, lockToken, priceDraft, upcoming, spare, stageId: created.stage.id };
}

/** What a call answered, in words a list of expectations can name: an error's code and reason, or the outcome. */
const answerOf = (call: Promise<unknown>): Promise<string> =>
  call.then(
    (result) => `answered ${(result as { outcome?: string }).outcome ?? "with no outcome"}`,
    (error: unknown) =>
      error instanceof TRPCError
        ? `${error.code} ${(error.cause as { reason?: string } | undefined)?.reason ?? "with no reason"}`
        : String(error),
  );

/** The rows setup writes would change: a refusal must leave every one as it was. */
const setupRowsOfA = async () => ({
  site: await fixtures.site.findUniqueOrThrow({ where: { id: w.siteA } }),
  maps: await fixtures.layoutMap.findMany({ where: { siteId: w.siteA }, orderBy: { id: "asc" } }),
  lists: await fixtures.priceList.findMany({ where: { siteId: w.siteA }, orderBy: { id: "asc" } }),
  plans: await fixtures.paymentPlan.findMany({ where: { siteId: w.siteA }, orderBy: { id: "asc" } }),
  stages: await fixtures.siteMilestone.findMany({ where: { siteId: w.siteA }, orderBy: { id: "asc" } }),
});

describe("a Closed site's setup writes (AC-14)", () => {
  it("refuses every map, price, payment plan, stage, and Show plan write with site_closed, writing nothing", async () => {
    const setup = await setupOnOpenSite();
    await closeA();
    const before = await setupRowsOfA();

    const admin = as(w.admin1);
    const siteId = w.siteA;
    const map = { siteId, layoutMapId: setup.layoutMapId, lockToken: setup.lockToken, baseRevision: 0 };
    const priceDraft = { priceListId: setup.priceDraft.priceListId, updatedAt: setup.priceDraft.updatedAt };
    const rules = { discountBp: 0, dueDays: 15 };
    const writes = {
      "maps.startDraft (upload)": () =>
        admin.maps.startDraft({ siteId, from: { kind: "upload", sourceFileId: randomUUID() } }),
      "maps.startDraft (published)": () => admin.maps.startDraft({ siteId, from: { kind: "published" } }),
      "maps.saveDraft": () => admin.maps.saveDraft({ ...map, doc: EMPTY_DOC }),
      "maps.publish": () => admin.maps.publish({ ...map, acknowledgements: [] }),
      "sites.setShowPlan": () => admin.sites.setShowPlan({ siteId, showPlan: false }),
      "prices.startDraft": () => admin.prices.startDraft({ siteId }),
      "prices.saveDraft": () =>
        admin.prices.saveDraft({
          siteId,
          ...priceDraft,
          note: null,
          baseRatePaisePerSqft: 400_000n,
          premiums: [],
          charges: [],
        }),
      "prices.publish": () => admin.prices.publish({ siteId, ...priceDraft, when: { kind: "now" } }),
      "prices.withdraw": () => admin.prices.withdraw({ siteId, priceListId: setup.upcoming.id }),
      "paymentPlans.create": () =>
        admin.paymentPlans.create({ siteId, name: "Closed plan", isDefault: false, type: "full_payment", rules }),
      "paymentPlans.update": () =>
        admin.paymentPlans.update({
          siteId,
          planId: setup.spare.id,
          expectedVersion: setup.spare.version,
          name: "Pay in 45 days",
          isDefault: false,
          type: "full_payment",
          rules,
        }),
      "paymentPlans.setArchived": () =>
        admin.paymentPlans.setArchived({ siteId, planId: setup.spare.id, archived: true }),
      "milestones.create": () => admin.milestones.create({ siteId, name: "Registry" }),
      "milestones.update": () => admin.milestones.update({ siteId, milestoneId: setup.stageId, name: "Wall" }),
      "milestones.archive": () => admin.milestones.archive({ siteId, milestoneId: setup.stageId }),
    };
    const answers: Record<string, string> = {};
    // One at a time, each started inside the loop: a refusal never leaves a later call running unawaited.
    for (const [name, write] of Object.entries(writes)) answers[name] = await answerOf(write());
    expect(answers).toEqual(
      Object.fromEntries(Object.keys(writes).map((name) => [name, "PRECONDITION_FAILED site_closed"])),
    );
    expect(await setupRowsOfA()).toEqual(before);
  });
});

describe("a Closed site's money and stage dates (AC-14)", () => {
  it("still collects payments, changes a booking's plan, and marks a stage reached and undoes it", async () => {
    const setup = await setupOnOpenSite();
    const booked = await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "direct", plotId: w.plots[0]!.id, buyer: { mobile: "9876500001", name: "Buyer" } },
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise: 1_00_000_00n,
    });
    if (booked.outcome !== "booked") throw new Error(`book: ${booked.outcome}`);
    const bookingId = booked.booking.id;
    await closeA();

    const admin = as(w.admin1);
    expect(
      await as(w.staffA).payments.collect({
        siteId: w.siteA,
        bookingId,
        clientRef: randomUUID(),
        amountPaise: 50_000_00n,
      }),
    ).toMatchObject({ outcome: "collected" });
    expect(
      await admin.bookings.changePlan({
        siteId: w.siteA,
        bookingId,
        expectedPlanSeq: 1,
        target: { kind: "site_plan", planId: setup.spare.id, expectedVersion: setup.spare.version },
        reason: "Buyer asked for more time",
      }),
    ).toMatchObject({ outcome: "changed", planSeq: 2 });

    const { today } = await admin.paymentPlans.overview({ siteId: w.siteA });
    expect(
      await admin.milestones.markReached({ siteId: w.siteA, milestoneId: setup.stageId, reachedOn: today }),
    ).toEqual({ outcome: "reached", rowsDated: 0 });
    expect(
      await admin.milestones.undo({ siteId: w.siteA, milestoneId: setup.stageId, reason: "Marked too early" }),
    ).toEqual({ outcome: "undone", rowsCleared: 0 });

    // Claims, holds, and bookings stay refused (spec 0005).
    await denied(
      as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: w.plots[1]!.id }),
      "PRECONDITION_FAILED",
      "site_not_open",
    );
  });
});
