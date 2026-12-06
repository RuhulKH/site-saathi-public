import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor as callerWith, denied } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";

// Spec 0014, milestone 2: who sends a request and for whom, the refusals in their order, withdraw, reject, deciding
// your own request, the decide limits, and the Requests list and badge by role. Against real Postgres, as the app login.
const app = createTestClient({ poolMax: 8 });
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

const as = (userId: string) => callerWith(resolver, userId, live.live).caller;
const plot = (n: number) => w.plots[n - 1]!;
const requestRow = (id: string) => fixtures.request.findUniqueOrThrow({ where: { id } });
const WALK_IN = { mobile: "9000000099", name: "Walk In Buyer" };

/** Sets plots aside as Reserved (VIP) in one admin save. */
const reserve = (...numbers: number[]) =>
  as(w.admin1).plots.setAside({
    siteId: w.siteA,
    plotIds: numbers.map((n) => plot(n).id),
    target: { status: "reserved", reason: "vip" },
  });

async function send(userId: string, n: number, buyer?: { mobile: string; name: string }): Promise<string> {
  const sent = await as(userId).requests.create({ siteId: w.siteA, plotId: plot(n).id, buyer });
  if (sent.outcome !== "sent") throw new Error(`expected sent, got ${sent.outcome}`);
  return sent.request.id;
}

const setSiteStatus = (status: "sold_out" | "launched" | "draft") =>
  fixtures.site.update({ where: { id: w.siteA }, data: { status } });

describe("who sends a request, and for whom (AC-6, AC-17)", () => {
  it("lets staff send for a buyer they name, found or created by mobile, crediting no broker", async () => {
    await reserve(1, 2);

    const created = await send(w.staffA, 1, WALK_IN);
    const known = await send(w.staffA, 2, { mobile: "9876543210", name: "Not Asha" });

    const walkIn = await fixtures.customer.findFirstOrThrow({ where: { tenantId: w.t1, mobile: WALK_IN.mobile } });
    expect(walkIn.name).toBe("Walk In Buyer");
    expect(await requestRow(created)).toMatchObject({ customerId: walkIn.id, requestedBy: w.staffA, brokerId: null });
    expect(await requestRow(known)).toMatchObject({ customerId: w.customer1.customerId, brokerId: null });
    expect((await fixtures.customer.findUniqueOrThrow({ where: { id: w.customer1.customerId } })).name).toBe(
      "Asha Patel",
    );
  });

  it("credits a broker's request on its hold and the booking", async () => {
    await reserve(1);
    const requestId = await send(w.multi, 1, WALK_IN);
    expect(await requestRow(requestId)).toMatchObject({ brokerId: w.multi, requestedBy: w.multi });

    const approved = await as(w.admin1).requests.decide({ siteId: w.siteA, requestId, decision: "approve" });
    if (approved.outcome !== "approved") throw new Error("expected approved");
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: approved.holdId } })).toMatchObject({
      brokerId: w.multi,
      restoreStatus: "reserved",
    });
    const booked = await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "hold", holdId: approved.holdId },
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise: 100_000n,
    });
    if (booked.outcome !== "booked") throw new Error(`expected booked, got ${booked.outcome}`);
    expect(await fixtures.booking.findUniqueOrThrow({ where: { id: booked.booking.id } })).toMatchObject({
      brokerId: w.multi,
      siteOwnerId: null,
    });
  });

  it("needs buyer fields from staff and brokers, and refuses them from a customer", async () => {
    await reserve(1);
    await denied(
      as(w.staffA).requests.create({ siteId: w.siteA, plotId: plot(1).id }),
      "BAD_REQUEST",
      "buyer_required",
    );
    await denied(as(w.multi).requests.create({ siteId: w.siteA, plotId: plot(1).id }), "BAD_REQUEST", "buyer_required");
    await denied(
      as(w.customer1.userId).requests.create({ siteId: w.siteA, plotId: plot(1).id, buyer: WALK_IN }),
      "BAD_REQUEST",
      "buyer_not_allowed",
    );
    await denied(
      as(w.staffA).requests.create({ siteId: w.siteA, plotId: plot(1).id, buyer: { mobile: "12345", name: "X" } }),
      "BAD_REQUEST",
    );
    expect(await fixtures.request.count({ where: { siteId: w.siteA } })).toBe(0);
  });

  it("refuses an accountant and a land owner, who cannot send requests", async () => {
    await reserve(1);
    for (const userId of [w.accountant, w.owner]) {
      await denied(
        as(userId).requests.create({ siteId: w.siteA, plotId: plot(1).id, buyer: WALK_IN }),
        "FORBIDDEN",
        "no_permission",
      );
    }
  });
});

describe("sending is refused in order (AC-7)", () => {
  it("counts every send against the hold actions' limit, a refused one included", async () => {
    for (let n = 0; n < 10; n += 1) {
      expect(await as(w.customer1.userId).requests.create({ siteId: w.siteA, plotId: plot(1).id })).toMatchObject({
        outcome: "not_set_aside",
      });
    }
    await denied(
      as(w.customer1.userId).requests.create({ siteId: w.siteA, plotId: plot(1).id }),
      "TOO_MANY_REQUESTS",
      "rate_limited",
    );
  });

  it("refuses a site that is not Pre launch or Launched", async () => {
    await reserve(1);
    await setSiteStatus("sold_out");
    expect(await as(w.customer1.userId).requests.create({ siteId: w.siteA, plotId: plot(1).id })).toEqual({
      outcome: "site_not_open",
    });
  });

  it("answers a second request on the same plot with the first, and caps open requests at 3 a site", async () => {
    await reserve(1, 2, 3, 4);
    const first = await send(w.customer1.userId, 1);

    expect(await as(w.customer1.userId).requests.create({ siteId: w.siteA, plotId: plot(1).id })).toEqual({
      outcome: "already_requested",
      requestId: first,
    });
    await send(w.customer1.userId, 2);
    await send(w.customer1.userId, 3);
    expect(await as(w.customer1.userId).requests.create({ siteId: w.siteA, plotId: plot(4).id })).toEqual({
      outcome: "request_limit",
      plotNumbers: ["1", "2", "3"],
    });
    // The cap is per buyer: staff sending for that buyer meet it too.
    expect(
      await as(w.staffA).requests.create({
        siteId: w.siteA,
        plotId: plot(4).id,
        buyer: { mobile: "9876543210", name: "Asha Patel" },
      }),
    ).toMatchObject({ outcome: "request_limit" });
  });

  it("refuses a customer login with no buyer record before anything else", async () => {
    await reserve(1);
    const lonely = (
      await fixtures.user.create({
        data: { id: randomUUID(), name: "Lonely", email: `lonely-${randomUUID()}@example.test` },
      })
    ).id;
    await fixtures.siteMember.create({ data: { tenantId: w.t1, siteId: w.siteA, userId: lonely, role: "customer" } });

    await denied(
      as(lonely).requests.create({ siteId: w.siteA, plotId: plot(1).id }),
      "PRECONDITION_FAILED",
      "no_customer_profile",
    );
  });

  it("lets a buyer who holds another plot still send a request", async () => {
    await reserve(1);
    await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: plot(5).id });

    expect(await as(w.customer1.userId).requests.create({ siteId: w.siteA, plotId: plot(1).id })).toMatchObject({
      outcome: "sent",
    });
  });
});

describe("withdraw (AC-13)", () => {
  it("lets the sender withdraw, and the buyer withdraw one staff sent for them, on a site in any status", async () => {
    await reserve(1, 2);
    const own = await send(w.customer1.userId, 1);
    const forThem = await send(w.staffA, 2, { mobile: "9876543210", name: "Asha Patel" });
    await setSiteStatus("sold_out");

    expect(await as(w.customer1.userId).requests.withdraw({ siteId: w.siteA, requestId: own })).toEqual({
      outcome: "withdrawn",
    });
    expect(await as(w.customer1.userId).requests.withdraw({ siteId: w.siteA, requestId: forThem })).toEqual({
      outcome: "withdrawn",
    });
    expect(await requestRow(own)).toMatchObject({ status: "withdrawn", decidedBy: w.customer1.userId });
    expect(live.published.at(-1)).toMatchObject({ type: "requests.changed", siteId: w.siteA });
  });

  it("refuses anyone else, a builder admin included, and a request no longer open", async () => {
    await reserve(1);
    const requestId = await send(w.customer1.userId, 1);

    await denied(as(w.admin1).requests.withdraw({ siteId: w.siteA, requestId }), "FORBIDDEN", "not_owner");
    await denied(as(w.staffA).requests.withdraw({ siteId: w.siteA, requestId }), "FORBIDDEN", "not_owner");
    await denied(as(w.customer2.userId).requests.withdraw({ siteId: w.siteA, requestId }), "FORBIDDEN", "not_owner");

    await as(w.admin1).requests.decide({ siteId: w.siteA, requestId, decision: "approve" });
    expect(await as(w.customer1.userId).requests.withdraw({ siteId: w.siteA, requestId })).toEqual({
      outcome: "not_open",
      status: "approved",
    });
  });
});

describe("reject (AC-12)", () => {
  it("records the reason, which the buyer reads, on a site in any status", async () => {
    await reserve(1);
    const requestId = await send(w.customer1.userId, 1);
    await setSiteStatus("sold_out");

    expect(
      await as(w.admin1).requests.decide({
        siteId: w.siteA,
        requestId,
        decision: "reject",
        note: "  Kept for family ",
      }),
    ).toEqual({ outcome: "rejected" });

    expect(await requestRow(requestId)).toMatchObject({
      status: "rejected",
      decisionNote: "Kept for family",
      decidedBy: w.admin1,
      closeReason: null,
    });
    const decided = await as(w.customer1.userId).requests.list({ siteId: w.siteA, view: "decided" });
    expect(decided.requests).toEqual([
      expect.objectContaining({ id: requestId, status: "rejected", decisionNote: "Kept for family" }),
    ]);
    expect(await fixtures.plot.findUniqueOrThrow({ where: { id: plot(1).id } })).toMatchObject({ status: "reserved" });
  });

  it("needs a reason of 5 to 500 characters, and refuses a request no longer open", async () => {
    await reserve(1);
    const requestId = await send(w.customer1.userId, 1);

    await denied(
      as(w.admin1).requests.decide({ siteId: w.siteA, requestId, decision: "reject", note: "no" }),
      "BAD_REQUEST",
    );
    await as(w.customer1.userId).requests.withdraw({ siteId: w.siteA, requestId });
    expect(
      await as(w.admin1).requests.decide({ siteId: w.siteA, requestId, decision: "reject", note: "Kept for family" }),
    ).toEqual({ outcome: "not_open", status: "withdrawn" });
  });

  it("is refused to staff, brokers, customers, and accountants", async () => {
    await reserve(1);
    const requestId = await send(w.customer1.userId, 1);
    for (const userId of [w.staffA, w.multi, w.customer1.userId, w.accountant]) {
      await denied(
        as(userId).requests.decide({ siteId: w.siteA, requestId, decision: "reject", note: "Kept for family" }),
        "FORBIDDEN",
        "no_permission",
      );
    }
  });
});

describe("deciding your own request (AC-14)", () => {
  it("refuses an admin approving or rejecting a request they sent", async () => {
    await reserve(1);
    const requestId = await send(w.admin1, 1, WALK_IN);

    expect(await as(w.admin1).requests.decide({ siteId: w.siteA, requestId, decision: "approve" })).toEqual({
      outcome: "own_request",
    });
    expect(
      await as(w.admin1).requests.decide({ siteId: w.siteA, requestId, decision: "reject", note: "Kept for family" }),
    ).toEqual({ outcome: "own_request" });
    expect(await requestRow(requestId)).toMatchObject({ status: "open" });
    const listed = await as(w.admin1).requests.list({ siteId: w.siteA, view: "open" });
    expect(listed.requests[0]?.canDecide).toBe(false);
  });

  it("refuses an admin deciding a request whose buyer record is their own", async () => {
    await reserve(1);
    await fixtures.customer.create({
      data: { tenantId: w.t1, name: "Admin Buyer", mobile: "9111111111", userId: w.admin1 },
    });
    const requestId = await send(w.staffA, 1, { mobile: "9111111111", name: "Admin Buyer" });

    expect(await as(w.admin1).requests.decide({ siteId: w.siteA, requestId, decision: "approve" })).toEqual({
      outcome: "own_request",
    });
  });
});

describe("approve refusals leave the request as it was (AC-11)", () => {
  it("refuses a buyer who already holds a plot, naming it", async () => {
    await reserve(1);
    const requestId = await send(w.customer1.userId, 1);
    await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: plot(5).id });

    expect(await as(w.admin1).requests.decide({ siteId: w.siteA, requestId, decision: "approve" })).toEqual({
      outcome: "hold_limit",
      heldPlotNumber: "5",
    });
    expect(await requestRow(requestId)).toMatchObject({ status: "open" });
    expect(await fixtures.plot.findUniqueOrThrow({ where: { id: plot(1).id } })).toMatchObject({ status: "reserved" });
  });

  it("refuses on a site that is not open", async () => {
    await reserve(1);
    const requestId = await send(w.customer1.userId, 1);
    await setSiteStatus("sold_out");

    expect(await as(w.admin1).requests.decide({ siteId: w.siteA, requestId, decision: "approve" })).toEqual({
      outcome: "site_not_open",
    });
    expect(await requestRow(requestId)).toMatchObject({ status: "open" });
  });
});

describe("the Requests list and badge by role (AC-9, AC-22)", () => {
  it("shows staff every request, a broker only theirs, and refuses an accountant", async () => {
    await reserve(1, 2);
    const byBroker = await send(w.multi, 1, WALK_IN);
    await send(w.customer1.userId, 2);

    const staff = await as(w.staffA).requests.list({ siteId: w.siteA, view: "open" });
    expect(staff.requests.map((row) => row.plot.number)).toEqual(["1", "2"]);
    expect(staff.requests[0]).toMatchObject({ sentBy: { id: w.multi, name: "multi" }, canDecide: false });
    expect(staff.requests[0]).not.toHaveProperty("buyerActivity");

    const broker = await as(w.multi).requests.list({ siteId: w.siteA, view: "open" });
    expect(broker.requests.map((row) => row.id)).toEqual([byBroker]);
    expect(broker.requests[0]).not.toHaveProperty("sentBy");
    expect(broker.requests[0]).not.toHaveProperty("reason");

    await denied(as(w.accountant).requests.list({ siteId: w.siteA, view: "open" }), "FORBIDDEN", "no_permission");
  });

  it("tells a decider the buyer's other open requests and the plot they hold", async () => {
    await reserve(1, 2);
    const first = await send(w.customer1.userId, 1);
    await send(w.customer1.userId, 2);
    await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: plot(5).id });

    const listed = await as(w.admin1).requests.list({ siteId: w.siteA, view: "open" });
    expect(listed.requests.find((row) => row.id === first)).toMatchObject({
      canDecide: true,
      buyerActivity: { openRequestPlots: ["2"], heldPlotNumber: "5" },
    });
  });

  it("orders Decided newest first and pages with a cursor", async () => {
    await reserve(1, 2, 3);
    const ids = [
      await send(w.customer1.userId, 1),
      await send(w.customer1.userId, 2),
      await send(w.customer2.userId, 3),
    ];
    for (const requestId of ids) {
      await as(w.admin1).requests.decide({ siteId: w.siteA, requestId, decision: "reject", note: "Kept for family" });
    }

    const first = await as(w.admin1).requests.list({ siteId: w.siteA, view: "decided", limit: 2 });
    expect(first.requests.map((row) => row.id)).toEqual([ids[2], ids[1]]);
    expect(first.nextCursor).not.toBeNull();
    const second = await as(w.admin1).requests.list({
      siteId: w.siteA,
      view: "decided",
      limit: 2,
      cursor: first.nextCursor ?? undefined,
    });
    expect(second.requests.map((row) => row.id)).toEqual([ids[0]]);
    expect(second.nextCursor).toBeNull();
    expect(first.requests[0]).toMatchObject({ decidedBy: { id: w.admin1, name: "admin1" } });
  });

  it("counts the open requests an admin may decide, less their own, and refuses staff", async () => {
    await reserve(1, 2);
    await send(w.customer1.userId, 1);
    await send(w.admin1, 2, WALK_IN);

    expect(await as(w.admin1).requests.decidableCount({ siteId: w.siteA })).toEqual({ open: 1 });
    await denied(as(w.staffA).requests.decidableCount({ siteId: w.siteA }), "FORBIDDEN", "no_permission");
  });

  it("counts requests for walk in buyers, who have no login, like every other decidable request", async () => {
    await reserve(1, 2);
    await send(w.staffA, 1, WALK_IN);
    await send(w.customer1.userId, 2);

    const listed = await as(w.admin1).requests.list({ siteId: w.siteA, view: "open" });
    expect(listed.requests.filter((row) => row.canDecide)).toHaveLength(2);
    expect(await as(w.admin1).requests.decidableCount({ siteId: w.siteA })).toEqual({ open: 2 });
  });
});
