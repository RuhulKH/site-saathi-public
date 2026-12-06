import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor as callerWith, denied } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";

// Spec 0014, milestone 1: an admin sets a plot aside, a customer requests it, the admin approves it into a hold,
// staff book it, and a release sends it back to Reserved. Against real Postgres, as the app login.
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
const plotRow = (id: string) => fixtures.plot.findUniqueOrThrow({ where: { id } });

const reserve = (plotId: string, note?: string) =>
  as(w.admin1).plots.setAside({
    siteId: w.siteA,
    plotIds: [plotId],
    target: { status: "reserved", reason: "vip", note },
  });

async function sentRequestId(userId: string, plotId: string): Promise<string> {
  const sent = await as(userId).requests.create({ siteId: w.siteA, plotId });
  if (sent.outcome !== "sent") throw new Error(`expected sent, got ${sent.outcome}`);
  return sent.request.id;
}

async function approvedHoldId(requestId: string): Promise<string> {
  const decided = await as(w.admin1).requests.decide({ siteId: w.siteA, requestId, decision: "approve" });
  if (decided.outcome !== "approved") throw new Error(`expected approved, got ${decided.outcome}`);
  return decided.holdId;
}

describe("plots.setAside, one plot (AC-1, AC-2, AC-21)", () => {
  it("reserves an Available plot with its reason and note in one audited write, and publishes its status", async () => {
    const plot = w.plots[0]!;

    const saved = await reserve(plot.id, "  for the MLA  ");

    expect(saved).toEqual({
      outcome: "saved",
      changed: [{ plotId: plot.id, number: "1", status: "reserved" }],
      skipped: [],
      closedRequests: 0,
    });
    expect(await plotRow(plot.id)).toMatchObject({
      status: "reserved",
      reservedReason: "vip",
      reservedNote: "for the MLA",
      siteOwnerId: null,
      statusVersion: 1,
      updatedBy: w.admin1,
    });
    expect(live.published).toEqual([
      {
        type: "plot.status",
        siteId: w.siteA,
        plotId: plot.id,
        status: "reserved",
        statusVersion: 1,
        at: expect.any(String),
      },
    ]);
    const entries = await fixtures.auditEvent.findMany({
      where: { entityType: "plot", entityId: plot.id, op: "update" },
    });
    expect(entries.map((entry) => [entry.action, entry.actorId, entry.changedFields])).toEqual([
      ["plot.reserve", w.admin1, ["reserved_note", "reserved_reason", "status", "status_changed_at", "status_version"]],
    ]);
  });

  it("makes it Available again, clearing the reason and note, and skips a plot that is not set aside", async () => {
    const plot = w.plots[0]!;
    await reserve(plot.id, "gate side");

    const saved = await as(w.admin1).plots.setAside({
      siteId: w.siteA,
      plotIds: [plot.id, w.plots[1]!.id],
      target: { status: "available" },
    });

    expect(saved).toMatchObject({
      outcome: "saved",
      changed: [{ plotId: plot.id, status: "available" }],
      skipped: [{ plotId: w.plots[1]!.id, number: "2", status: "available", why: "not_eligible" }],
    });
    expect(await plotRow(plot.id)).toMatchObject({ status: "available", reservedReason: null, reservedNote: null });
  });

  it("is a builder admin's alone: staff and customers are refused", async () => {
    for (const userId of [w.staffA, w.customer1.userId]) {
      await denied(
        as(userId).plots.setAside({ siteId: w.siteA, plotIds: [w.plots[1]!.id], target: { status: "not_for_sale" } }),
        "FORBIDDEN",
        "no_permission",
      );
    }
    expect(await plotRow(w.plots[1]!.id)).toMatchObject({ status: "available" });
  });
});

describe("a customer's request, approved into a hold (AC-6, AC-10, AC-21)", () => {
  it("sends, lists, approves into a hold that remembers Reserved, and books at the counter", async () => {
    const plot = w.plots[0]!;
    await reserve(plot.id);
    live.published.length = 0;

    const requestId = await sentRequestId(w.customer1.userId, plot.id);
    expect(await fixtures.request.findUniqueOrThrow({ where: { id: requestId } })).toMatchObject({
      status: "open",
      type: "reserved_plot_booking",
      plotId: plot.id,
      customerId: w.customer1.customerId,
      siteOwnerId: null,
      brokerId: null,
      requestedBy: w.customer1.userId,
      decidedAt: null,
    });
    expect(live.published).toEqual([{ type: "requests.changed", siteId: w.siteA, at: expect.any(String) }]);

    const listed = await as(w.admin1).requests.list({ siteId: w.siteA, view: "open" });
    expect(listed.requests).toEqual([
      expect.objectContaining({
        id: requestId,
        status: "open",
        plot: { id: plot.id, number: "1", status: "reserved" },
        reason: "vip",
        buyer: expect.objectContaining({ id: w.customer1.customerId, mobile: "9876543210" }),
        sentBy: "buyer",
        decidedBy: null,
        canDecide: true,
      }),
    ]);
    // The buyer sees their own request, but neither the reason nor who sent or decided it.
    const own = await as(w.customer1.userId).requests.list({ siteId: w.siteA, view: "open", plotId: plot.id });
    expect(own.requests).toHaveLength(1);
    expect(own.requests[0]).not.toHaveProperty("reason");
    expect(own.requests[0]).not.toHaveProperty("sentBy");
    expect(own.requests[0]?.canDecide).toBe(false);
    expect((await as(w.customer2.userId).requests.list({ siteId: w.siteA, view: "open" })).requests).toEqual([]);

    live.published.length = 0;
    const holdId = await approvedHoldId(requestId);

    expect(await plotRow(plot.id)).toMatchObject({ status: "held", reservedReason: "vip", statusVersion: 2 });
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: holdId } })).toMatchObject({
      status: "active",
      customerId: w.customer1.customerId,
      heldBy: w.admin1,
      restoreStatus: "reserved",
      brokerId: null,
      priceListId: w.priceListA,
    });
    expect(await fixtures.request.findUniqueOrThrow({ where: { id: requestId } })).toMatchObject({
      status: "approved",
      holdId,
      decidedBy: w.admin1,
      closeReason: null,
    });
    expect(live.published.map((event) => event.type)).toEqual(["plot.status", "requests.changed"]);
    const actions = await fixtures.auditEvent.findMany({
      where: {
        OR: [
          { entityType: "request", entityId: requestId },
          { entityType: "hold", entityId: holdId },
        ],
      },
      orderBy: { seq: "asc" },
    });
    expect(actions.map((entry) => [entry.entityType, entry.op, entry.action])).toEqual([
      ["request", "insert", "booking.book_reserved"],
      ["hold", "insert", "reserved_booking.decide"],
      ["request", "update", "reserved_booking.decide"],
    ]);

    const queue = await as(w.staffA).holds.listActive({ siteId: w.siteA, plotId: plot.id });
    expect(queue.holds).toEqual([expect.objectContaining({ id: holdId, restoreStatus: "reserved" })]);

    const booked = await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "hold", holdId },
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise: 100_000n,
    });
    expect(booked).toMatchObject({ outcome: "booked", replayed: false });
    expect(await plotRow(plot.id)).toMatchObject({ status: "booked" });
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: holdId } })).toMatchObject({ status: "converted" });
  });

  it("closes the plot's other open requests as another_approved", async () => {
    const plot = w.plots[0]!;
    await reserve(plot.id);
    const first = await sentRequestId(w.customer1.userId, plot.id);
    const second = await sentRequestId(w.customer2.userId, plot.id);

    await approvedHoldId(first);

    expect(await fixtures.request.findUniqueOrThrow({ where: { id: second } })).toMatchObject({
      status: "rejected",
      closeReason: "another_approved",
      decidedBy: null,
      decidedAt: expect.any(Date),
    });
    const decided = await as(w.customer2.userId).requests.list({ siteId: w.siteA, view: "decided" });
    expect(decided.requests).toEqual([
      expect.objectContaining({ id: second, status: "rejected", closeReason: "another_approved" }),
    ]);
  });

  it("refuses a request on a plot that is not set aside, and approving it twice", async () => {
    const plot = w.plots[0]!;
    expect(await as(w.customer1.userId).requests.create({ siteId: w.siteA, plotId: plot.id })).toEqual({
      outcome: "not_set_aside",
      plotNumber: "1",
    });
    await reserve(plot.id);
    const requestId = await sentRequestId(w.customer1.userId, plot.id);
    await approvedHoldId(requestId);
    expect(await as(w.admin1).requests.decide({ siteId: w.siteA, requestId, decision: "approve" })).toEqual({
      outcome: "not_open",
      status: "approved",
    });
  });
});

describe("a hold from a set aside plot ends where it began (AC-16)", () => {
  it("returns the plot to Reserved with its reason and note when staff release the hold", async () => {
    const plot = w.plots[0]!;
    await reserve(plot.id, "family");
    const holdId = await approvedHoldId(await sentRequestId(w.customer1.userId, plot.id));

    const released = await as(w.staffA).holds.release({ siteId: w.siteA, holdId, reason: "no_cash" });

    expect(released).toEqual({ outcome: "released" });
    expect(await plotRow(plot.id)).toMatchObject({ status: "reserved", reservedReason: "vip", reservedNote: "family" });
  });

  it("returns it to Reserved when the buyer releases their own hold", async () => {
    const plot = w.plots[0]!;
    await reserve(plot.id);
    const holdId = await approvedHoldId(await sentRequestId(w.customer1.userId, plot.id));

    await as(w.customer1.userId).holds.release({ siteId: w.siteA, holdId });

    expect(await plotRow(plot.id)).toMatchObject({ status: "reserved", reservedReason: "vip" });
  });

  it("returns it to Reserved on a desk swap at the counter, never through Available", async () => {
    const plot = w.plots[0]!;
    await reserve(plot.id);
    await approvedHoldId(await sentRequestId(w.customer1.userId, plot.id));

    const booked = await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "direct", plotId: w.plots[1]!.id, buyer: { mobile: "9876543210", name: "Customer One" } },
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise: 100_000n,
      releaseOtherHold: true,
    });

    expect(booked).toMatchObject({ outcome: "booked" });
    expect(await plotRow(plot.id)).toMatchObject({ status: "reserved", reservedReason: "vip" });
    const moves = await fixtures.auditEvent.findMany({
      where: { entityType: "plot", entityId: plot.id, op: "update" },
      orderBy: { seq: "asc" },
    });
    expect(moves.map((entry) => (entry.after as { status?: string } | null)?.status)).toEqual([
      "reserved",
      "held",
      "reserved",
    ]);
  });

  it("frees a plain hold to Available as before", async () => {
    const plot = w.plots[0]!;
    const held = await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: plot.id });
    if (held.outcome !== "held") throw new Error("expected held");

    await as(w.staffA).holds.release({ siteId: w.siteA, holdId: held.hold.id, reason: "no_cash" });

    expect(await plotRow(plot.id)).toMatchObject({ status: "available", reservedReason: null });
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: held.hold.id } })).toMatchObject({
      restoreStatus: null,
    });
  });
});

describe("Site history (AC-21)", () => {
  it("lists a request's entries under the site, each named by its plot", async () => {
    const plot = w.plots[0]!;
    await reserve(plot.id);
    const requestId = await sentRequestId(w.customer1.userId, plot.id);
    await approvedHoldId(requestId);

    const history = await as(w.admin1).audit.history({ siteId: w.siteA, entityType: "site", entityId: w.siteA });

    const entries = history.entries.filter((entry) => entry.entityType === "request");
    expect(entries.map((entry) => [entry.op, entry.action, entry.subject])).toEqual([
      ["update", "reserved_booking.decide", { type: "request", plotNumber: "1" }],
      ["insert", "booking.book_reserved", { type: "request", plotNumber: "1" }],
    ]);
  });
});

describe("Make available closes the plot's open requests (AC-4)", () => {
  it("closes them as plot_changed in the same save, and says how many", async () => {
    const plot = w.plots[0]!;
    await reserve(plot.id);
    const requestId = await sentRequestId(w.customer1.userId, plot.id);
    live.published.length = 0;

    const saved = await as(w.admin1).plots.setAside({
      siteId: w.siteA,
      plotIds: [plot.id],
      target: { status: "available" },
    });

    expect(saved).toMatchObject({ outcome: "saved", closedRequests: 1 });
    expect(await fixtures.request.findUniqueOrThrow({ where: { id: requestId } })).toMatchObject({
      status: "rejected",
      closeReason: "plot_changed",
      decidedBy: null,
    });
    expect(live.published.map((event) => event.type)).toEqual(["plot.status", "requests.changed"]);
    const closing = await fixtures.auditEvent.findFirstOrThrow({
      where: { entityType: "request", entityId: requestId, op: "update" },
    });
    expect(closing.action).toBe("plot.reserve");
  });

  it("closes nothing when only the note changes", async () => {
    const plot = w.plots[0]!;
    await reserve(plot.id, "first");
    const requestId = await sentRequestId(w.customer1.userId, plot.id);

    const saved = await reserve(plot.id, "second");

    expect(saved).toMatchObject({ outcome: "saved", closedRequests: 0, changed: [{ plotId: plot.id }] });
    expect(await fixtures.request.findUniqueOrThrow({ where: { id: requestId } })).toMatchObject({ status: "open" });
  });
});
