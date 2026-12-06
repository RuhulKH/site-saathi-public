import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor as callerWith, denied } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";

// Spec 0014, milestone 4: a builder admin holds or books a Reserved or Owner share plot directly, closing its
// requests; everyone else is refused; set aside saves follow the site gates; bulk saves skip by number and why.
// Against real Postgres, as the app login.
const app = createTestClient({ poolMax: 8 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

let w: BookingWorld;
let live: ReturnType<typeof memoryLive>;
let ownerRow: string;

beforeEach(async () => {
  w = await createBookingWorld(fixtures);
  live = memoryLive();
  ownerRow = (
    await fixtures.siteOwner.create({
      data: { tenantId: w.t1, siteId: w.siteA, userId: w.owner, sharePct: 100, canApproveReserved: true },
    })
  ).id;
});

const as = (userId: string) => callerWith(resolver, userId, live.live).caller;
const plot = (n: number) => w.plots[n - 1]!;
const plotRow = (n: number) => fixtures.plot.findUniqueOrThrow({ where: { id: plot(n).id } });
const WALK_IN = { mobile: "9000000099", name: "Walk In Buyer" };

const setAside = (numbers: number[], target: Parameters<ReturnType<typeof as>["plots"]["setAside"]>[0]["target"]) =>
  as(w.admin1).plots.setAside({ siteId: w.siteA, plotIds: numbers.map((n) => plot(n).id), target });

async function send(n: number): Promise<string> {
  const sent = await as(w.customer1.userId).requests.create({ siteId: w.siteA, plotId: plot(n).id });
  if (sent.outcome !== "sent") throw new Error(`expected sent, got ${sent.outcome}`);
  return sent.request.id;
}

const bookNow = (userId: string, n: number) =>
  as(userId).bookings.create({
    siteId: w.siteA,
    clientRef: randomUUID(),
    source: { kind: "direct", plotId: plot(n).id, buyer: WALK_IN },
    expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
    plan: w.planA,
    amountPaise: 100_000n,
  });

describe("the admin's direct path (AC-15, AC-17, AC-21)", () => {
  it("holds a Reserved plot for a buyer, remembering Reserved, closing its requests, audited as booking.book_reserved", async () => {
    await setAside([1], { status: "reserved", reason: "vip" });
    const requestId = await send(1);
    live.published.length = 0;

    const held = await as(w.admin1).holds.createForBuyer({ siteId: w.siteA, plotId: plot(1).id, buyer: WALK_IN });
    if (held.outcome !== "held") throw new Error(`expected held, got ${held.outcome}`);

    expect(await plotRow(1)).toMatchObject({ status: "held", reservedReason: "vip" });
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: held.hold.id } })).toMatchObject({
      restoreStatus: "reserved",
      heldBy: w.admin1,
    });
    expect(await fixtures.request.findUniqueOrThrow({ where: { id: requestId } })).toMatchObject({
      status: "rejected",
      closeReason: "another_approved",
    });
    expect(live.published.map((event) => event.type)).toEqual(["plot.status", "requests.changed"]);
    const entries = await fixtures.auditEvent.findMany({
      where: {
        OR: [
          { entityType: "hold", entityId: held.hold.id },
          { entityType: "plot", entityId: plot(1).id, op: "update" },
        ],
      },
      orderBy: { seq: "asc" },
    });
    expect(entries.map((entry) => [entry.entityType, entry.action])).toEqual([
      ["plot", "plot.reserve"],
      ["plot", "booking.book_reserved"],
      ["hold", "booking.book_reserved"],
    ]);

    await as(w.staffA).holds.release({ siteId: w.siteA, holdId: held.hold.id, reason: "no_cash" });
    expect(await plotRow(1)).toMatchObject({ status: "reserved", reservedReason: "vip" });
  });

  it("books an Owner share plot now, crediting its owner and closing its requests", async () => {
    await setAside([1], { status: "owner_share", siteOwnerId: ownerRow });
    const requestId = await send(1);

    const booked = await bookNow(w.admin1, 1);
    if (booked.outcome !== "booked") throw new Error(`expected booked, got ${booked.outcome}`);

    expect(await plotRow(1)).toMatchObject({ status: "booked", siteOwnerId: ownerRow });
    expect(await fixtures.booking.findUniqueOrThrow({ where: { id: booked.booking.id } })).toMatchObject({
      siteOwnerId: ownerRow,
    });
    expect(await fixtures.request.findUniqueOrThrow({ where: { id: requestId } })).toMatchObject({
      status: "rejected",
      closeReason: "another_approved",
    });
  });

  it("refuses staff a direct hold or booking of a set aside plot, and everyone a Not for sale plot", async () => {
    await setAside([1], { status: "reserved", reason: "legal" });
    await setAside([2], { status: "not_for_sale" });

    expect(await as(w.staffA).holds.createForBuyer({ siteId: w.siteA, plotId: plot(1).id, buyer: WALK_IN })).toEqual({
      outcome: "not_available",
      plotNumber: "1",
    });
    expect(await bookNow(w.staffA, 1)).toMatchObject({ outcome: "not_available", plotNumber: "1" });
    expect(await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: plot(1).id })).toMatchObject({
      outcome: "not_available",
    });
    expect(await as(w.admin1).holds.createForBuyer({ siteId: w.siteA, plotId: plot(2).id, buyer: WALK_IN })).toEqual({
      outcome: "not_available",
      plotNumber: "2",
    });
    expect(await bookNow(w.admin1, 2)).toMatchObject({ outcome: "not_available" });
    expect(await plotRow(1)).toMatchObject({ status: "reserved" });
    expect(await plotRow(2)).toMatchObject({ status: "not_for_sale" });
  });

  it("keeps the one hold per buyer rule on the admin's path", async () => {
    await setAside([1], { status: "reserved", reason: "vip" });
    await as(w.staffA).holds.createForBuyer({ siteId: w.siteA, plotId: plot(5).id, buyer: WALK_IN });

    expect(await as(w.admin1).holds.createForBuyer({ siteId: w.siteA, plotId: plot(1).id, buyer: WALK_IN })).toEqual({
      outcome: "hold_limit",
      heldPlotNumber: "5",
    });
  });
});

describe("bulk saves and site gates (AC-3, AC-19)", () => {
  it("saves every eligible plot in one transaction and reports the rest by number and why", async () => {
    await as(w.staffA).holds.createForBuyer({ siteId: w.siteA, plotId: plot(4).id, buyer: WALK_IN });
    await setAside([2], { status: "reserved", reason: "vip" });

    const saved = await setAside([1, 2, 3, 4], { status: "reserved", reason: "vip" });

    expect(saved).toMatchObject({
      outcome: "saved",
      changed: [
        { plotId: plot(1).id, number: "1", status: "reserved" },
        { plotId: plot(3).id, number: "3", status: "reserved" },
      ],
      skipped: [
        { plotId: plot(2).id, number: "2", status: "reserved", why: "unchanged" },
        { plotId: plot(4).id, number: "4", status: "held", why: "not_eligible" },
      ],
    });
  });

  it("skips a plot removed meanwhile as not found", async () => {
    const gone = (
      await fixtures.plot.create({
        data: { tenantId: w.t1, siteId: w.siteA, number: "99", sortOrder: 99, areaSqft: 480, deletedAt: new Date() },
      })
    ).id;

    const saved = await as(w.admin1).plots.setAside({
      siteId: w.siteA,
      plotIds: [gone, plot(1).id],
      target: { status: "not_for_sale" },
    });

    expect(saved).toMatchObject({
      changed: [{ plotId: plot(1).id }],
      skipped: [{ plotId: gone, number: null, status: null, why: "not_found" }],
    });
  });

  it("works on Draft and Sold out sites, and refuses a Closed one", async () => {
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "sold_out" } });
    expect(await setAside([1], { status: "reserved", reason: "vip" })).toMatchObject({ outcome: "saved" });
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "closed" } });
    await denied(setAside([2], { status: "not_for_sale" }), "PRECONDITION_FAILED", "site_closed");
  });

  it("reopens a Sold out site to Launched when a plot is made Available", async () => {
    await setAside([1], { status: "not_for_sale" });
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "sold_out" } });

    await setAside([1], { status: "available" });

    expect((await fixtures.site.findUniqueOrThrow({ where: { id: w.siteA } })).status).toBe("launched");
  });

  it("refuses the admin's direct hold on a site that is not open", async () => {
    await setAside([1], { status: "reserved", reason: "vip" });
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "sold_out" } });

    await denied(
      as(w.admin1).holds.createForBuyer({ siteId: w.siteA, plotId: plot(1).id, buyer: WALK_IN }),
      "PRECONDITION_FAILED",
      "site_not_open",
    );
  });
});
