import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor as callerWith, denied } from "../../test/access-world";
import { createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryJobs } from "../../test/memory-jobs";
import { memoryLive } from "../../test/memory-live";
import { holdExpireJobId } from "./jobs";

// Spec 0016, milestone 4: Extend, the site's hold rules, the broker hold cap, and the Ending soonest sort. Against real
// Postgres, as the app login.
const app = createTestClient({ poolMax: 10 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

const MINUTE = 60_000;

let w: BookingWorld;
let live: ReturnType<typeof memoryLive>;
let jobs: ReturnType<typeof memoryJobs>;

beforeEach(async () => {
  w = await createBookingWorld(fixtures, { plotCount: 6 });
  live = memoryLive();
  jobs = memoryJobs();
});

const as = (userId: string) => callerWith(resolver, userId, live.live, jobs.jobs).caller;
const plot = (n: number) => w.plots[n - 1]!;
const holdRow = (id: string) => fixtures.hold.findUniqueOrThrow({ where: { id } });

async function claim(userId: string, n: number) {
  const result = await as(userId).holds.claim({ siteId: w.siteA, plotId: plot(n).id });
  if (result.outcome !== "held") throw new Error(`claim ${n}: ${result.outcome}`);
  return result.hold;
}

const extend = (holdId: string, expiresAt: Date, note = "Buyer travelling from Surat", userId = w.admin1) =>
  as(userId).holds.extend({ siteId: w.siteA, holdId, expiresAt, note });

describe("holds.extend (AC-6)", () => {
  it("moves the deadline later with a note, records the extension, and enqueues the new expiry job", async () => {
    const hold = await claim(w.customer1.userId, 1);
    const later = new Date(hold.expiresAt.getTime() + 60 * MINUTE);
    jobs.added.length = 0;
    live.published.length = 0;

    expect(await extend(hold.id, later)).toEqual({ outcome: "extended", expiresAt: later });

    expect((await holdRow(hold.id)).expiresAt).toEqual(later);
    expect(await fixtures.holdExtension.findMany({ where: { holdId: hold.id } })).toEqual([
      expect.objectContaining({
        fromExpiresAt: hold.expiresAt,
        toExpiresAt: later,
        note: "Buyer travelling from Surat",
        createdBy: w.admin1,
      }),
    ]);
    expect(jobs.added).toEqual([expect.objectContaining({ id: holdExpireJobId(hold.id, later) })]);
    expect(live.published).toEqual([{ type: "holds.changed", siteId: w.siteA, at: expect.any(String) }]);
    const listed = await as(w.staffA).holds.listActive({ siteId: w.siteA, holdId: hold.id });
    expect(listed.holds[0]?.extensions).toEqual([
      {
        fromExpiresAt: hold.expiresAt,
        toExpiresAt: later,
        note: "Buyer travelling from Surat",
        by: { id: w.admin1, name: expect.any(String) },
        at: expect.any(Date),
      },
    ]);
    // Only this hold's extension: other test files write `hold.extend` rows into the same database.
    const extensions = await fixtures.holdExtension.findMany({ where: { holdId: hold.id }, select: { id: true } });
    const entries = await fixtures.auditEvent.findMany({
      where: {
        entityType: "hold_extension",
        entityId: { in: extensions.map((extension) => extension.id) },
        action: "hold.extend",
      },
      select: { entityId: true },
    });
    expect(entries).toHaveLength(1);
  });

  it("answers not_later with the current deadline, and too_far with the latest allowed", async () => {
    const hold = await claim(w.customer1.userId, 1);

    expect(await extend(hold.id, new Date(hold.expiresAt.getTime() - MINUTE))).toEqual({
      outcome: "not_later",
      expiresAt: hold.expiresAt,
    });
    const farOff = new Date(hold.expiresAt.getTime() + 49 * 60 * MINUTE);
    const answer = await extend(hold.id, farOff);
    expect(answer).toMatchObject({ outcome: "too_far" });
    if (answer.outcome !== "too_far") throw new Error("expected too_far");
    // Now plus the site's 48 hour token length.
    expect(answer.latest.getTime() - Date.now()).toBeGreaterThan(47 * 60 * MINUTE);
    expect(await fixtures.holdExtension.count({ where: { holdId: hold.id } })).toBe(0);
  });

  it("is a builder admin's only, needs a note, and refuses a hold past its deadline", async () => {
    const hold = await claim(w.customer1.userId, 1);
    const later = new Date(hold.expiresAt.getTime() + MINUTE);

    await denied(extend(hold.id, later, "Staff try", w.staffA), "FORBIDDEN", "no_permission");
    await denied(extend(hold.id, later, "   "), "BAD_REQUEST");
    await fixtures.$executeRaw`
      UPDATE hold SET expires_at = date_trunc('milliseconds', clock_timestamp()) - interval '1 millisecond'
      WHERE id = ${hold.id}::uuid`;
    expect(await extend(hold.id, new Date(Date.now() + 60 * MINUTE))).toEqual({
      outcome: "hold_not_active",
      plotNumber: "1",
    });
  });
});

describe("sites.setHoldRules (AC-11)", () => {
  const RULES = { holdMinutes: 30, tokenHoldMinutes: 24 * 60, tokenPaise: 5_000_00n, brokerHoldCap: 3 };

  it("saves the rules, shows them on the profile, and reaches only holds that start afterwards", async () => {
    const before = await claim(w.customer1.userId, 1);

    expect(await as(w.admin1).sites.setHoldRules({ siteId: w.siteA, ...RULES })).toEqual({ outcome: "saved" });

    expect((await as(w.staffA).sites.profile({ siteId: w.siteA })).holdRules).toEqual(RULES);
    expect((await holdRow(before.id)).expiresAt).toEqual(before.expiresAt);
    const after = await claim(w.customer2.userId, 2);
    const row = await holdRow(after.id);
    expect(row.expiresAt!.getTime() - row.createdAt.getTime()).toBeLessThan(31 * MINUTE);
    const audited = await fixtures.auditEvent.findMany({
      where: { entityType: "site", entityId: w.siteA, action: "site.edit" },
    });
    expect(audited.length).toBeGreaterThan(0);
  });

  it("refuses staff, a token length below the hold length, and a Closed site", async () => {
    await denied(as(w.staffA).sites.setHoldRules({ siteId: w.siteA, ...RULES }), "FORBIDDEN", "no_permission");
    await denied(
      as(w.admin1).sites.setHoldRules({ siteId: w.siteA, ...RULES, holdMinutes: 120, tokenHoldMinutes: 60 }),
      "BAD_REQUEST",
    );
    await expect(
      fixtures.$executeRaw`UPDATE site SET hold_minutes = 120, token_hold_minutes = 60 WHERE id = ${w.siteA}::uuid`,
    ).rejects.toMatchObject({
      meta: {
        driverAdapterError: { cause: { originalMessage: expect.stringContaining("site_token_hold_not_shorter") } },
      },
    });

    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "closed" } });
    await denied(as(w.admin1).sites.setHoldRules({ siteId: w.siteA, ...RULES }), "PRECONDITION_FAILED", "site_closed");
  });
});

describe("the broker hold cap (AC-12)", () => {
  beforeEach(async () => {
    await fixtures.site.update({ where: { id: w.siteA }, data: { brokerHoldCap: 2 } });
    for (const n of [1, 2, 3, 4]) {
      await fixtures.brokerAllocation.create({
        data: { tenantId: w.t1, siteId: w.siteA, plotId: plot(n).id, brokerId: w.multi, exclusive: true },
      });
    }
  });

  const brokerHold = (n: number) =>
    as(w.multi).holds.createForBuyer({
      siteId: w.siteA,
      plotId: plot(n).id,
      buyer: { mobile: `90000164${String(n).padStart(2, "0")}`, name: `Cap Buyer ${n}` },
    });

  it("refuses a broker's own hold at the cap, while staff can still credit them, and a past due hold stops counting", async () => {
    expect(await brokerHold(1)).toMatchObject({ outcome: "held" });
    expect(await brokerHold(2)).toMatchObject({ outcome: "held" });

    expect(await brokerHold(3)).toEqual({ outcome: "broker_hold_cap", cap: 2 });
    expect(
      await as(w.staffA).holds.createForBuyer({
        siteId: w.siteA,
        plotId: plot(3).id,
        buyer: { mobile: "9000016499", name: "Staff Buyer" },
        brokerId: w.multi,
      }),
    ).toMatchObject({ outcome: "held" });

    const first = await fixtures.hold.findFirstOrThrow({ where: { plotId: plot(1).id, status: "active" } });
    const second = await fixtures.hold.findFirstOrThrow({ where: { plotId: plot(2).id, status: "active" } });
    for (const id of [first.id, second.id]) {
      await fixtures.$executeRaw`
        UPDATE hold SET expires_at = date_trunc('milliseconds', clock_timestamp()) - interval '1 millisecond'
        WHERE id = ${id}::uuid`;
    }
    // Only the staff hold crediting them still counts, so one more of their own fits.
    expect(await brokerHold(4)).toMatchObject({ outcome: "held" });
  });
});

describe("holds.listActive sorts (AC-13)", () => {
  it("orders by the soonest deadline with its own cursor, and refuses a cursor of the other sort", async () => {
    const first = await claim(w.customer1.userId, 1);
    const second = await claim(w.customer2.userId, 2);
    await extend(first.id, new Date(first.expiresAt.getTime() + 30 * MINUTE));

    const page = await as(w.staffA).holds.listActive({ siteId: w.siteA, sort: "ending", limit: 1 });
    expect(page.holds.map((row) => row.id)).toEqual([second.id]);
    if (!page.nextCursor || !("expiresAt" in page.nextCursor)) throw new Error("expected a deadline cursor");
    const next = await as(w.staffA).holds.listActive({
      siteId: w.siteA,
      sort: "ending",
      limit: 1,
      cursor: page.nextCursor,
    });
    expect(next.holds.map((row) => row.id)).toEqual([first.id]);

    await denied(
      as(w.staffA).holds.listActive({
        siteId: w.siteA,
        sort: "newest",
        cursor: { expiresAt: new Date(), id: randomUUID() },
      }),
      "BAD_REQUEST",
    );
  });
});
