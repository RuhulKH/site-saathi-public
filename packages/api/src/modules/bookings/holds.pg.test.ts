import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient, markSoftDeleted } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import type { SiteLive } from "../../lib/live";
import { callerFor as callerWith, denied } from "../../test/access-world";
import { isPlotStatusEvent } from "../../lib/events";
import { createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";

// Spec 0005: claims, staff holds, releases, and the hold queue against real Postgres, as the app login.
const app = createTestClient({ poolMax: 12 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

let w: BookingWorld;
let live: ReturnType<typeof memoryLive>;

beforeEach(async () => {
  w = await createBookingWorld(fixtures);
  live = memoryLive();
});

const as = (userId: string, siteLive: SiteLive = live.live) => callerWith(resolver, userId, siteLive).caller;

/** Every plot of the site is `held` exactly when it has one active hold, in both directions (AC-19). */
async function expectHeldMatchesHolds(siteId: string) {
  const mismatches = await fixtures.$queryRaw<{ id: string }[]>`
    SELECT p.id FROM plot p
    LEFT JOIN hold h ON h.plot_id = p.id AND h.status = 'active'
    WHERE p.site_id = ${siteId}::uuid
    GROUP BY p.id, p.status
    HAVING (p.status = 'held') <> (count(h.id) = 1) OR count(h.id) > 1`;
  expect(mismatches).toEqual([]);
}

const plotRow = (id: string) => fixtures.plot.findUniqueOrThrow({ where: { id } });

describe("holds.claim (AC-1)", () => {
  it("holds an Available plot for the customer, bumps its version, audits it, and publishes after commit", async () => {
    const plot = w.plots[0]!;

    const result = await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: plot.id });

    expect(result).toMatchObject({ outcome: "held", hold: { plotId: plot.id, plotNumber: "1" } });
    const holdId = (result as { hold: { id: string } }).hold.id;
    const hold = await fixtures.hold.findUniqueOrThrow({ where: { id: holdId } });
    expect(hold).toMatchObject({
      kind: "manual",
      status: "active",
      customerId: w.customer1.customerId,
      heldBy: w.customer1.userId,
      siteId: w.siteA,
      plotId: plot.id,
      endedAt: null,
      createdBy: w.customer1.userId,
    });
    expect(await plotRow(plot.id)).toMatchObject({ status: "held", statusVersion: 1, updatedBy: w.customer1.userId });

    expect(live.published).toEqual([
      {
        type: "plot.status",
        siteId: w.siteA,
        plotId: plot.id,
        status: "held",
        statusVersion: 1,
        at: expect.any(String),
      },
    ]);

    const entries = await fixtures.auditEvent.findMany({
      where: {
        OR: [
          { entityType: "hold", entityId: holdId },
          { entityType: "plot", entityId: plot.id, op: "update" },
        ],
      },
      orderBy: { seq: "asc" },
    });
    expect(entries.map((entry) => [entry.entityType, entry.op, entry.actorId, entry.action])).toEqual([
      ["plot", "update", w.customer1.userId, "plot.select"],
      ["hold", "insert", w.customer1.userId, "plot.select"],
    ]);
    await expectHeldMatchesHolds(w.siteA);
  });
});

describe("the claim race (AC-2)", () => {
  it("gives exactly one held and one just_taken in 20 parallel rounds, naming no one", async () => {
    const plot = w.plots[0]!;
    for (let round = 0; round < 20; round += 1) {
      // A fresh limit counter each round: the race is the point here, not AC-16.
      const results = await Promise.all([
        as(w.customer1.userId, memoryLive().live).holds.claim({ siteId: w.siteA, plotId: plot.id }),
        as(w.customer2.userId, memoryLive().live).holds.claim({ siteId: w.siteA, plotId: plot.id }),
      ]);
      expect(results.map((result) => result.outcome).toSorted()).toEqual(["held", "just_taken"]);
      const lost = results.find((result) => result.outcome === "just_taken");
      expect(lost).toEqual({ outcome: "just_taken", plotNumber: "1" });
      expect(await fixtures.hold.count({ where: { plotId: plot.id, status: "active" } })).toBe(1);

      const won = results.find((result) => result.outcome === "held") as { hold: { id: string } };
      await as(w.staffA).holds.release({ siteId: w.siteA, holdId: won.hold.id, reason: "entered_by_mistake" });
    }
    await expectHeldMatchesHolds(w.siteA);
  });
});

describe("limits and availability (AC-3, AC-14)", () => {
  it("answers a second claim with hold_limit and the plot already held, and changes nothing", async () => {
    await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: w.plots[0]!.id });

    const second = await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: w.plots[1]!.id });

    expect(second).toEqual({ outcome: "hold_limit", heldPlotNumber: "1" });
    expect(await plotRow(w.plots[1]!.id)).toMatchObject({ status: "available", statusVersion: 0 });
    expect(live.published).toHaveLength(1);
  });

  it("counts a staff hold for the buyer toward the limit", async () => {
    await as(w.staffA).holds.createForBuyer({
      siteId: w.siteA,
      plotId: w.plots[0]!.id,
      buyer: { mobile: "9876543210", name: "Asha Patel" },
    });

    const claim = await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: w.plots[1]!.id });
    expect(claim).toEqual({ outcome: "hold_limit", heldPlotNumber: "1" });
  });

  it("answers not_available for a reserved or soft deleted plot", async () => {
    await fixtures.plot.update({ where: { id: w.plots[1]!.id }, data: { status: "reserved", reservedReason: "vip" } });
    await markSoftDeleted(fixtures, "plot", w.plots[2]!.id);

    const reserved = await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: w.plots[1]!.id });
    const removed = await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: w.plots[2]!.id });

    expect(reserved).toEqual({ outcome: "not_available", plotNumber: "2" });
    expect(removed).toEqual({ outcome: "not_available", plotNumber: "3" });
    expect(await fixtures.hold.count({ where: { siteId: w.siteA } })).toBe(0);
  });

  it("refuses claims and staff holds with site_not_open unless the site is pre_launch or launched", async () => {
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "draft" } });

    await denied(
      as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: w.plots[0]!.id }),
      "PRECONDITION_FAILED",
      "site_not_open",
    );
    await denied(
      as(w.staffA).holds.createForBuyer({
        siteId: w.siteA,
        plotId: w.plots[0]!.id,
        buyer: { mobile: "9000000001", name: "New Buyer" },
      }),
      "PRECONDITION_FAILED",
      "site_not_open",
    );
    expect(await fixtures.customer.count({ where: { tenantId: w.t1, mobile: "9000000001" } })).toBe(0);
  });

  it("lets a release through on a site that is not open", async () => {
    const claim = await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: w.plots[0]!.id });
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "closed" } });

    const release = await as(w.customer1.userId).holds.release({
      siteId: w.siteA,
      holdId: (claim as { hold: { id: string } }).hold.id,
    });
    expect(release).toEqual({ outcome: "released" });
  });
});

describe("staff holds for a walk in buyer (AC-4)", () => {
  it("keeps a known buyer's saved name and fills only blank address and email", async () => {
    await fixtures.customer.update({ where: { id: w.customer1.customerId }, data: { email: "asha@example.test" } });

    await as(w.staffA).holds.createForBuyer({
      siteId: w.siteA,
      plotId: w.plots[0]!.id,
      buyer: { mobile: "9876543210", name: "Someone Else", address: "12 MG Road, Rajkot", email: "other@example.test" },
    });

    const customer = await fixtures.customer.findUniqueOrThrow({ where: { id: w.customer1.customerId } });
    expect(customer).toMatchObject({ name: "Asha Patel", address: "12 MG Road, Rajkot", email: "asha@example.test" });
    const hold = await fixtures.hold.findFirstOrThrow({ where: { plotId: w.plots[0]!.id } });
    expect(hold).toMatchObject({ customerId: w.customer1.customerId, heldBy: w.staffA });
  });

  it("creates a new buyer by mobile, and a lost race leaves no customer row and no audit entry", async () => {
    await as(w.customer2.userId).holds.claim({ siteId: w.siteA, plotId: w.plots[0]!.id });

    const lost = await as(w.staffA).holds.createForBuyer({
      siteId: w.siteA,
      plotId: w.plots[0]!.id,
      buyer: { mobile: "9000000002", name: "Walk In", address: "Somewhere" },
    });

    expect(lost).toEqual({ outcome: "just_taken", plotNumber: "1" });
    expect(await fixtures.customer.count({ where: { tenantId: w.t1, mobile: "9000000002" } })).toBe(0);
    expect(
      await fixtures.auditEvent.count({ where: { entityType: "customer", tenantId: w.t1, actorId: w.staffA } }),
    ).toBe(0);

    const held = await as(w.staffA).holds.createForBuyer({
      siteId: w.siteA,
      plotId: w.plots[1]!.id,
      buyer: { mobile: "9000000002", name: "Walk In" },
    });
    expect(held).toMatchObject({ outcome: "held", hold: { plotNumber: "2" } });
    expect(await fixtures.customer.findFirstOrThrow({ where: { tenantId: w.t1, mobile: "9000000002" } })).toMatchObject(
      {
        name: "Walk In",
        createdBy: w.staffA,
        userId: null,
      },
    );
  });
});

describe("holds.release (AC-9)", () => {
  const claimFirst = async () =>
    (
      (await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: w.plots[0]!.id })) as {
        hold: { id: string };
      }
    ).hold.id;

  it("lets the customer release their own hold as released_by_customer, whatever reason they send", async () => {
    const holdId = await claimFirst();

    const result = await as(w.customer1.userId).holds.release({
      siteId: w.siteA,
      holdId,
      reason: "no_cash",
      note: "x",
    });

    expect(result).toEqual({ outcome: "released" });
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: holdId } })).toMatchObject({
      status: "released",
      releaseReason: "released_by_customer",
      releaseNote: null,
      endedBy: w.customer1.userId,
    });
    expect(await plotRow(w.plots[0]!.id)).toMatchObject({ status: "available", statusVersion: 2 });
    expect(live.published.filter(isPlotStatusEvent).map((event) => [event.status, event.statusVersion])).toEqual([
      ["held", 1],
      ["available", 2],
    ]);
  });

  it("requires a staff reason from the list, and a note for other", async () => {
    const holdId = await claimFirst();

    await denied(as(w.staffA).holds.release({ siteId: w.siteA, holdId }), "BAD_REQUEST", "release_reason_required");
    await denied(as(w.staffA).holds.release({ siteId: w.siteA, holdId, reason: "other", note: "  " }), "BAD_REQUEST");
    const result = await as(w.staffA).holds.release({
      siteId: w.siteA,
      holdId,
      reason: "other",
      note: "Buyer will come back",
    });

    expect(result).toEqual({ outcome: "released" });
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: holdId } })).toMatchObject({
      releaseReason: "other",
      releaseNote: "Buyer will come back",
      endedBy: w.staffA,
    });
  });

  it("answers hold_not_active for a hold that already ended, and changes nothing", async () => {
    const holdId = await claimFirst();
    await as(w.staffA).holds.release({ siteId: w.siteA, holdId, reason: "no_cash" });

    const again = await as(w.staffA).holds.release({ siteId: w.siteA, holdId, reason: "no_cash" });

    expect(again).toEqual({ outcome: "hold_not_active", plotNumber: w.plots[0]!.number });
    expect(await plotRow(w.plots[0]!.id)).toMatchObject({ status: "available", statusVersion: 2 });
  });

  it("gives exactly one winner when the customer and staff release the same hold at once", async () => {
    const holdId = await claimFirst();

    const results = await Promise.all([
      as(w.customer1.userId).holds.release({ siteId: w.siteA, holdId }),
      as(w.staffA).holds.release({ siteId: w.siteA, holdId, reason: "no_cash" }),
    ]);

    expect(results.map((result) => result.outcome).toSorted()).toEqual(["hold_not_active", "released"]);
    await expectHeldMatchesHolds(w.siteA);
  });
});

describe("who may hold and release (AC-15)", () => {
  it("refuses brokers with not_owner, and land owners and accountants with no_permission", async () => {
    await denied(as(w.multi).holds.claim({ siteId: w.siteA, plotId: w.plots[0]!.id }), "FORBIDDEN", "not_owner");
    await denied(
      as(w.multi).holds.createForBuyer({
        siteId: w.siteA,
        plotId: w.plots[0]!.id,
        buyer: { mobile: "9000000003", name: "B" },
      }),
      "FORBIDDEN",
      "not_owner",
    );
    for (const userId of [w.owner, w.accountant]) {
      await denied(as(userId).holds.claim({ siteId: w.siteA, plotId: w.plots[0]!.id }), "FORBIDDEN", "no_permission");
    }

    const holdId = (
      (await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: w.plots[0]!.id })) as {
        hold: { id: string };
      }
    ).hold.id;
    for (const userId of [w.owner, w.accountant]) {
      await denied(as(userId).holds.release({ siteId: w.siteA, holdId }), "FORBIDDEN", "no_permission");
    }
    // Spec 0015: a broker releases only the holds credited to them.
    await denied(as(w.multi).holds.release({ siteId: w.siteA, holdId }), "FORBIDDEN", "not_owner");
  });

  it("acts only for the caller's own customer row: staff without one get no_customer_profile", async () => {
    await denied(
      as(w.staffA).holds.claim({ siteId: w.siteA, plotId: w.plots[0]!.id }),
      "PRECONDITION_FAILED",
      "no_customer_profile",
    );
  });

  it("refuses a customer's release of someone else's hold, and a plot or hold of another site", async () => {
    const holdId = (
      (await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: w.plots[0]!.id })) as {
        hold: { id: string };
      }
    ).hold.id;

    await denied(as(w.customer2.userId).holds.release({ siteId: w.siteA, holdId }), "FORBIDDEN", "not_owner");
    await denied(
      as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: w.plotB }),
      "FORBIDDEN",
      "no_role_on_site",
    );
    await denied(
      as(w.admin1).holds.release({ siteId: w.siteB, holdId, reason: "no_cash" }),
      "FORBIDDEN",
      "no_role_on_site",
    );
    await denied(as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: randomUUID() }), "NOT_FOUND");
    expect((await fixtures.hold.findUniqueOrThrow({ where: { id: holdId } })).status).toBe("active");
  });
});

describe("the hold rate limit (AC-16)", () => {
  it("refuses a customer's 11th claim or release in a minute, and never limits staff", async () => {
    const customer = as(w.customer1.userId);
    for (let call = 0; call < 10; call += 1) {
      await customer.holds.claim({ siteId: w.siteA, plotId: w.plots[1]!.id }).catch(() => null);
    }
    await denied(
      customer.holds.claim({ siteId: w.siteA, plotId: w.plots[0]!.id }),
      "TOO_MANY_REQUESTS",
      "rate_limited",
    );
    expect(await plotRow(w.plots[0]!.id)).toMatchObject({ status: "available" });

    const staff = as(w.staffA);
    for (let call = 0; call < 12; call += 1) {
      await staff.holds.listActive({ siteId: w.siteA });
      await staff.holds.release({ siteId: w.siteA, holdId: randomUUID(), reason: "no_cash" }).catch(() => null);
    }
    expect(live.counts.get(w.staffA)).toBeUndefined();
  });
});

describe("holds.listActive (AC-12, AC-15, AC-18)", () => {
  beforeEach(async () => {
    await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: w.plots[0]!.id });
    await as(w.staffA).holds.createForBuyer({
      siteId: w.siteA,
      plotId: w.plots[1]!.id,
      buyer: { mobile: "9876543211", name: "Ravi Shah" },
    });
    await as(w.staffA).holds.createForBuyer({
      siteId: w.siteA,
      plotId: w.plots[2]!.id,
      buyer: { mobile: "9123456789", name: "Meena Joshi" },
    });
  });

  it("lists every active hold for staff, newest first, with the buyer and who held it", async () => {
    const { holds, nextCursor } = await as(w.staffA).holds.listActive({ siteId: w.siteA });

    expect(nextCursor).toBeNull();
    expect(holds.map((hold) => [hold.plot.number, hold.customer.name, hold.heldBy.name, hold.heldByCustomer])).toEqual([
      ["3", "Meena Joshi", "staffA", false],
      ["2", "Ravi Shah", "staffA", false],
      ["1", "Asha Patel", "Asha Patel", true],
    ]);
  });

  it("searches by plot number prefix, mobile digits, or part of the name, any case", async () => {
    const search = async (q: string) =>
      (await as(w.staffA).holds.listActive({ siteId: w.siteA, q })).holds.map((hold) => hold.plot.number);

    expect(await search("2")).toEqual(["2"]);
    expect(await search("91234")).toEqual(["3"]);
    expect(await search("98765 4321")).toEqual(["2", "1"]);
    expect(await search("PATEL")).toEqual(["1"]);
  });

  it("pages by (created_at, id), and finds one plot's hold for the plot panel", async () => {
    const first = await as(w.staffA).holds.listActive({ siteId: w.siteA, limit: 2 });
    const second = await as(w.staffA).holds.listActive({ siteId: w.siteA, limit: 2, cursor: first.nextCursor! });
    expect([...first.holds, ...second.holds].map((hold) => hold.plot.number)).toEqual(["3", "2", "1"]);
    expect(second.nextCursor).toBeNull();

    const panel = await as(w.staffA).holds.listActive({ siteId: w.siteA, plotId: w.plots[1]!.id });
    expect(panel.holds.map((hold) => hold.customer.name)).toEqual(["Ravi Shah"]);
  });

  it("finds one hold by id for Open at counter, even past the first page, and nothing once it ends", async () => {
    const { holds } = await as(w.staffA).holds.listActive({ siteId: w.siteA });
    const [ravi, asha] = [holds[1]!, holds[2]!];

    // A page of one holds only plot 3; the lookup still finds the oldest hold.
    const byId = await as(w.staffA).holds.listActive({ siteId: w.siteA, holdId: asha.id, limit: 1 });
    expect(byId.holds.map((hold) => [hold.plot.number, hold.customer.name])).toEqual([["1", "Asha Patel"]]);
    // The own filter still applies: a customer asking for someone else's hold gets nothing.
    expect((await as(w.customer1.userId).holds.listActive({ siteId: w.siteA, holdId: ravi.id })).holds).toEqual([]);

    await as(w.staffA).holds.release({ siteId: w.siteA, holdId: asha.id, reason: "no_cash" });
    expect((await as(w.staffA).holds.listActive({ siteId: w.siteA, holdId: asha.id })).holds).toEqual([]);
  });

  it("shows a customer only their own hold, a broker none until #17, and refuses an accountant", async () => {
    const mine = await as(w.customer1.userId).holds.listActive({ siteId: w.siteA });
    expect(mine.holds.map((hold) => hold.customer.name)).toEqual(["Asha Patel"]);
    expect((await as(w.multi).holds.listActive({ siteId: w.siteA })).holds).toEqual([]);
    expect((await as(w.owner).holds.listActive({ siteId: w.siteA })).holds).toHaveLength(3);
    await denied(as(w.accountant).holds.listActive({ siteId: w.siteA }), "FORBIDDEN", "no_permission");
  });
});

describe("plots.list and plots.statusSnapshot (AC-10, AC-12)", () => {
  it("lists every live plot in sort order with sizes as numbers", async () => {
    const { plots } = await as(w.customer1.userId).plots.list({ siteId: w.siteA });
    expect(plots.map((plot) => plot.number)).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(plots[0]).toMatchObject({ widthFt: 12, depthFt: 40, areaSqft: 480, facing: null });
  });

  it("returns statuses and versions from Postgres, caches them, and drops the cache after a change", async () => {
    const before = await as(w.owner).plots.statusSnapshot({ siteId: w.siteA });
    expect(before.plots).toHaveLength(6);
    expect(before.plots.every((plot) => plot.status === "available" && plot.statusVersion === 0)).toBe(true);
    expect(before.at).toBeInstanceOf(Date);
    expect(live.snapshots.has(w.siteA)).toBe(true);

    await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: w.plots[0]!.id });
    expect(live.snapshots.has(w.siteA)).toBe(false);

    const after = await as(w.owner).plots.statusSnapshot({ siteId: w.siteA });
    expect(after.plots[0]).toEqual({ id: w.plots[0]!.id, status: "held", statusVersion: 1 });
  });
});
