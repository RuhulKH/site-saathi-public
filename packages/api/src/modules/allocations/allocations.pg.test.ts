import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient, markSoftDeleted } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor as callerWith, denied, loggedText } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";
import { expireAllocations } from "./sweep";

// Spec 0015: an admin allocates plots to brokers, a broker holds one of theirs for a buyer, staff book it with the
// broker's credit, and every other broker, expired, or removed plot is refused. Against real Postgres, as the app
// login. The races (AC-16) live in allocations-races.pg.test.ts.
const app = createTestClient({ poolMax: 8 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

let w: BookingWorld;
let live: ReturnType<typeof memoryLive>;
/** A second broker on site A; `w.multi` is the first. */
let broker2: string;

async function addBroker(siteId: string, name: string): Promise<string> {
  const id = (
    await fixtures.user.create({ data: { id: randomUUID(), name, email: `${name}-${randomUUID()}@example.test` } })
  ).id;
  await fixtures.siteMember.create({ data: { tenantId: w.t1, siteId, userId: id, role: "broker" } });
  return id;
}

beforeEach(async () => {
  w = await createBookingWorld(fixtures);
  live = memoryLive();
  broker2 = await addBroker(w.siteA, "Broker Two");
});

const as = (userId: string) => callerWith(resolver, userId, live.live).caller;
const plotId = (n: number) => w.plots[n - 1]!.id;
const HOUR = 60 * 60 * 1000;

const allocate = (
  plotIds: string[],
  brokerId: string,
  { exclusive = true, expiresAt }: { exclusive?: boolean; expiresAt?: Date } = {},
) => as(w.admin1).allocations.allocate({ siteId: w.siteA, plotIds, brokerId, exclusive, expiresAt });

const brokerHold = (brokerId: string, plot: string, mobile = "9000000101") =>
  as(brokerId).holds.createForBuyer({ siteId: w.siteA, plotId: plot, buyer: { mobile, name: "Field Buyer" } });

/** Every row on a plot, oldest first. */
const rowsOn = (plot: string) =>
  fixtures.brokerAllocation.findMany({ where: { plotId: plot }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

const liveRowsOn = async (plot: string) => (await rowsOn(plot)).filter((row) => row.endedAt === null);

/** An unended row written directly, for states the app cannot reach at once (an expiry already passed). */
const insertRow = (plot: string, brokerId: string, fields: { exclusive?: boolean; expiresAt?: Date } = {}) =>
  fixtures.brokerAllocation.create({
    data: { tenantId: w.t1, siteId: w.siteA, plotId: plot, brokerId, exclusive: fields.exclusive ?? true, ...fields },
  });

async function heldId(result: Promise<unknown>): Promise<string> {
  const held = (await result) as { outcome: string; hold?: { id: string } };
  if (held.outcome !== "held" || !held.hold) throw new Error(`expected held, got ${held.outcome}`);
  return held.hold.id;
}

/**
 * What a failed commit says: a deferred trigger fails at COMMIT, so the text is in the message rather than a driver
 * cause. Tests match the trigger's own words ("…: plot"), which the quoted calling source never contains.
 */
function commitFailure(error: unknown): string {
  const { meta, message } = error as { meta?: unknown; message?: string };
  return `${JSON.stringify(meta ?? null)} ${message ?? ""}`;
}

describe("allocations.allocate, Exclusive (AC-1, AC-17)", () => {
  it("gives the eligible picked plots to the broker in one audited save, skips the rest, and tells every screen", async () => {
    await fixtures.plot.update({ where: { id: plotId(3) }, data: { status: "booked" } });
    const gone = randomUUID();

    const saved = await allocate([plotId(1), plotId(2), plotId(3), gone], w.multi);

    expect(saved).toEqual({
      outcome: "saved",
      added: ["1", "2"],
      updated: [],
      unchanged: [],
      expiryCleared: [],
      skipped: [
        { plotId: plotId(3), number: "3", reason: "not_eligible", status: "booked" },
        { plotId: gone, number: null, reason: "not_found", status: null },
      ],
      replaced: [],
      madeShared: [],
    });
    expect(await liveRowsOn(plotId(1))).toEqual([
      expect.objectContaining({
        brokerId: w.multi,
        exclusive: true,
        expiresAt: null,
        createdBy: w.admin1,
        updatedBy: w.admin1,
      }),
    ]);
    expect(await rowsOn(plotId(3))).toEqual([]);
    expect(live.published).toEqual([{ type: "allocations.changed", siteId: w.siteA, at: expect.any(String) }]);
    const entries = await fixtures.auditEvent.findMany({
      where: { entityType: "broker_allocation", siteId: w.siteA },
    });
    expect(entries.map((entry) => [entry.action, entry.actorId, entry.op])).toEqual([
      ["plot.assign_broker", w.admin1, "insert"],
      ["plot.assign_broker", w.admin1, "insert"],
    ]);
  });

  it("allocates a Held plot too, and saving the same again changes nothing and tells nobody", async () => {
    await heldId(
      as(w.staffA).holds.createForBuyer({
        siteId: w.siteA,
        plotId: plotId(1),
        buyer: { mobile: "9000000201", name: "Walk In" },
      }),
    );
    await allocate([plotId(1)], w.multi);
    live.published.length = 0;

    const again = await allocate([plotId(1)], w.multi);

    expect(again).toMatchObject({ outcome: "saved", added: [], unchanged: ["1"] });
    expect(live.published).toEqual([]);
  });

  it("refuses a user who is not a live broker member of the site, and writes nothing", async () => {
    for (const brokerId of [w.staffA, w.customer1.userId, randomUUID()]) {
      expect(await allocate([plotId(1)], brokerId)).toEqual({ outcome: "broker_not_member" });
    }
    const left = await fixtures.siteMember.findFirstOrThrow({ where: { userId: broker2, siteId: w.siteA } });
    await markSoftDeleted(fixtures, "site_member", left.id, w.admin1);
    expect(await allocate([plotId(1)], broker2)).toEqual({ outcome: "broker_not_member" });
    expect(await rowsOn(plotId(1))).toEqual([]);
  });

  it("is a builder admin's alone", async () => {
    for (const userId of [w.staffA, w.multi, w.owner, w.accountant, w.customer1.userId]) {
      await denied(
        as(userId).allocations.allocate({ siteId: w.siteA, plotIds: [plotId(1)], brokerId: w.multi, exclusive: true }),
        "FORBIDDEN",
        "no_permission",
      );
      await denied(
        as(userId).allocations.remove({ siteId: w.siteA, plotIds: [plotId(1)], brokerId: null }),
        "FORBIDDEN",
        "no_permission",
      );
    }
  });

  it("logs ids and counts only, never a broker's name", async () => {
    const { caller, calls } = callerWith(resolver, w.admin1, live.live);
    await caller.allocations.allocate({ siteId: w.siteA, plotIds: [plotId(1)], brokerId: broker2, exclusive: false });
    expect(calls).toContainEqual({
      method: "set",
      args: [
        {
          allocations: expect.objectContaining({
            action: "allocations.allocate",
            brokerId: broker2,
            exclusive: false,
            hasExpiry: false,
            outcome: "saved",
            added: 1,
          }),
        },
      ],
    });
    expect(loggedText(calls)).not.toContain("Broker Two");
  });
});

describe("Shared, replace, and update in place (AC-2, AC-3)", () => {
  it("shares a plot among brokers, and an Exclusive save to a third ends both as replaced", async () => {
    const broker3 = await addBroker(w.siteA, "Broker Three");
    await allocate([plotId(1)], w.multi, { exclusive: false });
    expect(await allocate([plotId(1)], broker2, { exclusive: false })).toMatchObject({ added: ["1"], madeShared: [] });
    expect((await liveRowsOn(plotId(1))).map((row) => [row.brokerId, row.exclusive])).toEqual([
      [w.multi, false],
      [broker2, false],
    ]);

    const replaced = await allocate([plotId(1)], broker3);

    expect(replaced).toMatchObject({
      outcome: "saved",
      added: ["1"],
      replaced: [
        { brokerId: w.multi, plotNumbers: ["1"] },
        { brokerId: broker2, plotNumbers: ["1"] },
      ],
    });
    const rows = await rowsOn(plotId(1));
    expect(rows.map((row) => [row.brokerId, row.endReason, row.endedBy])).toEqual([
      [w.multi, "replaced", w.admin1],
      [broker2, "replaced", w.admin1],
      [broker3, null, null],
    ]);
  });

  it("turns another broker's exclusive plot shared by both on a Shared save", async () => {
    await allocate([plotId(1)], w.multi);

    const shared = await allocate([plotId(1)], broker2, { exclusive: false });

    expect(shared).toMatchObject({ added: ["1"], madeShared: [{ brokerId: w.multi, plotNumbers: ["1"] }] });
    expect((await liveRowsOn(plotId(1))).map((row) => [row.brokerId, row.exclusive])).toEqual([
      [w.multi, false],
      [broker2, false],
    ]);
  });

  it("updates the mode and expiry in place, and saving with no expiry clears an old one", async () => {
    const expiresAt = new Date(Date.now() + 48 * HOUR);
    await allocate([plotId(1), plotId(2)], w.multi, { exclusive: false, expiresAt });
    const [before] = await liveRowsOn(plotId(1));

    const updated = await allocate([plotId(1), plotId(2)], w.multi);

    expect(updated).toMatchObject({ added: [], updated: ["1", "2"], expiryCleared: ["1", "2"] });
    const [after] = await liveRowsOn(plotId(1));
    expect(after).toMatchObject({ id: before!.id, exclusive: true, expiresAt: null });
  });

  it("never leaves a mix: an exclusive row beside a shared one fails at commit", async () => {
    const error = await fixtures
      .$transaction(async (tx) => {
        await tx.brokerAllocation.create({
          data: { tenantId: w.t1, siteId: w.siteA, plotId: plotId(1), brokerId: w.multi, exclusive: true },
        });
        await tx.brokerAllocation.create({
          data: { tenantId: w.t1, siteId: w.siteA, plotId: plotId(1), brokerId: broker2, exclusive: false },
        });
      })
      .then(
        () => null,
        (cause: unknown) => cause,
      );
    expect(error).not.toBeNull();
    expect(commitFailure(error)).toContain("broker_allocation_one_mode: plot");
    expect(await rowsOn(plotId(1))).toEqual([]);
  });
});

describe("expiry (AC-6, AC-12)", () => {
  it("wants an expiry at least 15 minutes ahead", async () => {
    expect(await allocate([plotId(1)], w.multi, { expiresAt: new Date(Date.now() + 5 * 60_000) })).toEqual({
      outcome: "expiry_too_soon",
    });
    expect(await rowsOn(plotId(1))).toEqual([]);
  });

  it("stops the broker holding the moment it passes, and the sweep ends it as expired and tells the site", async () => {
    await insertRow(plotId(1), w.multi, { expiresAt: new Date(Date.now() - 1000) });

    await denied(brokerHold(w.multi, plotId(1)), "FORBIDDEN", "not_owner");

    const swept = await expireAllocations(app, {
      actorType: "system",
      actorId: "job:maintenance:sweep",
      action: "job:maintenance:sweep",
    });
    expect(swept.siteIds).toContain(w.siteA);
    expect(await rowsOn(plotId(1))).toEqual([
      expect.objectContaining({ endReason: "expired", endedBy: null, endedAt: expect.any(Date) }),
    ]);
    const entries = await fixtures.auditEvent.findMany({
      where: { entityType: "broker_allocation", siteId: w.siteA, op: "update" },
    });
    expect(entries.map((entry) => [entry.action, entry.actorId])).toEqual([
      ["allocation.expire", "job:maintenance:sweep"],
    ]);
  });

  it("ends an expired row in the save that finds it first, so a new exclusive save does not trip the mode check", async () => {
    await insertRow(plotId(1), w.multi, { exclusive: true, expiresAt: new Date(Date.now() - 1000) });

    const saved = await allocate([plotId(1)], broker2, { exclusive: false });

    expect(saved).toMatchObject({ outcome: "saved", added: ["1"], madeShared: [], replaced: [] });
    expect((await rowsOn(plotId(1))).map((row) => [row.brokerId, row.endReason])).toEqual([
      [w.multi, "expired"],
      [broker2, null],
    ]);
  });

  it("keeps the broker's hold made before the allocation ended, and its booking still credits them", async () => {
    await allocate([plotId(1)], w.multi);
    const holdId = await heldId(brokerHold(w.multi, plotId(1)));
    await as(w.admin1).allocations.remove({ siteId: w.siteA, plotIds: [plotId(1)], brokerId: null });

    const booked = await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "hold", holdId },
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise: 100_000n,
    });

    expect(booked).toMatchObject({ outcome: "booked" });
    expect(await fixtures.booking.findFirstOrThrow({ where: { plotId: plotId(1) } })).toMatchObject({
      brokerId: w.multi,
    });
  });
});

describe("a broker's hold for a buyer (AC-8, AC-9, AC-10)", () => {
  it("holds their own Available plot for a buyer found by mobile, credited to them, and staff book it", async () => {
    await allocate([plotId(1)], w.multi);
    live.published.length = 0;

    const holdId = await heldId(brokerHold(w.multi, plotId(1)));

    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: holdId } })).toMatchObject({
      status: "active",
      brokerId: w.multi,
      heldBy: w.multi,
      restoreStatus: null,
    });
    expect(live.published).toEqual([
      expect.objectContaining({ type: "plot.status", plotId: plotId(1), status: "held" }),
    ]);
    const mine = await as(w.multi).holds.listActive({ siteId: w.siteA });
    expect(mine.holds.map((hold) => [hold.id, hold.customer.name])).toEqual([[holdId, "Field Buyer"]]);

    await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "hold", holdId },
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise: 100_000n,
    });
    expect(await fixtures.booking.findFirstOrThrow({ where: { plotId: plotId(1) } })).toMatchObject({
      brokerId: w.multi,
      bookedBy: w.staffA,
    });
  });

  it("refuses a pool plot, another broker's plot, and a removed one with not_owner, records the denial, and writes nothing", async () => {
    await allocate([plotId(2)], broker2);
    await allocate([plotId(3)], w.multi);
    await as(w.admin1).allocations.remove({ siteId: w.siteA, plotIds: [plotId(3)], brokerId: w.multi });

    for (const plot of [plotId(1), plotId(2), plotId(3)]) {
      await denied(brokerHold(w.multi, plot), "FORBIDDEN", "not_owner");
    }

    expect(await fixtures.hold.count({ where: { siteId: w.siteA } })).toBe(0);
    expect(await fixtures.customer.count({ where: { tenantId: w.t1, mobile: "9000000101" } })).toBe(0);
    const denials = await fixtures.auditEvent.findMany({ where: { actorId: w.multi, outcome: "denied" } });
    expect(denials).toHaveLength(3);
    expect(denials.every((entry) => entry.action === "plot.hold")).toBe(true);
  });

  it("refuses a hold on their plot once it is Reserved: brokers send a request there instead", async () => {
    await allocate([plotId(1)], w.multi);
    await as(w.admin1).plots.setAside({
      siteId: w.siteA,
      plotIds: [plotId(1)],
      target: { status: "reserved", reason: "vip" },
    });

    expect(await brokerHold(w.multi, plotId(1))).toEqual({ outcome: "not_available", plotNumber: "1" });
    expect(
      await as(w.multi).requests.create({
        siteId: w.siteA,
        plotId: plotId(1),
        buyer: { mobile: "9000000101", name: "Field Buyer" },
      }),
    ).toMatchObject({
      outcome: "sent",
    });
  });

  it("keeps one active hold per buyer per site, with the walk in's words", async () => {
    await allocate([plotId(1), plotId(2)], w.multi);
    await heldId(brokerHold(w.multi, plotId(1)));

    expect(await brokerHold(w.multi, plotId(2))).toEqual({ outcome: "hold_limit", heldPlotNumber: "1" });
  });

  it("lets staff and customers hold a plot exclusive to a broker, and two sharing brokers get one hold", async () => {
    await allocate([plotId(1), plotId(2)], w.multi);
    await heldId(
      as(w.staffA).holds.createForBuyer({
        siteId: w.siteA,
        plotId: plotId(1),
        buyer: { mobile: "9000000202", name: "Walk In" },
      }),
    );
    await heldId(as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: plotId(2) }));

    await allocate([plotId(3)], w.multi, { exclusive: false });
    await allocate([plotId(3)], broker2, { exclusive: false });
    const results = await Promise.all([
      brokerHold(w.multi, plotId(3), "9000000301"),
      brokerHold(broker2, plotId(3), "9000000302"),
    ]);
    expect(results.map((result) => result.outcome).toSorted()).toEqual(["held", "just_taken"]);
  });

  it("releases their own hold with a staff reason, recorded as chosen, not as the buyer's", async () => {
    await allocate([plotId(1)], w.multi);
    const holdId = await heldId(brokerHold(w.multi, plotId(1)));

    await denied(as(w.multi).holds.release({ siteId: w.siteA, holdId }), "BAD_REQUEST", "release_reason_required");
    expect(await as(w.multi).holds.release({ siteId: w.siteA, holdId, reason: "no_cash" })).toEqual({
      outcome: "released",
    });

    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: holdId } })).toMatchObject({
      status: "released",
      releaseReason: "no_cash",
    });
    expect(await fixtures.plot.findUniqueOrThrow({ where: { id: plotId(1) } })).toMatchObject({ status: "available" });
  });

  it("still records a customer's own release as theirs", async () => {
    const holdId = await heldId(as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: plotId(1) }));
    await as(w.customer1.userId).holds.release({ siteId: w.siteA, holdId });
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: holdId } })).toMatchObject({
      releaseReason: "released_by_customer",
    });
  });

  it("never lets a broker book or record cash", async () => {
    await allocate([plotId(1)], w.multi);
    const holdId = await heldId(brokerHold(w.multi, plotId(1)));
    await denied(
      as(w.multi).bookings.create({
        siteId: w.siteA,
        clientRef: randomUUID(),
        source: { kind: "hold", holdId },
        expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
        plan: w.planA,
        amountPaise: 100_000n,
      }),
      "FORBIDDEN",
      "no_permission",
    );
  });
});

describe("who sees allocations (AC-13)", () => {
  it("shows admins and staff every live row with names, a broker only their own, and nobody else anything", async () => {
    await allocate([plotId(1), plotId(2)], w.multi);
    await allocate([plotId(3)], broker2, { exclusive: false });
    await insertRow(plotId(4), w.multi, { expiresAt: new Date(Date.now() - 1000) });

    for (const userId of [w.admin1, w.staffA]) {
      const { allocations } = await as(userId).allocations.list({ siteId: w.siteA });
      expect(
        allocations
          .map((row) => [row.plotId, row.brokerName, row.exclusive])
          .toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
      ).toEqual(
        [
          [plotId(1), "multi", true],
          [plotId(2), "multi", true],
          [plotId(3), "Broker Two", false],
        ].toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
      );
    }
    const own = await as(w.multi).allocations.list({ siteId: w.siteA });
    expect(own.allocations.map((row) => [row.brokerId, row.brokerName])).toEqual([
      [w.multi, null],
      [w.multi, null],
    ]);
    for (const userId of [w.owner, w.accountant, w.customer1.userId]) {
      await denied(as(userId).allocations.list({ siteId: w.siteA }), "FORBIDDEN", "no_permission");
    }
  });

  it("lists the site's live brokers with their live plot counts, for admins and staff only", async () => {
    await allocate([plotId(1), plotId(2)], w.multi);

    const { brokers } = await as(w.staffA).allocations.brokers({ siteId: w.siteA });

    expect(brokers).toEqual([
      { id: broker2, name: "Broker Two", livePlots: 0 },
      { id: w.multi, name: "multi", livePlots: 2 },
    ]);
    await denied(as(w.multi).allocations.brokers({ siteId: w.siteA }), "FORBIDDEN", "no_permission");
    await denied(as(w.owner).allocations.brokers({ siteId: w.siteA }), "FORBIDDEN", "no_permission");
  });
});

describe("Remove from broker (AC-4)", () => {
  it("ends one broker's rows, keeps the sharing broker's, and names plots that had none", async () => {
    await allocate([plotId(1)], w.multi, { exclusive: false });
    await allocate([plotId(1)], broker2, { exclusive: false });
    live.published.length = 0;

    const removed = await as(w.admin1).allocations.remove({
      siteId: w.siteA,
      plotIds: [plotId(1), plotId(2)],
      brokerId: w.multi,
    });

    expect(removed).toEqual({
      outcome: "removed",
      removed: [{ brokerId: w.multi, plotNumbers: ["1"] }],
      skipped: [{ plotId: plotId(2), number: "2", reason: "not_allocated" }],
    });
    expect((await liveRowsOn(plotId(1))).map((row) => row.brokerId)).toEqual([broker2]);
    expect((await rowsOn(plotId(1)))[0]).toMatchObject({ endReason: "removed", endedBy: w.admin1 });
    expect(live.published).toEqual([{ type: "allocations.changed", siteId: w.siteA, at: expect.any(String) }]);
  });

  it("ends every broker's rows with All brokers, a booked plot's too", async () => {
    await allocate([plotId(1)], w.multi, { exclusive: false });
    await allocate([plotId(1)], broker2, { exclusive: false });

    const removed = await as(w.admin1).allocations.remove({ siteId: w.siteA, plotIds: [plotId(1)], brokerId: null });

    expect(removed.removed).toEqual([
      { brokerId: w.multi, plotNumbers: ["1"] },
      { brokerId: broker2, plotNumbers: ["1"] },
    ]);
    expect(await liveRowsOn(plotId(1))).toEqual([]);
  });
});

describe("site gates and lifecycle ends (AC-14, AC-15)", () => {
  it("refuses Allocate and Remove on a Closed site, and allows them on a Draft one", async () => {
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "closed" } });
    await denied(allocate([plotId(1)], w.multi), "PRECONDITION_FAILED", "site_closed");
    await denied(
      as(w.admin1).allocations.remove({ siteId: w.siteA, plotIds: [plotId(1)], brokerId: null }),
      "PRECONDITION_FAILED",
      "site_closed",
    );

    const draftBroker = await addBroker(w.siteB, "Draft Broker");
    expect(
      await as(w.admin1).allocations.allocate({
        siteId: w.siteB,
        plotIds: [w.plotB],
        brokerId: draftBroker,
        exclusive: true,
      }),
    ).toMatchObject({ outcome: "saved", added: ["1"] });
  });

  it("ends a broker's rows when their membership ends, and a plot's when a publish removes it", async () => {
    await allocate([plotId(1), plotId(2)], w.multi);
    await allocate([plotId(3)], broker2);
    const membership = await fixtures.siteMember.findFirstOrThrow({
      where: { userId: w.multi, siteId: w.siteA, role: "broker" },
    });

    await markSoftDeleted(fixtures, "site_member", membership.id, w.admin1);
    await markSoftDeleted(fixtures, "plot", plotId(3), w.admin1);

    for (const plot of [plotId(1), plotId(2)]) {
      expect(await rowsOn(plot)).toEqual([expect.objectContaining({ endReason: "broker_left", endedBy: w.admin1 })]);
    }
    expect(await rowsOn(plotId(3))).toEqual([
      expect.objectContaining({ endReason: "plot_removed", endedBy: w.admin1 }),
    ]);
  });

  it("keeps a booked plot's allocation as it is", async () => {
    await allocate([plotId(1)], w.multi);
    await fixtures.plot.update({ where: { id: plotId(1) }, data: { status: "booked" } });
    expect(await liveRowsOn(plotId(1))).toHaveLength(1);
  });
});

describe("staff credit at Walk in (AC-11)", () => {
  it("credits a live broker of the plot, and refuses one who is not on it with broker_not_on_plot", async () => {
    await allocate([plotId(1)], w.multi);

    expect(
      await as(w.staffA).holds.createForBuyer({
        siteId: w.siteA,
        plotId: plotId(1),
        buyer: { mobile: "9000000401", name: "Walk In" },
        brokerId: broker2,
      }),
    ).toEqual({ outcome: "broker_not_on_plot" });
    expect(await fixtures.hold.count({ where: { siteId: w.siteA } })).toBe(0);

    const holdId = await heldId(
      as(w.staffA).holds.createForBuyer({
        siteId: w.siteA,
        plotId: plotId(1),
        buyer: { mobile: "9000000401", name: "Walk In" },
        brokerId: w.multi,
      }),
    );
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: holdId } })).toMatchObject({
      brokerId: w.multi,
      heldBy: w.staffA,
    });
  });

  it("ignores a brokerId a broker sends: they are always credited themselves", async () => {
    await allocate([plotId(1)], w.multi);
    const holdId = await heldId(
      as(w.multi).holds.createForBuyer({
        siteId: w.siteA,
        plotId: plotId(1),
        buyer: { mobile: "9000000501", name: "Field Buyer" },
        brokerId: broker2,
      }),
    );
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: holdId } })).toMatchObject({ brokerId: w.multi });
  });
});

describe("plot history (AC-17)", () => {
  it("lists a plot's allocation entries with the broker, and who ended each, the system for an expiry", async () => {
    await allocate([plotId(1)], w.multi, { exclusive: false });
    await allocate([plotId(1)], broker2);
    await insertRow(plotId(2), w.multi, { expiresAt: new Date(Date.now() - 1000) });
    await expireAllocations(app, {
      actorType: "system",
      actorId: "job:maintenance:sweep",
      action: "job:maintenance:sweep",
    });

    const history = await as(w.admin1).audit.history({ siteId: w.siteA, entityType: "plot", entityId: plotId(1) });
    const allocationEntries = history.entries.filter((entry) => entry.entityType === "broker_allocation");
    expect(allocationEntries.map((entry) => [entry.op, entry.action, entry.subject])).toEqual([
      ["insert", "plot.assign_broker", { type: "allocation", broker: "Broker Two", endedBy: null }],
      ["update", "plot.assign_broker", { type: "allocation", broker: "multi", endedBy: { name: "admin1" } }],
      ["insert", "plot.assign_broker", { type: "allocation", broker: "multi", endedBy: { name: "admin1" } }],
    ]);
    expect(allocationEntries[1]!.changes).toEqual(
      expect.arrayContaining([{ field: "end_reason", before: null, after: "replaced" }]),
    );

    const expired = await as(w.admin1).audit.history({ siteId: w.siteA, entityType: "plot", entityId: plotId(2) });
    expect(
      expired.entries.find((entry) => entry.entityType === "broker_allocation" && entry.op === "update")?.subject,
    ).toEqual({ type: "allocation", broker: "multi", endedBy: "system" });
  });
});

describe("booking credit at the counter (AC-11, AC-12)", () => {
  const bookWith = (
    source:
      { kind: "hold"; holdId: string } | { kind: "direct"; plotId: string; buyer: { mobile: string; name: string } },
    brokerId?: string,
  ) =>
    as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source,
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise: 100_000n,
      brokerId,
    });
  const bookingOn = (plot: string) => fixtures.booking.findFirstOrThrow({ where: { plotId: plot } });

  it("keeps a hold's broker: the same one is accepted, a different one is broker_locked and writes nothing", async () => {
    await allocate([plotId(1)], w.multi, { exclusive: false });
    await allocate([plotId(1)], broker2, { exclusive: false });
    const holdId = await heldId(brokerHold(w.multi, plotId(1)));

    expect(await bookWith({ kind: "hold", holdId }, broker2)).toEqual({ outcome: "broker_locked", brokerId: w.multi });
    expect(await fixtures.booking.count({ where: { plotId: plotId(1) } })).toBe(0);

    expect(await bookWith({ kind: "hold", holdId }, w.multi)).toMatchObject({ outcome: "booked" });
    expect(await bookingOn(plotId(1))).toMatchObject({ brokerId: w.multi });
  });

  it("credits a live broker late on a customer's own hold, and refuses one who is not on the plot", async () => {
    await allocate([plotId(1)], w.multi);
    const holdId = await heldId(as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: plotId(1) }));

    expect(await bookWith({ kind: "hold", holdId }, broker2)).toEqual({ outcome: "broker_not_on_plot" });
    expect(await bookWith({ kind: "hold", holdId }, w.multi)).toMatchObject({ outcome: "booked" });
    expect(await bookingOn(plotId(1))).toMatchObject({ brokerId: w.multi });
  });

  it("credits a live broker on Book now, and converts a buyer's broker hold with the same rules", async () => {
    await allocate([plotId(1), plotId(2)], w.multi);
    expect(
      await bookWith(
        { kind: "direct", plotId: plotId(1), buyer: { mobile: "9000000601", name: "Direct Buyer" } },
        w.multi,
      ),
    ).toMatchObject({ outcome: "booked" });
    expect(await bookingOn(plotId(1))).toMatchObject({ brokerId: w.multi });

    await heldId(brokerHold(w.multi, plotId(2), "9000000602"));
    expect(
      await bookWith(
        { kind: "direct", plotId: plotId(2), buyer: { mobile: "9000000602", name: "Field Buyer" } },
        broker2,
      ),
    ).toEqual({ outcome: "broker_locked", brokerId: w.multi });
    expect(
      await bookWith({ kind: "direct", plotId: plotId(2), buyer: { mobile: "9000000602", name: "Field Buyer" } }),
    ).toMatchObject({ outcome: "booked" });
    expect(await bookingOn(plotId(2))).toMatchObject({ brokerId: w.multi });
  });

  it("refuses a broker on a pool plot at Book now", async () => {
    expect(
      await bookWith(
        { kind: "direct", plotId: plotId(3), buyer: { mobile: "9000000603", name: "Direct Buyer" } },
        w.multi,
      ),
    ).toEqual({ outcome: "broker_not_on_plot" });
    expect(await fixtures.plot.findUniqueOrThrow({ where: { id: plotId(3) } })).toMatchObject({ status: "available" });
  });
});
