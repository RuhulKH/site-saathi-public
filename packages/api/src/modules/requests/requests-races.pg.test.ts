import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor as callerWith } from "../../test/access-world";
import { createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";

// Spec 0014, AC-20: races never leave a wrong state and never deadlock. Each round runs the two calls at once, as
// two app logins, then checks the one invariant that matters. Against real Postgres.
const app = createTestClient({ poolMax: 12 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

const ROUNDS = 12;

let w: BookingWorld;

beforeEach(async () => {
  w = await createBookingWorld(fixtures);
});

/** A fresh rate limit counter per call: the race is the point here, not AC-7. */
const as = (userId: string) => callerWith(resolver, userId, memoryLive().live).caller;
const plot = (n: number) => w.plots[n - 1]!;

const reserve = (n: number) =>
  as(w.admin1).plots.setAside({
    siteId: w.siteA,
    plotIds: [plot(n).id],
    target: { status: "reserved", reason: "vip" },
  });

async function send(userId: string, n: number): Promise<string> {
  const sent = await as(userId).requests.create({ siteId: w.siteA, plotId: plot(n).id });
  if (sent.outcome !== "sent") throw new Error(`expected sent, got ${sent.outcome}`);
  return sent.request.id;
}

/** No open request sits on a plot that is not Reserved or Owner share (AC-20). */
async function expectNoStrandedRequests() {
  const stranded = await fixtures.$queryRaw<{ id: string }[]>`
    SELECT r.id FROM request r JOIN plot p ON p.id = r.plot_id
    WHERE r.site_id = ${w.siteA}::uuid AND r.status = 'open' AND p.status NOT IN ('reserved', 'owner_share')`;
  expect(stranded).toEqual([]);
}

/** Every Held plot has exactly one active hold, and every active hold's plot is Held. */
async function expectHeldMatchesHolds() {
  const mismatches = await fixtures.$queryRaw<{ id: string }[]>`
    SELECT p.id FROM plot p
    LEFT JOIN hold h ON h.plot_id = p.id AND h.status = 'active'
    WHERE p.site_id = ${w.siteA}::uuid
    GROUP BY p.id, p.status
    HAVING (p.status = 'held') <> (count(h.id) = 1) OR count(h.id) > 1`;
  expect(mismatches).toEqual([]);
}

describe("races on set aside plots and requests (AC-20)", () => {
  it("gives two approvals of different requests on one plot one approved and one plot_changed", async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      await reserve(1);
      const first = await send(w.customer1.userId, 1);
      const second = await send(w.customer2.userId, 1);
      // A second admin decides too: two callers, two transactions.
      const results = await Promise.all([
        as(w.admin1).requests.decide({ siteId: w.siteA, requestId: first, decision: "approve" }),
        as(w.admin1).requests.decide({ siteId: w.siteA, requestId: second, decision: "approve" }),
      ]);

      const outcomes = results.map((result) => result.outcome).toSorted();
      // The loser's request was already closed by the winner's approval, or the plot had already moved.
      expect(outcomes[0]).toBe("approved");
      expect(["not_open", "plot_changed"]).toContain(outcomes[1]);
      expect(await fixtures.hold.count({ where: { plotId: plot(1).id, status: "active" } })).toBe(1);
      await expectHeldMatchesHolds();
      await expectNoStrandedRequests();

      const hold = await fixtures.hold.findFirstOrThrow({ where: { plotId: plot(1).id, status: "active" } });
      await as(w.staffA).holds.release({ siteId: w.siteA, holdId: hold.id, reason: "entered_by_mistake" });
      await as(w.admin1).plots.setAside({ siteId: w.siteA, plotIds: [plot(1).id], target: { status: "available" } });
    }
  });

  it("gives an approval and a withdrawal of the same request exactly one outcome", async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      await reserve(1);
      const requestId = await send(w.customer1.userId, 1);
      const [decided, withdrawn] = await Promise.all([
        as(w.admin1).requests.decide({ siteId: w.siteA, requestId, decision: "approve" }),
        as(w.customer1.userId).requests.withdraw({ siteId: w.siteA, requestId }),
      ]);

      const row = await fixtures.request.findUniqueOrThrow({ where: { id: requestId } });
      if (decided.outcome === "approved") {
        expect(withdrawn).toEqual({ outcome: "not_open", status: "approved" });
        expect(row.status).toBe("approved");
        const hold = await fixtures.hold.findFirstOrThrow({ where: { plotId: plot(1).id, status: "active" } });
        await as(w.staffA).holds.release({ siteId: w.siteA, holdId: hold.id, reason: "entered_by_mistake" });
      } else {
        expect(decided).toEqual({ outcome: "not_open", status: "withdrawn" });
        expect(withdrawn).toEqual({ outcome: "withdrawn" });
        expect(row.status).toBe("withdrawn");
      }
      await expectHeldMatchesHolds();
      await as(w.admin1).plots.setAside({ siteId: w.siteA, plotIds: [plot(1).id], target: { status: "available" } });
    }
  });

  it("gives Set aside and a customer's claim on one Available plot exactly one winner", async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const [saved, claimed] = await Promise.all([
        reserve(1),
        as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: plot(1).id }),
      ]);
      const status = (await fixtures.plot.findUniqueOrThrow({ where: { id: plot(1).id } })).status;

      if (claimed.outcome === "held") {
        expect(saved).toMatchObject({ changed: [], skipped: [{ why: "not_eligible", status: "held" }] });
        expect(status).toBe("held");
        await as(w.staffA).holds.release({ siteId: w.siteA, holdId: claimed.hold.id, reason: "entered_by_mistake" });
      } else {
        expect(claimed).toMatchObject({ outcome: "not_available" });
        expect(saved).toMatchObject({ changed: [{ status: "reserved" }] });
        expect(status).toBe("reserved");
        await as(w.admin1).plots.setAside({ siteId: w.siteA, plotIds: [plot(1).id], target: { status: "available" } });
      }
      await expectHeldMatchesHolds();
    }
  });

  it("never leaves a request open on a plot made Available at the same moment", async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      await reserve(1);
      const [sent, saved] = await Promise.all([
        as(w.customer1.userId).requests.create({ siteId: w.siteA, plotId: plot(1).id }),
        as(w.admin1).plots.setAside({ siteId: w.siteA, plotIds: [plot(1).id], target: { status: "available" } }),
      ]);

      expect(saved).toMatchObject({ changed: [{ status: "available" }] });
      if (sent.outcome === "sent") {
        // The send committed first, so the save closed it.
        expect(saved).toMatchObject({ closedRequests: 1 });
        expect(await fixtures.request.findUniqueOrThrow({ where: { id: sent.request.id } })).toMatchObject({
          status: "rejected",
          closeReason: "plot_changed",
        });
      } else {
        expect(sent).toEqual({ outcome: "not_set_aside", plotNumber: "1" });
      }
      await expectNoStrandedRequests();
    }
  });
});
