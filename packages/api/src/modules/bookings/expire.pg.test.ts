import { randomUUID } from "node:crypto";

import type { AuditContext } from "@site-saathi/db";
import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import type { SiteEvent } from "../../lib/events";
import { liveKeys } from "../../lib/live";
import type { Valkey } from "../../lib/valkey";
import { callerFor as callerWith } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryJobs } from "../../test/memory-jobs";
import { memoryLive } from "../../test/memory-live";
import { expireDueHolds, expireHold, publishExpiry } from "./expire";
import { HOLD_EXPIRE_JOB, holdExpireJobId } from "./jobs";

// Spec 0016, milestone 1: every hold gets a deadline, ends on its own at it, and is refused everywhere once it passes.
// Against real Postgres, as the app login. Every past due hold here is made past due by the fixture client, and the
// sweep runs only in this file, so other files never see a past due hold.
const app = createTestClient({ poolMax: 8 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

const JOB: AuditContext = { actorType: "system", actorId: "job:holds:holds.expire", action: "job:holds:holds.expire" };
const SWEEP: AuditContext = { actorType: "system", actorId: "job:maintenance:sweep", action: "job:maintenance:sweep" };

let w: BookingWorld;
let live: ReturnType<typeof memoryLive>;
let jobs: ReturnType<typeof memoryJobs>;

beforeEach(async () => {
  w = await createBookingWorld(fixtures, { plotCount: 8 });
  live = memoryLive();
  jobs = memoryJobs();
});

const as = (userId: string) => callerWith(resolver, userId, live.live, jobs.jobs).caller;
const plot = (n: number) => w.plots[n - 1]!;
const holdRow = (id: string) => fixtures.hold.findUniqueOrThrow({ where: { id } });
const plotRow = (id: string) => fixtures.plot.findUniqueOrThrow({ where: { id } });
const target = (holdId: string) => ({ tenantId: w.t1, siteId: w.siteA, holdId });

async function claim(userId: string, n: number) {
  const result = await as(userId).holds.claim({ siteId: w.siteA, plotId: plot(n).id });
  if (result.outcome !== "held") throw new Error(`claim ${n}: ${result.outcome}`);
  return result.hold;
}

/** Moves a hold's deadline by SQL, as if that much time had passed: `ms` before Postgres's clock now (or after, < 0). */
async function pastDue(holdId: string, ms = 1) {
  await fixtures.$executeRaw`
    UPDATE hold SET expires_at = date_trunc('milliseconds', clock_timestamp()) - make_interval(secs => ${ms / 1000}::float8)
    WHERE id = ${holdId}::uuid`;
}

/** A Valkey stand in that records the snapshot deletes and the events published. */
function recordingPublisher() {
  const deleted: string[] = [];
  const events: SiteEvent[] = [];
  const publisher = {
    async del(key: string) {
      deleted.push(key);
      return 1;
    },
    async publish(_channel: string, message: string) {
      events.push(JSON.parse(message) as SiteEvent);
      return 1;
    },
  } as unknown as Valkey;
  return { publisher, deleted, events };
}

describe("a new hold's deadline (AC-1)", () => {
  it("gives a claim the site's hold length from Postgres's clock and enqueues its expiry job after commit", async () => {
    const hold = await claim(w.customer1.userId, 1);

    const row = await holdRow(hold.id);
    expect(row.expiresAt).toEqual(hold.expiresAt);
    expect(row.expiresAt!.getTime() - row.createdAt.getTime()).toBeGreaterThan(119 * 60_000);
    expect(row.expiresAt!.getTime() - row.createdAt.getTime()).toBeLessThan(121 * 60_000);
    expect(jobs.added).toEqual([
      {
        queue: "holds",
        name: HOLD_EXPIRE_JOB,
        data: { tenantId: w.t1, siteId: w.siteA, holdId: hold.id },
        id: holdExpireJobId(hold.id, hold.expiresAt),
        // Both ends of the delay are Postgres's clock, read by the insert itself.
        delayMs: 120 * 60_000,
      },
    ]);
  });

  it("uses the site's length at the time, so a later change reaches only holds that start afterwards", async () => {
    await fixtures.site.update({ where: { id: w.siteA }, data: { holdMinutes: 30 } });
    const first = await as(w.staffA).holds.createForBuyer({
      siteId: w.siteA,
      plotId: plot(1).id,
      buyer: { mobile: "9000016001", name: "Deadline Buyer One" },
    });
    await fixtures.site.update({ where: { id: w.siteA }, data: { holdMinutes: 10 } });
    const second = await as(w.staffA).holds.createForBuyer({
      siteId: w.siteA,
      plotId: plot(2).id,
      buyer: { mobile: "9000016002", name: "Deadline Buyer Two" },
    });
    if (first.outcome !== "held" || second.outcome !== "held") throw new Error("expected two holds");

    expect(jobs.added.map((job) => job.delayMs)).toEqual([30 * 60_000, 10 * 60_000]);
    const [firstRow, secondRow] = await Promise.all([holdRow(first.hold.id), holdRow(second.hold.id)]);
    expect(firstRow.expiresAt).toEqual(first.hold.expiresAt);
    expect(firstRow.expiresAt!.getTime() - firstRow.createdAt.getTime()).toBeGreaterThan(29 * 60_000);
    expect(secondRow.expiresAt!.getTime() - secondRow.createdAt.getTime()).toBeLessThan(11 * 60_000);
  });

  it("gives an approved reserved plot request's hold the site's length and its job", async () => {
    await as(w.admin1).plots.setAside({
      siteId: w.siteA,
      plotIds: [plot(3).id],
      target: { status: "reserved", reason: "vip" },
    });
    const sent = await as(w.customer1.userId).requests.create({ siteId: w.siteA, plotId: plot(3).id });
    if (sent.outcome !== "sent") throw new Error(`expected sent, got ${sent.outcome}`);

    const decided = await as(w.admin1).requests.decide({
      siteId: w.siteA,
      requestId: sent.request.id,
      decision: "approve",
    });

    if (decided.outcome !== "approved") throw new Error(`expected approved, got ${decided.outcome}`);
    const row = await holdRow(decided.holdId);
    expect(row.expiresAt).not.toBeNull();
    expect(jobs.added).toEqual([
      expect.objectContaining({ id: holdExpireJobId(decided.holdId, row.expiresAt!), delayMs: 120 * 60_000 }),
    ]);
  });

  it("enqueues nothing for a refused hold", async () => {
    await claim(w.customer1.userId, 1);
    jobs.added.length = 0;

    expect(await as(w.customer2.userId).holds.claim({ siteId: w.siteA, plotId: plot(1).id })).toMatchObject({
      outcome: "just_taken",
    });
    expect(jobs.added).toEqual([]);
  });

  it("refuses an active hold with no deadline at the database", async () => {
    const statement = fixtures.$executeRaw`
      INSERT INTO hold (tenant_id, site_id, plot_id, customer_id, kind, held_by)
      VALUES (${w.t1}::uuid, ${w.siteA}::uuid, ${plot(4).id}::uuid, ${w.customer1.customerId}::uuid, 'manual', 'x')`;
    await expect(statement).rejects.toMatchObject({
      meta: {
        driverAdapterError: {
          cause: { originalCode: "23514", originalMessage: expect.stringContaining('"hold_active_has_expiry"') },
        },
      },
    });
  });
});

describe("expireHold (AC-2)", () => {
  it("ends a past due hold as expired under the job's actor and frees its plot, keeping its buyer and broker", async () => {
    await fixtures.brokerAllocation.create({
      data: { tenantId: w.t1, siteId: w.siteA, plotId: plot(1).id, brokerId: w.multi, exclusive: true },
    });
    const held = await as(w.multi).holds.createForBuyer({
      siteId: w.siteA,
      plotId: plot(1).id,
      buyer: { mobile: "9000016003", name: "Broker Buyer" },
    });
    if (held.outcome !== "held") throw new Error(`expected held, got ${held.outcome}`);
    const before = await plotRow(plot(1).id);
    const { customerId } = await holdRow(held.hold.id);
    await pastDue(held.hold.id);

    const result = await expireHold(app, JOB, target(held.hold.id));

    expect(result).toMatchObject({ outcome: "expired", plot: { id: plot(1).id, status: "available" } });
    if (result.outcome !== "expired") throw new Error("expected expired");
    expect(result.endedAt.getTime()).toBeGreaterThanOrEqual(result.expiresAt.getTime());
    expect(await holdRow(held.hold.id)).toMatchObject({
      status: "expired",
      endedBy: "job:holds:holds.expire",
      releaseReason: null,
      brokerId: w.multi,
      customerId,
    });
    expect(await plotRow(plot(1).id)).toMatchObject({
      status: "available",
      statusVersion: before.statusVersion + 1,
    });
    const entries = await fixtures.auditEvent.findMany({
      where: {
        OR: [
          { entityType: "hold", entityId: held.hold.id, op: "update" },
          { entityType: "plot", entityId: plot(1).id, op: "update" },
        ],
        action: "hold.expire",
      },
      orderBy: { seq: "asc" },
    });
    expect(entries.map((entry) => [entry.entityType, entry.actorType, entry.actorId])).toEqual([
      ["hold", "system", "job:holds:holds.expire"],
      ["plot", "system", "job:holds:holds.expire"],
    ]);
  });

  it("returns a hold from a Reserved plot to Reserved with its reason", async () => {
    await as(w.admin1).plots.setAside({
      siteId: w.siteA,
      plotIds: [plot(2).id],
      target: { status: "reserved", reason: "vip", note: "Kept for the family" },
    });
    const held = await as(w.admin1).holds.createForBuyer({
      siteId: w.siteA,
      plotId: plot(2).id,
      buyer: { mobile: "9000016004", name: "Reserved Buyer" },
    });
    if (held.outcome !== "held") throw new Error(`expected held, got ${held.outcome}`);
    await pastDue(held.hold.id);

    expect(await expireHold(app, JOB, target(held.hold.id))).toMatchObject({
      outcome: "expired",
      plot: { status: "reserved" },
    });
    expect(await plotRow(plot(2).id)).toMatchObject({
      status: "reserved",
      reservedReason: "vip",
      reservedNote: "Kept for the family",
    });
  });

  it("answers not_due for a deadline still ahead and already_ended for a released hold, writing nothing", async () => {
    const hold = await claim(w.customer1.userId, 3);
    const before = await holdRow(hold.id);

    expect(await expireHold(app, JOB, target(hold.id))).toEqual({
      outcome: "not_due",
      expiresAt: hold.expiresAt,
      now: expect.any(Date),
    });
    expect(await holdRow(hold.id)).toEqual(before);

    await as(w.staffA).holds.release({ siteId: w.siteA, holdId: hold.id, reason: "no_cash" });
    expect(await expireHold(app, JOB, target(hold.id))).toEqual({ outcome: "already_ended" });
  });

  it("publishes the plot's status and holds.changed after commit, with no deadline on either", async () => {
    const hold = await claim(w.customer1.userId, 4);
    await pastDue(hold.id);
    const result = await expireHold(app, JOB, target(hold.id));
    if (result.outcome !== "expired") throw new Error("expected expired");
    const { publisher, deleted, events } = recordingPublisher();

    expect(await publishExpiry(publisher, w.siteA, result.plot)).toEqual([]);

    expect(deleted).toEqual([liveKeys.snapshot(w.siteA)]);
    expect(events).toEqual([
      {
        type: "plot.status",
        siteId: w.siteA,
        plotId: plot(4).id,
        status: "available",
        statusVersion: result.plot.statusVersion,
        at: expect.any(String),
      },
      { type: "holds.changed", siteId: w.siteA, at: expect.any(String) },
    ]);
  });
});

describe("the minute sweep's hold pass (AC-2)", () => {
  it("ends past due holds under the sweep's actor and arms the jobs of holds due within 2 minutes", async () => {
    const [late, soon, later] = [
      await claim(w.customer1.userId, 1),
      await claim(w.customer2.userId, 2),
      (
        await as(w.staffA).holds.createForBuyer({
          siteId: w.siteA,
          plotId: plot(3).id,
          buyer: { mobile: "9000016005", name: "Later Buyer" },
        })
      ).outcome,
    ];
    if (later !== "held") throw new Error("expected a third hold");
    await pastDue(late.id, 5_000);
    await pastDue(soon.id, -60_000);
    const { publisher, events } = recordingPublisher();
    const armed = memoryJobs();

    const result = await expireDueHolds(app, SWEEP, { publisher, jobs: armed.jobs });

    expect(result.errors).toEqual([]);
    expect(result.expired).toBeGreaterThanOrEqual(1);
    expect(await holdRow(late.id)).toMatchObject({ status: "expired", endedBy: "job:maintenance:sweep" });
    expect(await plotRow(plot(1).id)).toMatchObject({ status: "available" });
    expect(events).toContainEqual(expect.objectContaining({ type: "plot.status", plotId: plot(1).id }));
    const soonRow = await holdRow(soon.id);
    const mine = armed.added.filter((job) => job.data.siteId === w.siteA);
    expect(mine).toEqual([
      {
        queue: "holds",
        name: HOLD_EXPIRE_JOB,
        data: { tenantId: w.t1, siteId: w.siteA, holdId: soon.id },
        id: holdExpireJobId(soon.id, soonRow.expiresAt!),
        delayMs: expect.any(Number),
      },
    ]);
    expect(mine[0]!.delayMs).toBeGreaterThan(50_000);
    expect(mine[0]!.delayMs).toBeLessThanOrEqual(60_000);
  });

  it("logs a failed enqueue and still ends what is past due", async () => {
    const hold = await claim(w.customer1.userId, 5);
    await pastDue(hold.id);
    const { publisher } = recordingPublisher();
    const failing = {
      add: async () => {
        throw new Error("valkey down");
      },
      removeWaiting: async () => false,
    };

    const result = await expireDueHolds(app, SWEEP, { publisher, jobs: failing });

    expect(await holdRow(hold.id)).toMatchObject({ status: "expired" });
    expect(result.armed).toBe(0);
  });
});

describe("past the deadline, before expiry commits (AC-3)", () => {
  const AMOUNT = 1_00_000_00n;

  it("refuses to book or release the hold, changing nothing", async () => {
    const hold = await claim(w.customer1.userId, 1);
    await pastDue(hold.id);

    expect(
      await as(w.staffA).bookings.create({
        siteId: w.siteA,
        clientRef: randomUUID(),
        source: { kind: "hold", holdId: hold.id },
        expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
        plan: w.planA,
        amountPaise: AMOUNT,
      }),
    ).toEqual({ outcome: "hold_not_active", plotNumber: "1" });
    expect(await as(w.staffA).holds.release({ siteId: w.siteA, holdId: hold.id, reason: "no_cash" })).toEqual({
      outcome: "hold_not_active",
      plotNumber: "1",
    });
    expect(await as(w.customer1.userId).holds.release({ siteId: w.siteA, holdId: hold.id })).toEqual({
      outcome: "hold_not_active",
      plotNumber: "1",
    });
    expect(await holdRow(hold.id)).toMatchObject({ status: "active" });
    expect(await plotRow(plot(1).id)).toMatchObject({ status: "held" });
    expect(await fixtures.booking.count({ where: { siteId: w.siteA } })).toBe(0);
  });

  it("no longer counts the hold toward the buyer cap, and a Book now for another plot needs no desk swap", async () => {
    const hold = await claim(w.customer1.userId, 1);
    await pastDue(hold.id);

    expect(await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: plot(2).id })).toMatchObject({
      outcome: "held",
    });
    expect(
      await as(w.staffA).bookings.create({
        siteId: w.siteA,
        clientRef: randomUUID(),
        source: { kind: "direct", plotId: plot(3).id, buyer: { mobile: "9876543211", name: "Ravi Shah" } },
        expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
        plan: w.planA,
        amountPaise: AMOUNT,
      }),
    ).toMatchObject({ outcome: "booked" });
  });

  it("lets staff Book now on the plot for the same buyer once it is Available again", async () => {
    const hold = await claim(w.customer1.userId, 1);
    await pastDue(hold.id);
    await expireHold(app, JOB, target(hold.id));

    const booked = await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "direct", plotId: plot(1).id, buyer: { mobile: "9876543210", name: "Asha Patel" } },
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise: AMOUNT,
    });

    expect(booked).toMatchObject({ outcome: "booked" });
    expect(await holdRow(hold.id)).toMatchObject({ status: "expired" });
  });

  it("lists the hold with its deadline and Postgres's clock until expiry ends it", async () => {
    const hold = await claim(w.customer1.userId, 1);
    await pastDue(hold.id);
    const row = await holdRow(hold.id);

    const listed = await as(w.staffA).holds.listActive({ siteId: w.siteA, holdId: hold.id });

    expect(listed.holds).toEqual([expect.objectContaining({ id: hold.id, expiresAt: row.expiresAt })]);
    expect(listed.now.getTime()).toBeGreaterThanOrEqual(row.expiresAt!.getTime());
  });
});
