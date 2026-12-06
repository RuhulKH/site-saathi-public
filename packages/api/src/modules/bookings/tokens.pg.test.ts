import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor as callerWith, denied } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryJobs } from "../../test/memory-jobs";
import { memoryLive } from "../../test/memory-live";
import { expireHold } from "./expire";
import { holdExpireJobId } from "./jobs";
import { financialYear } from "./numbers";

// Spec 0016, milestone 2: Take token, Hold with token, and the booking that applies tokens ahead of its cash. Against
// real Postgres, as the app login.
const app = createTestClient({ poolMax: 10 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

/** ₹11,000, the sample site's token. */
const TOKEN = 11_000_00n;
const AMOUNT = 1_00_000_00n;
const MINUTE = 60_000;

let w: BookingWorld;
let live: ReturnType<typeof memoryLive>;
let jobs: ReturnType<typeof memoryJobs>;
let fy: string;

beforeEach(async () => {
  w = await createBookingWorld(fixtures, { plotCount: 6 });
  await fixtures.site.update({ where: { id: w.siteA }, data: { tokenPaise: TOKEN } });
  live = memoryLive();
  jobs = memoryJobs();
  const [clock] = await fixtures.$queryRaw<{ now: Date }[]>`SELECT now()`;
  fy = financialYear(clock!.now);
});

const as = (userId: string) => callerWith(resolver, userId, live.live, jobs.jobs).caller;
const plot = (n: number) => w.plots[n - 1]!;
const holdRow = (id: string) => fixtures.hold.findUniqueOrThrow({ where: { id } });
const tokensOf = (holdId: string) => fixtures.payment.findMany({ where: { holdId } });
const receiptNo = (n: number) => `AP/${fy}/${String(n).padStart(5, "0")}`;
const AUDIT = { actorType: "system" as const, actorId: "job:holds:holds.expire", action: "job:holds:holds.expire" };

async function claim(userId: string, n: number) {
  const result = await as(userId).holds.claim({ siteId: w.siteA, plotId: plot(n).id });
  if (result.outcome !== "held") throw new Error(`claim ${n}: ${result.outcome}`);
  return result.hold;
}

const takeToken = (holdId: string, clientRef: string = randomUUID(), userId = w.staffA) =>
  as(userId).holds.recordToken({ siteId: w.siteA, holdId, clientRef });

const holdWithToken = (
  n: number,
  buyer: { mobile: string; name: string },
  clientRef: string = randomUUID(),
  userId = w.staffA,
) => as(userId).holds.createForBuyer({ siteId: w.siteA, plotId: plot(n).id, buyer, token: { clientRef } });

async function pastDue(holdId: string) {
  await fixtures.$executeRaw`
    UPDATE hold SET expires_at = date_trunc('milliseconds', clock_timestamp()) - interval '1 millisecond'
    WHERE id = ${holdId}::uuid`;
}

describe("holds.recordToken, Take token (AC-4)", () => {
  it("takes the site's token in cash with a receipt and stretches the hold to the token length", async () => {
    const hold = await claim(w.customer1.userId, 1);
    jobs.added.length = 0;

    const result = await takeToken(hold.id);

    if (result.outcome !== "token_recorded") throw new Error(`expected token_recorded, got ${result.outcome}`);
    expect(result).toMatchObject({ replayed: false, payment: { receiptNumber: receiptNo(1) } });
    const [token] = await tokensOf(hold.id);
    expect(token).toMatchObject({
      id: result.payment.id,
      direction: "incoming",
      purpose: "token",
      mode: "cash",
      status: "cleared",
      amountPaise: TOKEN,
      customerId: w.customer1.customerId,
      bookingId: null,
      receivedBy: w.staffA,
      receiptNumber: receiptNo(1),
    });
    const row = await holdRow(hold.id);
    expect(row.tokenPaise).toBe(TOKEN);
    expect(row.expiresAt).toEqual(result.expiresAt);
    // The later of where it was (2 hours) and now plus the token length (48 hours).
    expect(row.expiresAt!.getTime() - token!.receivedAt.getTime()).toBeGreaterThan(47 * 60 * MINUTE);
    expect(result.receipt).toMatchObject({
      copy: "original",
      purpose: "token",
      receiptNumber: receiptNo(1),
      bookingNumber: null,
      listPricePaise: null,
      totalPaise: null,
      schedule: null,
      amountPaise: TOKEN,
      buyer: { name: "Asha Patel", mobile: "9876543210" },
      plot: { number: "1" },
      token: { holdUntil: row.expiresAt },
    });
    expect(jobs.added).toEqual([
      expect.objectContaining({ queue: "holds", id: holdExpireJobId(hold.id, row.expiresAt!) }),
    ]);
    expect(live.published).toContainEqual({ type: "holds.changed", siteId: w.siteA, at: expect.any(String) });

    const entries = await fixtures.auditEvent.findMany({
      where: {
        OR: [
          { entityType: "payment", entityId: token!.id },
          { entityType: "hold", entityId: hold.id, op: "update" },
        ],
      },
      orderBy: { seq: "asc" },
    });
    expect(entries.map((entry) => [entry.entityType, entry.op, entry.action])).toEqual([
      ["payment", "insert", "payment.record"],
      ["hold", "update", "payment.record"],
    ]);
  });

  it("returns the first token for the same clientRef, writing nothing new", async () => {
    const hold = await claim(w.customer1.userId, 1);
    const clientRef = randomUUID();
    const first = await takeToken(hold.id, clientRef);

    const again = await takeToken(hold.id, clientRef);

    expect(again).toMatchObject({ outcome: "token_recorded", replayed: true, receipt: { copy: "duplicate" } });
    if (first.outcome !== "token_recorded" || again.outcome !== "token_recorded") throw new Error("expected tokens");
    expect(again.payment).toEqual(first.payment);
    expect(await tokensOf(hold.id)).toHaveLength(1);
  });

  it("answers token_exists, tokens_off, and hold_not_active, changing nothing", async () => {
    const hold = await claim(w.customer1.userId, 1);
    await takeToken(hold.id);
    expect(await takeToken(hold.id)).toEqual({ outcome: "token_exists", receiptNumber: receiptNo(1) });

    const other = await claim(w.customer2.userId, 2);
    await fixtures.site.update({ where: { id: w.siteA }, data: { tokenPaise: null } });
    expect(await takeToken(other.id)).toEqual({ outcome: "tokens_off" });

    await fixtures.site.update({ where: { id: w.siteA }, data: { tokenPaise: TOKEN } });
    await pastDue(other.id);
    expect(await takeToken(other.id)).toEqual({ outcome: "hold_not_active", plotNumber: "2" });
    expect(await tokensOf(other.id)).toEqual([]);
  });

  it("refuses brokers and customers, and a clientRef that already paid for something else", async () => {
    const hold = await claim(w.customer1.userId, 1);
    await denied(takeToken(hold.id, randomUUID(), w.multi), "FORBIDDEN", "no_permission");
    await denied(takeToken(hold.id, randomUUID(), w.customer1.userId), "FORBIDDEN", "no_permission");

    const booked = await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "direct", plotId: plot(3).id, buyer: { mobile: "9000016101", name: "Earlier Buyer" } },
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise: AMOUNT,
    });
    if (booked.outcome !== "booked") throw new Error(`expected booked, got ${booked.outcome}`);
    const used = await fixtures.payment.findUniqueOrThrow({ where: { id: booked.payment.id } });
    await denied(takeToken(hold.id, used.clientRef), "BAD_REQUEST", "client_ref_reused");
  });

  it("refuses a clientRef already used for another hold's token, so that hold's receipt never answers for this one", async () => {
    const first = await claim(w.customer1.userId, 1);
    const second = await claim(w.customer2.userId, 2);
    const clientRef = randomUUID();
    await takeToken(first.id, clientRef);

    await denied(takeToken(second.id, clientRef), "BAD_REQUEST", "client_ref_reused");
    expect(await tokensOf(second.id)).toEqual([]);
    expect((await holdRow(second.id)).tokenPaise).toBe(0n);
  });
});

describe("holds.createForBuyer with a token, Hold with token (AC-5)", () => {
  it("holds on the token length and writes the token and its receipt in one transaction", async () => {
    const result = await holdWithToken(1, { mobile: "9000016102", name: "Token Buyer" });

    if (result.outcome !== "held" || !result.token) throw new Error("expected a held token");
    const row = await holdRow(result.hold.id);
    expect(row.tokenPaise).toBe(TOKEN);
    expect(row.expiresAt!.getTime() - row.createdAt.getTime()).toBeGreaterThan(47 * 60 * MINUTE);
    expect(jobs.added).toEqual([expect.objectContaining({ delayMs: 48 * 60 * MINUTE })]);
    expect(await tokensOf(result.hold.id)).toEqual([
      expect.objectContaining({ id: result.token.paymentId, amountPaise: TOKEN, receiptNumber: receiptNo(1) }),
    ]);
    expect(result).toMatchObject({ replayed: false, receipt: { copy: "original", purpose: "token" } });
  });

  it("replays the same clientRef with the first hold, token, and receipt", async () => {
    const clientRef = randomUUID();
    const buyer = { mobile: "9000016103", name: "Replay Buyer" };
    const first = await holdWithToken(1, buyer, clientRef);

    const again = await holdWithToken(1, buyer, clientRef);

    if (first.outcome !== "held" || again.outcome !== "held") throw new Error("expected holds");
    expect(again).toMatchObject({ replayed: true, hold: { id: first.hold.id }, token: first.token });
    expect(await fixtures.hold.count({ where: { siteId: w.siteA, status: "active" } })).toBe(1);
  });

  it("answers tokens_off on a site with no token, and refuses a broker sending a token", async () => {
    await fixtures.site.update({ where: { id: w.siteA }, data: { tokenPaise: null } });
    expect(await holdWithToken(1, { mobile: "9000016104", name: "No Token Buyer" })).toEqual({
      outcome: "tokens_off",
    });

    await fixtures.brokerAllocation.create({
      data: { tenantId: w.t1, siteId: w.siteA, plotId: plot(2).id, brokerId: w.multi, exclusive: true },
    });
    await denied(
      holdWithToken(2, { mobile: "9000016105", name: "Broker Buyer" }, randomUUID(), w.multi),
      "FORBIDDEN",
      "no_permission",
    );
    expect(await fixtures.hold.count({ where: { siteId: w.siteA } })).toBe(0);
  });
});

describe("booking applies the buyer's tokens ahead of the cash (AC-10)", () => {
  const book = (
    source:
      { kind: "hold"; holdId: string } | { kind: "direct"; plotId: string; buyer: { mobile: string; name: string } },
    expectedTokenPaymentIds: string[],
    amountPaise = AMOUNT,
    extra: { releaseOtherHold?: boolean } = {},
  ) =>
    as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source,
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise,
      expectedTokenPaymentIds,
      ...extra,
    });

  it("applies the hold's token first, lists it on the receipt, and counts it in paid to date", async () => {
    const held = await holdWithToken(1, { mobile: "9000016106", name: "Booking Buyer" });
    if (held.outcome !== "held" || !held.token) throw new Error("expected a held token");

    const result = await book({ kind: "hold", holdId: held.hold.id }, [held.token.paymentId]);

    if (result.outcome !== "booked") throw new Error(`expected booked, got ${result.outcome}`);
    const allocations = await fixtures.paymentAllocation.findMany({
      where: { bookingId: result.booking.id },
      orderBy: { createdAt: "asc" },
    });
    expect(allocations.map((row) => [row.paymentId, row.amountPaise])).toEqual(
      expect.arrayContaining([
        [held.token.paymentId, TOKEN],
        [result.payment.id, AMOUNT],
      ]),
    );
    const [row] = await fixtures.installment.findMany({ where: { bookingId: result.booking.id } });
    expect(row!.paidPaise).toBe(TOKEN + AMOUNT);
    expect(result.receipt.schedule).toMatchObject({
      tokens: [{ receiptNumber: held.token.receiptNumber, amountPaise: TOKEN }],
      settled: [{ appliedPaise: AMOUNT }],
      paidToDatePaise: TOKEN + AMOUNT,
      balancePaise: BOOKING_WORLD_PRICE_PAISE - TOKEN - AMOUNT,
    });
  });

  it("completes the booking when the tokens and the cash pay the whole payable", async () => {
    const held = await holdWithToken(1, { mobile: "9000016107", name: "Full Buyer" });
    if (held.outcome !== "held" || !held.token) throw new Error("expected a held token");

    const result = await book(
      { kind: "hold", holdId: held.hold.id },
      [held.token.paymentId],
      BOOKING_WORLD_PRICE_PAISE - TOKEN,
    );

    expect(result).toMatchObject({ outcome: "booked", bookingStatus: "completed" });
  });

  it("answers tokens_changed when the tokens are not the ones the counter showed, and counts tokens in the total", async () => {
    const held = await holdWithToken(1, { mobile: "9000016108", name: "Changed Buyer" });
    if (held.outcome !== "held" || !held.token) throw new Error("expected a held token");

    expect(await book({ kind: "hold", holdId: held.hold.id }, [])).toEqual({
      outcome: "tokens_changed",
      tokens: [{ paymentId: held.token.paymentId, receiptNumber: held.token.receiptNumber, amountPaise: TOKEN }],
    });
    expect(
      await book({ kind: "hold", holdId: held.hold.id }, [held.token.paymentId], BOOKING_WORLD_PRICE_PAISE),
    ).toEqual({ outcome: "amount_above_total", totalPaise: BOOKING_WORLD_PRICE_PAISE });
    expect(await fixtures.booking.count({ where: { siteId: w.siteA } })).toBe(0);
  });

  it("applies a Refund due token from an expired hold when the buyer books by Book now", async () => {
    const buyer = { mobile: "9000016109", name: "Late Buyer" };
    const held = await holdWithToken(1, buyer);
    if (held.outcome !== "held" || !held.token) throw new Error("expected a held token");
    await pastDue(held.hold.id);
    await expireHold(app, AUDIT, { tenantId: w.t1, siteId: w.siteA, holdId: held.hold.id });

    const quote = await as(w.staffA).prices.quote({
      siteId: w.siteA,
      source: { kind: "plot", plotId: plot(1).id, buyerMobile: buyer.mobile },
    });
    expect(quote).toMatchObject({
      outcome: "priced",
      tokens: { totalPaise: TOKEN, items: [{ paymentId: held.token.paymentId, plotNumber: "1" }] },
    });

    expect(await book({ kind: "direct", plotId: plot(1).id, buyer }, [held.token.paymentId])).toMatchObject({
      outcome: "booked",
    });
    expect(await fixtures.paymentAllocation.count({ where: { paymentId: held.token.paymentId } })).toBe(1);
  });

  it("applies the token of the hold a desk swap releases to the plot the buyer books", async () => {
    const buyer = { mobile: "9000016110", name: "Swap Buyer" };
    const held = await holdWithToken(1, buyer);
    if (held.outcome !== "held" || !held.token) throw new Error("expected a held token");

    const quote = await as(w.staffA).prices.quote({
      siteId: w.siteA,
      source: { kind: "plot", plotId: plot(2).id, buyerMobile: buyer.mobile },
    });
    expect(quote).toMatchObject({ tokens: { items: [{ paymentId: held.token.paymentId }] } });

    const result = await book({ kind: "direct", plotId: plot(2).id, buyer }, [held.token.paymentId], AMOUNT, {
      releaseOtherHold: true,
    });

    if (result.outcome !== "booked") throw new Error(`expected booked, got ${result.outcome}`);
    expect(await holdRow(held.hold.id)).toMatchObject({ status: "released" });
    expect(result.receipt.schedule?.tokens).toEqual([{ receiptNumber: held.token.receiptNumber, amountPaise: TOKEN }]);
  });

  it("quotes no tokens for a hold without one, or a mobile with no buyer yet", async () => {
    const hold = await claim(w.customer1.userId, 1);
    expect(
      await as(w.staffA).prices.quote({ siteId: w.siteA, source: { kind: "hold", holdId: hold.id } }),
    ).toMatchObject({ tokens: { totalPaise: 0n, items: [] } });
    expect(
      await as(w.staffA).prices.quote({
        siteId: w.siteA,
        source: { kind: "plot", plotId: plot(2).id, buyerMobile: "9000016199" },
      }),
    ).toMatchObject({ tokens: { totalPaise: 0n, items: [] } });
  });
});

describe("the token rules at the database (AC-14, AC-16)", () => {
  it("refuses a second token on one hold, and a token's allocation to another buyer's booking", async () => {
    const held = await holdWithToken(1, { mobile: "9000016111", name: "Rule Buyer" });
    if (held.outcome !== "held" || !held.token) throw new Error("expected a held token");
    const token = await fixtures.payment.findUniqueOrThrow({ where: { id: held.token.paymentId } });

    const second = fixtures.$executeRaw`
      INSERT INTO payment (tenant_id, site_id, customer_id, hold_id, direction, purpose, mode, status, amount_paise,
        received_by, receipt_number, client_ref)
      VALUES (${w.t1}::uuid, ${w.siteA}::uuid, ${token.customerId}::uuid, ${token.holdId}::uuid, 'incoming', 'token',
        'cash', 'cleared', 100, 'x', ${`AP/${fy}/99999`}, ${randomUUID()}::uuid)`;
    await expect(second).rejects.toMatchObject({
      meta: {
        driverAdapterError: { cause: { originalCode: "23505", constraint: { index: "payment_hold_token_key" } } },
      },
    });

    const other = await book(
      { kind: "direct", plotId: plot(2).id, buyer: { mobile: "9876543211", name: "Ravi Shah" } },
      [],
    );
    if (other.outcome !== "booked") throw new Error("expected another buyer's booking");
    const [row] = await fixtures.installment.findMany({ where: { bookingId: other.booking.id } });
    const misapplied = fixtures.$executeRaw`
      INSERT INTO payment_allocation (tenant_id, site_id, payment_id, booking_id, installment_id, kind, amount_paise)
      VALUES (${w.t1}::uuid, ${w.siteA}::uuid, ${token.id}::uuid, ${other.booking.id}::uuid, ${row!.id}::uuid,
        'installment', 100)`;
    await expect(misapplied).rejects.toMatchObject({
      meta: {
        driverAdapterError: { cause: { originalMessage: expect.stringContaining("received for another booking") } },
      },
    });
  });

  const refundRow = (token: { id: string; customerId: string | null }, amountPaise: bigint) => fixtures.$executeRaw`
    INSERT INTO payment (tenant_id, site_id, customer_id, refunds_payment_id, direction, purpose, mode, status,
      amount_paise, received_by, receipt_number, client_ref)
    VALUES (${w.t1}::uuid, ${w.siteA}::uuid, ${token.customerId}::uuid, ${token.id}::uuid, 'outgoing', 'refund', 'cash',
      'cleared', ${amountPaise}, 'x', ${`AP/RF/${fy}/${String(amountPaise).slice(-5)}`}, ${randomUUID()}::uuid)`;

  const rejectedWith = (text: string) => ({
    meta: { driverAdapterError: { cause: { originalMessage: expect.stringContaining(text) } } },
  });

  /** A row of this booking with money still due, to aim a stray allocation at. */
  async function openRowOf(bookingId: string) {
    const rows = await fixtures.installment.findMany({ where: { bookingId }, orderBy: { seq: "asc" } });
    const open = rows.find((row) => row.paidPaise < row.amountPaise);
    if (!open) throw new Error("expected a row with money due");
    return open;
  }

  const allocationOf = (tokenId: string, bookingId: string, installmentId: string, amountPaise: bigint) =>
    fixtures.$executeRaw`
      INSERT INTO payment_allocation (tenant_id, site_id, payment_id, booking_id, installment_id, kind, amount_paise)
      VALUES (${w.t1}::uuid, ${w.siteA}::uuid, ${tokenId}::uuid, ${bookingId}::uuid, ${installmentId}::uuid,
        'installment', ${amountPaise})`;

  it("refuses a refund larger than its token, and a second refund of one token", async () => {
    const held = await holdWithToken(1, { mobile: "9000016112", name: "Refund Rule Buyer" });
    if (held.outcome !== "held" || !held.token) throw new Error("expected a held token");
    const token = await fixtures.payment.findUniqueOrThrow({ where: { id: held.token.paymentId } });

    await expect(refundRow(token, TOKEN + 1n)).rejects.toMatchObject(rejectedWith("is larger than payment"));
    expect(await refundRow(token, TOKEN)).toBe(1);
    await expect(refundRow(token, TOKEN - 1n)).rejects.toMatchObject({
      meta: {
        driverAdapterError: { cause: { originalCode: "23505", constraint: { index: "payment_refunds_payment_key" } } },
      },
    });
  });

  it("refuses an applied token's refund, and its second application past the amount", async () => {
    const buyer = { mobile: "9000016113", name: "Applied Rule Buyer" };
    const held = await holdWithToken(1, buyer);
    if (held.outcome !== "held" || !held.token) throw new Error("expected a held token");
    const booked = await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "direct", plotId: plot(2).id, buyer },
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise: AMOUNT,
      releaseOtherHold: true,
      expectedTokenPaymentIds: [held.token.paymentId],
    });
    if (booked.outcome !== "booked") throw new Error(`expected a booking, got ${booked.outcome}`);
    const token = await fixtures.payment.findUniqueOrThrow({ where: { id: held.token.paymentId } });

    await expect(refundRow(token, TOKEN)).rejects.toMatchObject(rejectedWith("is both refunded and allocated"));
    const row = await openRowOf(booked.booking.id);
    await expect(allocationOf(token.id, booked.booking.id, row.id, 100n)).rejects.toMatchObject(
      rejectedWith(`would be allocated ${TOKEN + 100n} paise of its ${TOKEN}`),
    );
  });

  it("refuses an allocation of a refunded token", async () => {
    const buyer = { mobile: "9000016114", name: "Refunded Rule Buyer" };
    const held = await holdWithToken(1, buyer);
    if (held.outcome !== "held" || !held.token) throw new Error("expected a held token");
    await pastDue(held.hold.id);
    await expireHold(app, AUDIT, { tenantId: w.t1, siteId: w.siteA, holdId: held.hold.id });
    const refunded = await as(w.staffA).refunds.record({
      siteId: w.siteA,
      tokenPaymentId: held.token.paymentId,
      clientRef: randomUUID(),
    });
    expect(refunded).toMatchObject({ outcome: "refunded" });
    const booked = await book({ kind: "direct", plotId: plot(2).id, buyer }, []);
    if (booked.outcome !== "booked") throw new Error(`expected a booking, got ${booked.outcome}`);

    // The row's paid amount moves with the allocation, so only the refund rule is left to refuse the commit.
    const row = await openRowOf(booked.booking.id);
    const paid = row.paidPaise + 100n;
    const misapplied = fixtures.$transaction([
      allocationOf(held.token.paymentId, booked.booking.id, row.id, 100n),
      fixtures.$executeRaw`
        UPDATE installment SET paid_paise = ${paid},
          status = ${paid < row.amountPaise ? "partially_paid" : "paid"}::"InstallmentStatus"
        WHERE id = ${row.id}::uuid`,
    ]);
    await expect(misapplied).rejects.toThrow("is both refunded and allocated");
  });

  function book(
    source: { kind: "direct"; plotId: string; buyer: { mobile: string; name: string } },
    expectedTokenPaymentIds: string[],
  ) {
    return as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source,
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise: AMOUNT,
      expectedTokenPaymentIds,
    });
  }
});
