import { randomUUID } from "node:crypto";

import { createPrismaClient } from "@site-saathi/db";
import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { publishTestPriceList } from "@site-saathi/db/test/prices";
import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor as callerWith, denied } from "../../test/access-world";
import { isPlotStatusEvent } from "../../lib/events";
import {
  BOOKING_WORLD_PRICE_PAISE,
  BOOKING_WORLD_RATE_PAISE,
  createBookingWorld,
  type BookingWorld,
} from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";
import { financialYear } from "./numbers";

// Spec 0005: bookings, numbers, receipts, and reprints against real Postgres, as the app login.
const app = createTestClient({ poolMax: 30 });
const fixtures = createFixtureClient({ poolMax: 4 });
// The owner login, only to add and drop a test trigger (the app login cannot change tables).
const owner = createPrismaClient({ DATABASE_URL: inject("ownerDatabaseUrl") }, { poolMax: 1 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect(), owner.$disconnect()]);
});

let w: BookingWorld;
let live: ReturnType<typeof memoryLive>;
let fy: string;

beforeEach(async () => {
  w = await createBookingWorld(fixtures, { plotCount: 55 });
  live = memoryLive();
  const [clock] = await fixtures.$queryRaw<{ now: Date }[]>`SELECT now()`;
  fy = financialYear(clock!.now);
});

const as = (userId: string) => callerWith(resolver, userId, live.live).caller;

/**
 * Spec 0003 and 0005 (AC-19): a plot is `held` exactly when it has one active hold, and `booked`
 * exactly when it has an active or completed booking, in both directions.
 */
async function expectStatusesMatchRows(siteId: string) {
  const mismatches = await fixtures.$queryRaw<{ number: string }[]>`
    SELECT p.number FROM plot p
    WHERE p.site_id = ${siteId}::uuid AND (
      (p.status = 'held') <> EXISTS (SELECT 1 FROM hold h WHERE h.plot_id = p.id AND h.status = 'active')
      OR (p.status = 'booked') <> EXISTS (SELECT 1 FROM booking b WHERE b.plot_id = p.id AND b.status IN ('active', 'completed'))
    )`;
  expect(mismatches).toEqual([]);
}
const plot = (n: number) => w.plots[n - 1]!;
/** The list price of every plot in the booking world (spec 0010): what the counter shows and sends. */
const TOTAL = BOOKING_WORLD_PRICE_PAISE;
const AMOUNT = 1_00_000_00n;

async function claim(userId: string, n: number) {
  const result = await as(userId).holds.claim({ siteId: w.siteA, plotId: plot(n).id });
  if (result.outcome !== "held") throw new Error(`claim ${n}: ${result.outcome}`);
  return result.hold.id;
}

const bookHold = (holdId: string, clientRef = randomUUID(), userId = w.staffA) =>
  as(userId).bookings.create({
    siteId: w.siteA,
    clientRef,
    source: { kind: "hold", holdId },
    expectedListPricePaise: TOTAL,
    plan: w.planA,
    amountPaise: AMOUNT,
  });

const bookDirect = (
  n: number,
  buyer: { mobile: string; name: string },
  extra: { clientRef?: string; releaseOtherHold?: boolean } = {},
) =>
  as(w.staffA).bookings.create({
    siteId: w.siteA,
    clientRef: extra.clientRef ?? randomUUID(),
    source: { kind: "direct", plotId: plot(n).id, buyer },
    expectedListPricePaise: TOTAL,
    plan: w.planA,
    amountPaise: AMOUNT,
    releaseOtherHold: extra.releaseOtherHold,
  });

describe("booking a hold (AC-5, AC-11, AC-13)", () => {
  it("books the plot, converts the hold, and writes one booking and one cash receipt, numbered for the site", async () => {
    const holdId = await claim(w.customer1.userId, 45);
    live.published.length = 0;

    const result = await bookHold(holdId);

    expect(result).toMatchObject({
      outcome: "booked",
      replayed: false,
      booking: { number: "AP-B-0001" },
      payment: { receiptNumber: `AP/${fy}/00001` },
      receipt: {
        copy: "original",
        receiptNumber: `AP/${fy}/00001`,
        bookingNumber: "AP-B-0001",
        amountPaise: AMOUNT,
        totalPaise: TOTAL,
        buyer: { name: "Asha Patel", mobile: "9876543210" },
        plot: { number: "45", widthFt: 12, depthFt: 40, areaSqft: 480 },
        receivedBy: "staffA",
        site: {
          name: "Site A",
          address: { line: null, locality: null, taluka: null, district: null, state: null, pin: null },
          rera: null,
        },
      },
    });
    const booked = result as Extract<typeof result, { outcome: "booked" }>;
    const booking = await fixtures.booking.findUniqueOrThrow({ where: { id: booked.booking.id } });
    expect(booking).toMatchObject({
      status: "active",
      totalPaise: TOTAL,
      priceListId: w.priceListA,
      listPricePaise: TOTAL,
      discountPaise: 0n,
      discountReason: null,
      priceSnapshot: {
        v: 1,
        priceListId: w.priceListA,
        version: 1,
        pricedAt: expect.any(String),
        areaSqft: "480.00",
        lines: [{ group: "base", basis: "per_sqft", ratePaisePerSqft: 375_000, amountPaise: 1_800_000_00 }],
        listPricePaise: 1_800_000_00,
        discountPaise: 0,
        totalPaise: 1_800_000_00,
      },
      brokerId: null,
      bookedBy: w.staffA,
      customerId: w.customer1.customerId,
      plotId: plot(45).id,
    });
    const payment = await fixtures.payment.findUniqueOrThrow({ where: { id: booked.payment.id } });
    expect(payment).toMatchObject({
      direction: "incoming",
      purpose: "booking_amount",
      mode: "cash",
      status: "cleared",
      amountPaise: AMOUNT,
      receivedBy: w.staffA,
      bookingId: booking.id,
    });
    expect(payment.receivedAt).toEqual(booking.bookedAt);
    expect(booked.receipt.issuedAt).toEqual(payment.receivedAt);
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: holdId } })).toMatchObject({
      status: "converted",
      bookingId: booking.id,
      endedBy: w.staffA,
    });
    expect(await fixtures.plot.findUniqueOrThrow({ where: { id: plot(45).id } })).toMatchObject({
      status: "booked",
      statusVersion: 2,
    });
    expect(live.published).toEqual([
      expect.objectContaining({ plotId: plot(45).id, status: "booked", statusVersion: 2 }),
    ]);

    const entries = await fixtures.auditEvent.findMany({
      where: { actorId: w.staffA, action: "booking.create", tenantId: w.t1 },
      orderBy: { seq: "asc" },
    });
    expect(entries.map((entry) => [entry.entityType, entry.op])).toEqual([
      ["plot", "update"],
      ["booking", "insert"],
      // Spec 0011: its plan and schedule, and the booking amount applied to the first row.
      ["booking_plan", "insert"],
      ["installment", "insert"],
      ["payment", "insert"],
      ["payment_allocation", "insert"],
      ["installment", "update"],
      ["hold", "update"],
    ]);
  });

  it("answers hold_not_active for a released hold and changes nothing", async () => {
    const holdId = await claim(w.customer1.userId, 45);
    await as(w.staffA).holds.release({ siteId: w.siteA, holdId, reason: "no_cash" });

    expect(await bookHold(holdId)).toEqual({ outcome: "hold_not_active", plotNumber: "45" });
    expect(await fixtures.booking.count({ where: { siteId: w.siteA } })).toBe(0);
  });

  it("rejects an amount of zero, and answers amount_above_total for more than the total (spec 0010, AC-14)", async () => {
    const holdId = await claim(w.customer1.userId, 45);
    const book = (amountPaise: bigint, expectedListPricePaise = TOTAL) =>
      as(w.staffA).bookings.create({
        siteId: w.siteA,
        clientRef: randomUUID(),
        source: { kind: "hold", holdId },
        expectedListPricePaise,
        plan: w.planA,
        amountPaise,
      });

    await denied(book(0n), "BAD_REQUEST");
    await denied(book(AMOUNT, 10n ** 13n), "BAD_REQUEST");
    expect(await book(TOTAL + 1n)).toEqual({ outcome: "amount_above_total", totalPaise: TOTAL });
    await expect(book(TOTAL)).resolves.toMatchObject({ outcome: "booked" });
  });
});

describe("discounts (spec 0010, AC-13, AC-14)", () => {
  const DISCOUNT = 50_000_00n;
  const REASON = "Paid the full amount on launch day";
  const bookWithDiscount = (
    userId: string,
    holdId: string,
    discount: { amountPaise: bigint; reason: string },
    amountPaise = AMOUNT,
  ) =>
    as(userId).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "hold", holdId },
      expectedListPricePaise: TOTAL,
      plan: w.planA,
      discount,
      amountPaise,
    });

  it("refuses a discount from staff with FORBIDDEN no_permission before any lock, writing nothing but the denial", async () => {
    const holdId = await claim(w.customer1.userId, 45);

    await denied(
      bookWithDiscount(w.staffA, holdId, { amountPaise: DISCOUNT, reason: REASON }),
      "FORBIDDEN",
      "no_permission",
    );

    expect(await fixtures.booking.count({ where: { siteId: w.siteA } })).toBe(0);
    expect(await fixtures.plot.findUniqueOrThrow({ where: { id: plot(45).id } })).toMatchObject({ status: "held" });
    const denials = await fixtures.auditEvent.findMany({ where: { actorId: w.staffA, outcome: "denied" } });
    expect(denials).toEqual([
      expect.objectContaining({ action: "booking.discount", reason: "no_permission", siteId: w.siteA, tenantId: w.t1 }),
    ]);
    // Ids and the reason code only: the discount reason never reaches the audit trail of a refusal.
    expect(
      JSON.stringify(denials, (_, value: unknown) => (typeof value === "bigint" ? String(value) : value)),
    ).not.toContain(REASON);
  });

  it("books an admin's discount with its reason: the total is the list price less the discount, frozen in the snapshot", async () => {
    const holdId = await claim(w.customer1.userId, 45);

    const result = await bookWithDiscount(w.admin1, holdId, { amountPaise: DISCOUNT, reason: `  ${REASON}  ` });

    expect(result).toMatchObject({ outcome: "booked", receipt: { listPricePaise: TOTAL, discountPaise: DISCOUNT } });
    const booked = result as Extract<typeof result, { outcome: "booked" }>;
    expect(booked.receipt.totalPaise).toBe(TOTAL - DISCOUNT);
    expect(await fixtures.booking.findUniqueOrThrow({ where: { id: booked.booking.id } })).toMatchObject({
      listPricePaise: TOTAL,
      discountPaise: DISCOUNT,
      discountReason: REASON,
      totalPaise: TOTAL - DISCOUNT,
      priceSnapshot: {
        listPricePaise: Number(TOTAL),
        discountPaise: Number(DISCOUNT),
        totalPaise: Number(TOTAL - DISCOUNT),
      },
    });
  });

  it("answers discount_too_large for a discount equal to the list price, and amount_above_total over the discounted total", async () => {
    const holdId = await claim(w.customer1.userId, 45);

    expect(await bookWithDiscount(w.admin1, holdId, { amountPaise: TOTAL, reason: REASON })).toEqual({
      outcome: "discount_too_large",
      listPricePaise: TOTAL,
    });
    expect(
      await bookWithDiscount(w.admin1, holdId, { amountPaise: DISCOUNT, reason: REASON }, TOTAL - DISCOUNT + 1n),
    ).toEqual({ outcome: "amount_above_total", totalPaise: TOTAL - DISCOUNT });
    expect(await fixtures.booking.count({ where: { siteId: w.siteA } })).toBe(0);
  });

  it("refuses a discount that is not whole rupees, or has no reason, as a bad request", async () => {
    const holdId = await claim(w.customer1.userId, 45);

    await denied(bookWithDiscount(w.admin1, holdId, { amountPaise: DISCOUNT + 50n, reason: REASON }), "BAD_REQUEST");
    await denied(bookWithDiscount(w.admin1, holdId, { amountPaise: DISCOUNT, reason: "   " }), "BAD_REQUEST");
  });
});

describe("Book now for a walk in buyer (AC-4, AC-6)", () => {
  it("books an Available plot in one step with no hold, creating the buyer by mobile", async () => {
    const result = await bookDirect(46, { mobile: "9000000101", name: "Kiran Desai" });

    expect(result).toMatchObject({
      outcome: "booked",
      receipt: { buyer: { name: "Kiran Desai", mobile: "9000000101" } },
    });
    expect(await fixtures.hold.count({ where: { plotId: plot(46).id } })).toBe(0);
    expect(await fixtures.plot.findUniqueOrThrow({ where: { id: plot(46).id } })).toMatchObject({
      status: "booked",
      statusVersion: 1,
    });
  });

  it("converts the buyer's own hold on the same plot", async () => {
    const holdId = await claim(w.customer1.userId, 46);

    const result = await bookDirect(46, { mobile: "9876543210", name: "Asha Patel" });

    expect(result).toMatchObject({ outcome: "booked" });
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: holdId } })).toMatchObject({ status: "converted" });
  });

  it("answers just_taken for a plot someone else holds", async () => {
    await claim(w.customer2.userId, 46);
    expect(await bookDirect(46, { mobile: "9876543210", name: "Asha Patel" })).toEqual({
      outcome: "just_taken",
      plotNumber: "46",
    });
  });

  it("asks before a desk swap, then releases the other hold and books the new plot in one transaction", async () => {
    const heldId = await claim(w.customer1.userId, 45);
    const clientRef = randomUUID();

    const ask = await bookDirect(46, { mobile: "9876543210", name: "Asha Patel" }, { clientRef });
    expect(ask).toEqual({ outcome: "buyer_has_hold", holdId: heldId, heldPlotNumber: "45" });
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: heldId } })).toMatchObject({ status: "active" });

    live.published.length = 0;
    const swapped = await bookDirect(
      46,
      { mobile: "9876543210", name: "Asha Patel" },
      { clientRef, releaseOtherHold: true },
    );

    expect(swapped).toMatchObject({ outcome: "booked", replayed: false });
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: heldId } })).toMatchObject({
      status: "released",
      releaseReason: "buyer_changed_mind",
      endedBy: w.staffA,
    });
    expect(await fixtures.plot.findUniqueOrThrow({ where: { id: plot(45).id } })).toMatchObject({
      status: "available",
    });
    expect(
      live.published
        .filter(isPlotStatusEvent)
        .map((event) => [event.plotId, event.status])
        .toSorted(),
    ).toEqual(
      [
        [plot(45).id, "available"],
        [plot(46).id, "booked"],
      ].toSorted(),
    );
    await expectStatusesMatchRows(w.siteA);
  });
});

describe("one clientRef, one booking (AC-7)", () => {
  it("returns the first booking as a duplicate on a resend, writing nothing new", async () => {
    const clientRef = randomUUID();
    const first = await bookDirect(46, { mobile: "9000000102", name: "Neha Rao" }, { clientRef });

    const again = await bookDirect(46, { mobile: "9000000102", name: "Neha Rao", ...{} }, { clientRef });

    expect(again).toMatchObject({ outcome: "booked", replayed: true, receipt: { copy: "duplicate" } });
    expect(again).toMatchObject({
      booking: (first as { booking: object }).booking,
      payment: (first as { payment: object }).payment,
    });
    expect(await fixtures.payment.count({ where: { clientRef } })).toBe(1);
  });

  it("gives one booking, one payment, and one customer row to parallel duplicates for a new mobile", async () => {
    const clientRef = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 3 }, () => bookDirect(47, { mobile: "9000000103", name: "Parallel Buyer" }, { clientRef })),
    );

    expect(results.filter((result) => result.outcome === "booked" && !result.replayed)).toHaveLength(1);
    expect(results.filter((result) => result.outcome === "booked" && result.replayed)).toHaveLength(2);
    expect(await fixtures.booking.count({ where: { siteId: w.siteA } })).toBe(1);
    expect(await fixtures.customer.count({ where: { tenantId: w.t1, mobile: "9000000103" } })).toBe(1);
  });

  it("writes not even a filled in address on a replay", async () => {
    const clientRef = randomUUID();
    await bookDirect(48, { mobile: "9000000104", name: "Later Address" }, { clientRef });

    await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef,
      expectedListPricePaise: TOTAL,
      plan: w.planA,
      amountPaise: AMOUNT,
      source: {
        kind: "direct",
        plotId: plot(48).id,
        buyer: { mobile: "9000000104", name: "Later Address", address: "New address" },
      },
    });

    expect(
      (await fixtures.customer.findFirstOrThrow({ where: { tenantId: w.t1, mobile: "9000000104" } })).address,
    ).toBeNull();
  });

  it("refuses a clientRef already used on another site of the builder with client_ref_reused, revealing nothing", async () => {
    await fixtures.site.update({ where: { id: w.siteB }, data: { status: "pre_launch", code: "BS" } });
    await publishTestPriceList(
      fixtures,
      { tenantId: w.t1, siteId: w.siteB },
      { baseRatePaisePerSqft: BOOKING_WORLD_RATE_PAISE },
    );
    const clientRef = randomUUID();
    await as(w.admin1).bookings.create({
      siteId: w.siteB,
      clientRef,
      expectedListPricePaise: TOTAL,
      plan: w.planB,
      amountPaise: AMOUNT,
      source: { kind: "direct", plotId: w.plotB, buyer: { mobile: "9000000105", name: "Site B Buyer" } },
    });

    await denied(
      bookDirect(49, { mobile: "9000000106", name: "Site A Buyer" }, { clientRef }),
      "BAD_REQUEST",
      "client_ref_reused",
    );
    expect(await fixtures.customer.count({ where: { tenantId: w.t1, mobile: "9000000106" } })).toBe(0);
  });
});

describe("gap free numbers (AC-8)", () => {
  it("gives 50 concurrent bookings 50 distinct, consecutive booking and receipt numbers, times rising with receipts", async () => {
    const results = await Promise.all(
      Array.from({ length: 50 }, (_, index) =>
        bookDirect(index + 1, { mobile: `90000002${String(index).padStart(2, "0")}`, name: `Buyer ${index}` }),
      ),
    );

    expect(results.every((result) => result.outcome === "booked")).toBe(true);
    const payments = await fixtures.payment.findMany({ where: { siteId: w.siteA }, orderBy: { receiptNumber: "asc" } });
    expect(payments.map((payment) => payment.receiptNumber)).toEqual(
      Array.from({ length: 50 }, (_, index) => `AP/${fy}/${String(index + 1).padStart(5, "0")}`),
    );
    const bookings = await fixtures.booking.findMany({ where: { siteId: w.siteA }, orderBy: { number: "asc" } });
    expect(bookings.map((booking) => booking.number)).toEqual(
      Array.from({ length: 50 }, (_, index) => `AP-B-${String(index + 1).padStart(4, "0")}`),
    );
    for (let index = 1; index < payments.length; index += 1) {
      expect(payments[index]!.receivedAt.getTime()).toBeGreaterThanOrEqual(payments[index - 1]!.receivedAt.getTime());
    }
    await expectStatusesMatchRows(w.siteA);
  }, 60_000);

  it("uses up no number on a booking that rolls back", async () => {
    await bookDirect(1, { mobile: "9000000301", name: "First" });
    expect(await bookDirect(1, { mobile: "9000000302", name: "Second" })).toEqual({
      outcome: "just_taken",
      plotNumber: "1",
    });

    const next = await bookDirect(2, { mobile: "9000000303", name: "Third" });
    expect(next).toMatchObject({ booking: { number: "AP-B-0002" }, payment: { receiptNumber: `AP/${fy}/00002` } });
  });
});

describe("a failure inside the booking transaction (AC-13)", () => {
  it("rolls back the plot, the hold, the booking, and their audit entries, and publishes nothing", async () => {
    const holdId = await claim(w.customer1.userId, 45);
    live.published.length = 0;
    const trigger = `test_fail_${randomUUID().replaceAll("-", "")}`;
    // As the owner, a trigger that fails this site's booking number only, after the plot, booking,
    // and hold writes of the transaction (and their audit rows) are already made.
    await owner.$executeRawUnsafe(
      `CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced failure'; END; $$`,
    );
    await owner.$executeRawUnsafe(
      `CREATE TRIGGER ${trigger} BEFORE INSERT OR UPDATE ON number_sequence FOR EACH ROW WHEN (NEW.scope = 'booking:${w.siteA}') EXECUTE FUNCTION ${trigger}()`,
    );
    try {
      await expect(bookHold(holdId)).rejects.toThrow();
    } finally {
      await owner.$executeRawUnsafe(`DROP TRIGGER ${trigger} ON number_sequence`);
      await owner.$executeRawUnsafe(`DROP FUNCTION ${trigger}()`);
    }

    expect(live.published).toEqual([]);
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: holdId } })).toMatchObject({ status: "active" });
    expect(await fixtures.plot.findUniqueOrThrow({ where: { id: plot(45).id } })).toMatchObject({
      status: "held",
      statusVersion: 1,
    });
    expect(await fixtures.auditEvent.count({ where: { action: "booking.create", tenantId: w.t1 } })).toBe(0);
  });
});

describe("a release racing a booking of the same hold (AC-9, AC-18)", () => {
  it("has exactly one winner, and the loser changes nothing", async () => {
    for (let round = 0; round < 5; round += 1) {
      const holdId = await claim(w.customer1.userId, 10 + round);
      const [released, booked] = await Promise.all([
        callerWith(resolver, w.customer1.userId, memoryLive().live).caller.holds.release({ siteId: w.siteA, holdId }),
        bookHold(holdId),
      ]);
      expect([released.outcome === "released", booked.outcome === "booked"].filter(Boolean)).toHaveLength(1);
      if (booked.outcome !== "booked")
        expect(booked).toEqual({ outcome: "hold_not_active", plotNumber: String(10 + round) });
      const status = (await fixtures.plot.findUniqueOrThrow({ where: { id: plot(10 + round).id } })).status;
      expect(status).toBe(booked.outcome === "booked" ? "booked" : "available");
    }
    await expectStatusesMatchRows(w.siteA);
  });
});

describe("receipts and reprints (AC-11, AC-15)", () => {
  async function booking() {
    const result = await bookHold(await claim(w.customer1.userId, 45));
    return (result as Extract<typeof result, { outcome: "booked" }>).payment.id;
  }

  it("shows any later view as a duplicate, to every role that may see the payment", async () => {
    const paymentId = await booking();
    for (const userId of [w.staffA, w.admin1, w.owner, w.accountant, w.customer1.userId]) {
      await expect(as(userId).payments.receipt({ siteId: w.siteA, paymentId })).resolves.toMatchObject({
        copy: "duplicate",
        receiptNumber: `AP/${fy}/00001`,
      });
    }
    await denied(as(w.customer2.userId).payments.receipt({ siteId: w.siteA, paymentId }), "FORBIDDEN", "not_owner");
  });

  it("records a duplicate print by staff as receipt.reprinted, and refuses anyone without payment.record", async () => {
    const paymentId = await booking();

    await as(w.staffA).payments.logReprint({ siteId: w.siteA, paymentId });

    const events = await fixtures.auditEvent.findMany({
      where: { kind: "event", action: "receipt.reprinted", entityId: paymentId },
    });
    expect(events).toEqual([
      expect.objectContaining({ entityType: "payment", actorId: w.staffA, siteId: w.siteA, tenantId: w.t1 }),
    ]);
    for (const userId of [w.owner, w.accountant, w.customer1.userId]) {
      await denied(as(userId).payments.logReprint({ siteId: w.siteA, paymentId }), "FORBIDDEN", "no_permission");
    }
  });
});

describe("who may book (AC-14, AC-15)", () => {
  // Spec 0015: brokers never record cash, so they are refused like the read only roles.
  it("refuses brokers, land owners, accountants, and customers with no_permission", async () => {
    const holdId = await claim(w.customer1.userId, 45);
    for (const userId of [w.multi, w.owner, w.accountant, w.customer1.userId]) {
      await denied(bookHold(holdId, randomUUID(), userId), "FORBIDDEN", "no_permission");
    }
  });

  it("refuses a booking with site_not_open on a closed site, and a hold of another site", async () => {
    const holdId = await claim(w.customer1.userId, 45);
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "sold_out" } });
    await denied(bookHold(holdId), "PRECONDITION_FAILED", "site_not_open");
    await denied(
      as(w.admin1).bookings.create({
        siteId: w.siteB,
        clientRef: randomUUID(),
        source: { kind: "hold", holdId },
        expectedListPricePaise: TOTAL,
        plan: w.planB,
        amountPaise: AMOUNT,
      }),
      "FORBIDDEN",
      "no_role_on_site",
    );
  });
});

describe("bookings.list (AC-12, AC-15)", () => {
  beforeEach(async () => {
    await bookHold(await claim(w.customer1.userId, 1));
    await bookDirect(2, { mobile: "9000000401", name: "Second Buyer" });
    await bookDirect(3, { mobile: "9876543211", name: "Ravi Shah" });
  });

  it("lists every booking newest first with its booking amount and receipt, paged by (booked_at, id)", async () => {
    const first = await as(w.staffA).bookings.list({ siteId: w.siteA, limit: 2 });
    const second = await as(w.staffA).bookings.list({ siteId: w.siteA, limit: 2, cursor: first.nextCursor! });

    const rows = [...first.bookings, ...second.bookings];
    expect(rows.map((row) => row.plot.number)).toEqual(["3", "2", "1"]);
    expect(second.nextCursor).toBeNull();
    expect(rows[2]).toMatchObject({
      number: "AP-B-0001",
      status: "active",
      customer: { name: "Asha Patel", mobile: "9876543210" },
      bookingAmount: { amountPaise: AMOUNT, receiptNumber: `AP/${fy}/00001` },
    });
  });

  it("finds one plot's booking for the plot panel", async () => {
    const { bookings } = await as(w.staffA).bookings.list({ siteId: w.siteA, plotId: plot(2).id });
    expect(bookings.map((row) => row.customer.name)).toEqual(["Second Buyer"]);
  });

  it("shows a customer only their own bookings, a broker none until #17, and the land owner and accountant all", async () => {
    expect(
      (await as(w.customer1.userId).bookings.list({ siteId: w.siteA })).bookings.map((row) => row.plot.number),
    ).toEqual(["1"]);
    expect(
      (await as(w.customer2.userId).bookings.list({ siteId: w.siteA })).bookings.map((row) => row.plot.number),
    ).toEqual(["3"]);
    expect((await as(w.multi).bookings.list({ siteId: w.siteA })).bookings).toEqual([]);
    expect((await as(w.owner).bookings.list({ siteId: w.siteA })).bookings).toHaveLength(3);
    expect((await as(w.accountant).bookings.list({ siteId: w.siteA })).bookings).toHaveLength(3);
  });
});

describe("a booking's sale price (spec 0010, AC-11, AC-15, AC-16)", () => {
  const DISCOUNT = 25_000_00n;
  const REASON = "Neighbour of an earlier buyer";
  let paymentId: string;

  beforeEach(async () => {
    const result = await as(w.admin1).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "hold", holdId: await claim(w.customer1.userId, 7) },
      expectedListPricePaise: TOTAL,
      plan: w.planA,
      discount: { amountPaise: DISCOUNT, reason: REASON },
      amountPaise: AMOUNT,
    });
    paymentId = (result as Extract<typeof result, { outcome: "booked" }>).payment.id;
  });

  const rowFor = async (userId: string) =>
    (await as(userId).bookings.list({ siteId: w.siteA, plotId: plot(7).id })).bookings[0];

  it("lists the frozen price with its lines, and the discount reason only for callers who see every booking", async () => {
    const sale = {
      listPricePaise: TOTAL,
      discountPaise: DISCOUNT,
      totalPaise: TOTAL - DISCOUNT,
      lines: [{ group: "base", basis: "per_sqft", ratePaisePerSqft: BOOKING_WORLD_RATE_PAISE, amountPaise: TOTAL }],
    };
    for (const userId of [w.admin1, w.staffA, w.owner, w.accountant]) {
      expect(await rowFor(userId)).toMatchObject({ ...sale, discountReason: REASON });
    }
    // The buyer sees their own sale price and discount, never the reason; another customer sees no row at all.
    expect(await rowFor(w.customer1.userId)).toMatchObject({ ...sale, discountReason: null });
    expect(await rowFor(w.customer2.userId)).toBeUndefined();
    expect(await rowFor(w.multi)).toBeUndefined();
  });

  it("keeps the sale price after a new list is published and the plot changes, read from the booking alone", async () => {
    const before = await rowFor(w.staffA);
    await publishTestPriceList(
      fixtures,
      { tenantId: w.t1, siteId: w.siteA },
      { baseRatePaisePerSqft: 999_900n, effectiveFrom: new Date(Date.now() - 1_000) },
    );
    // As a map republish would: a corrected area and a new corner flag on the sold plot.
    await fixtures.plot.update({ where: { id: plot(7).id }, data: { areaSqft: 600, isCorner: true } });

    expect(await rowFor(w.staffA)).toEqual(before);
    expect(before).toMatchObject({ listPricePaise: TOTAL, totalPaise: TOTAL - DISCOUNT });
    await expect(as(w.staffA).payments.receipt({ siteId: w.siteA, paymentId })).resolves.toMatchObject({
      listPricePaise: TOTAL,
      discountPaise: DISCOUNT,
      totalPaise: TOTAL - DISCOUNT,
    });
  });
});
