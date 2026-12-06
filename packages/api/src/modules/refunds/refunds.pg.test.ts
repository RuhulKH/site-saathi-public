import { randomUUID } from "node:crypto";

import { softDelete } from "@site-saathi/db";
import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor as callerWith, denied } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryJobs } from "../../test/memory-jobs";
import { memoryLive } from "../../test/memory-live";
import { expireHold } from "../bookings/expire";
import { financialYear } from "../bookings/numbers";

// Spec 0016, milestone 3: Refunds due, refunds with their own series, and releasing a token hold. Against real
// Postgres, as the app login.
const app = createTestClient({ poolMax: 10 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

const TOKEN = 11_000_00n;
const JOB = { actorType: "system" as const, actorId: "job:holds:holds.expire", action: "job:holds:holds.expire" };

let w: BookingWorld;
let live: ReturnType<typeof memoryLive>;
let fy: string;

beforeEach(async () => {
  w = await createBookingWorld(fixtures, { plotCount: 6 });
  await fixtures.site.update({ where: { id: w.siteA }, data: { tokenPaise: TOKEN } });
  live = memoryLive();
  const [clock] = await fixtures.$queryRaw<{ now: Date }[]>`SELECT now()`;
  fy = financialYear(clock!.now);
});

const as = (userId: string) => callerWith(resolver, userId, live.live, memoryJobs().jobs).caller;
const plot = (n: number) => w.plots[n - 1]!;
const refundNo = (n: number) => `AP/RF/${fy}/${String(n).padStart(5, "0")}`;

/** Plot `n` held for a walk in buyer with the site's token, by staff. */
async function tokenHold(
  n: number,
  buyer = { mobile: `90000163${String(n).padStart(2, "0")}`, name: `Refund Buyer ${n}` },
) {
  const held = await as(w.staffA).holds.createForBuyer({
    siteId: w.siteA,
    plotId: plot(n).id,
    buyer,
    token: { clientRef: randomUUID() },
  });
  if (held.outcome !== "held" || !held.token) throw new Error(`expected a token hold, got ${held.outcome}`);
  return { holdId: held.hold.id, tokenId: held.token.paymentId, receiptNumber: held.token.receiptNumber, buyer };
}

async function pastDue(holdId: string) {
  await fixtures.$executeRaw`
    UPDATE hold SET expires_at = date_trunc('milliseconds', clock_timestamp()) - interval '1 millisecond'
    WHERE id = ${holdId}::uuid`;
}

async function expired(n: number) {
  const token = await tokenHold(n);
  await pastDue(token.holdId);
  await expireHold(app, JOB, { tenantId: w.t1, siteId: w.siteA, holdId: token.holdId });
  return token;
}

const refund = (tokenPaymentId: string, clientRef: string = randomUUID(), userId = w.staffA) =>
  as(userId).refunds.record({ siteId: w.siteA, tokenPaymentId, clientRef });
const listDue = (q?: string) => as(w.staffA).refunds.listDue({ siteId: w.siteA, ...(q ? { q } : {}) });

describe("refunds.listDue (AC-8)", () => {
  it("lists tokens whose hold expired or was released, newest first, with how each ended and the live count", async () => {
    const first = await expired(1);
    const second = await tokenHold(2);
    await as(w.staffA).holds.release({ siteId: w.siteA, holdId: second.holdId, reason: "no_cash" });
    await tokenHold(3); // still held: not due

    const due = await listDue();

    expect(due.total).toBe(2);
    expect(due.refunds).toEqual([
      {
        tokenPaymentId: second.tokenId,
        amountPaise: TOKEN,
        receiptNumber: second.receiptNumber,
        customer: { id: expect.any(String), name: second.buyer.name, mobile: second.buyer.mobile },
        plot: { id: plot(2).id, number: "2" },
        endedAs: "no_cash",
        endedAt: expect.any(Date),
      },
      expect.objectContaining({ tokenPaymentId: first.tokenId, endedAs: "expired" }),
    ]);
  });

  it("lists a token whose hold passed its deadline before expiry commits, and searches by name, mobile, or plot", async () => {
    const token = await tokenHold(4);
    await pastDue(token.holdId);

    expect((await listDue()).refunds.map((row) => [row.tokenPaymentId, row.endedAs])).toEqual([
      [token.tokenId, "expired"],
    ]);
    expect((await listDue("refund buyer 4")).refunds).toHaveLength(1);
    expect((await listDue(token.buyer.mobile.slice(0, 6))).refunds).toHaveLength(1);
    expect((await listDue("4")).refunds).toHaveLength(1);
    const none = await listDue("nobody");
    expect(none.refunds).toEqual([]);
    expect(none.total).toBe(1);
  });

  it("is staff's and builder admins' only", async () => {
    await denied(as(w.multi).refunds.listDue({ siteId: w.siteA }), "FORBIDDEN", "no_permission");
    await denied(as(w.customer1.userId).refunds.listDue({ siteId: w.siteA }), "FORBIDDEN", "no_permission");
    await denied(as(w.accountant).refunds.listDue({ siteId: w.siteA }), "FORBIDDEN", "no_permission");
  });
});

describe("refunds.record (AC-9)", () => {
  it("pays the token back from the refund series with its receipt, and the token leaves the list", async () => {
    const token = await expired(1);
    live.published.length = 0;

    const result = await refund(token.tokenId);

    if (result.outcome !== "refunded") throw new Error(`expected refunded, got ${result.outcome}`);
    expect(result).toMatchObject({ replayed: false, payment: { receiptNumber: refundNo(1) } });
    expect(await fixtures.payment.findUniqueOrThrow({ where: { id: result.payment.id } })).toMatchObject({
      direction: "outgoing",
      purpose: "refund",
      mode: "cash",
      status: "cleared",
      amountPaise: TOKEN,
      refundsPaymentId: token.tokenId,
      receivedBy: w.staffA,
      bookingId: null,
      holdId: null,
    });
    expect(result.receipt).toMatchObject({
      copy: "original",
      purpose: "refund",
      receiptNumber: refundNo(1),
      bookingNumber: null,
      amountPaise: TOKEN,
      plot: { number: "1" },
      refund: { tokenReceiptNumber: token.receiptNumber },
    });
    expect(live.published).toEqual([{ type: "holds.changed", siteId: w.siteA, at: expect.any(String) }]);
    expect((await listDue()).total).toBe(0);
  });

  it("replays the same clientRef, refuses a second refund, and numbers the next refund gap free", async () => {
    const token = await expired(1);
    const clientRef = randomUUID();
    const first = await refund(token.tokenId, clientRef);

    expect(await refund(token.tokenId, clientRef)).toMatchObject({ outcome: "refunded", replayed: true });
    expect(await refund(token.tokenId)).toEqual({ outcome: "not_refund_due", reason: "refunded" });
    expect(first).toMatchObject({ payment: { receiptNumber: refundNo(1) } });
    const other = await expired(2);
    expect(await refund(other.tokenId)).toMatchObject({ payment: { receiptNumber: refundNo(2) } });
  });

  it("refuses a token whose hold is still active, one a booking applied, and a payment that is not a token", async () => {
    const held = await tokenHold(1);
    expect(await refund(held.tokenId)).toEqual({ outcome: "not_refund_due", reason: "hold_active" });

    const booked = await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "hold", holdId: held.holdId },
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise: 1_00_000_00n,
      expectedTokenPaymentIds: [held.tokenId],
    });
    if (booked.outcome !== "booked") throw new Error(`expected booked, got ${booked.outcome}`);
    expect(await refund(held.tokenId)).toEqual({ outcome: "not_refund_due", reason: "applied" });
    await denied(refund(booked.payment.id), "BAD_REQUEST", "not_a_token");
  });

  it("refunds a token whose hold passed its deadline before expiry commits, and the expiry still frees the plot", async () => {
    const token = await tokenHold(1);
    await pastDue(token.holdId);

    expect(await refund(token.tokenId)).toMatchObject({ outcome: "refunded" });
    expect(await expireHold(app, JOB, { tenantId: w.t1, siteId: w.siteA, holdId: token.holdId })).toMatchObject({
      outcome: "expired",
      plot: { status: "available" },
    });
  });
});

describe("releasing a hold with a token (AC-7)", () => {
  it("answers token_paid to its buyer and its broker, changing nothing", async () => {
    await fixtures.brokerAllocation.create({
      data: { tenantId: w.t1, siteId: w.siteA, plotId: plot(1).id, brokerId: w.multi, exclusive: true },
    });
    const held = await as(w.staffA).holds.createForBuyer({
      siteId: w.siteA,
      plotId: plot(1).id,
      buyer: { mobile: "9876543210", name: "Asha Patel" },
      brokerId: w.multi,
      token: { clientRef: randomUUID() },
    });
    if (held.outcome !== "held") throw new Error("expected a held token");

    expect(await as(w.customer1.userId).holds.release({ siteId: w.siteA, holdId: held.hold.id })).toEqual({
      outcome: "token_paid",
    });
    expect(
      await as(w.multi).holds.release({ siteId: w.siteA, holdId: held.hold.id, reason: "buyer_changed_mind" }),
    ).toEqual({ outcome: "token_paid" });
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: held.hold.id } })).toMatchObject({ status: "active" });
  });

  it("refunds now in the same release when staff choose it, or leaves the token Refund due", async () => {
    const now = await tokenHold(1);
    const later = await tokenHold(2);

    const refunded = await as(w.staffA).holds.release({
      siteId: w.siteA,
      holdId: now.holdId,
      reason: "buyer_changed_mind",
      refundNow: { clientRef: randomUUID() },
    });
    const left = await as(w.staffA).holds.release({ siteId: w.siteA, holdId: later.holdId, reason: "no_cash" });

    expect(refunded).toMatchObject({
      outcome: "released",
      refund: {
        receiptNumber: refundNo(1),
        receipt: { purpose: "refund", refund: { tokenReceiptNumber: now.receiptNumber } },
      },
    });
    expect(left).toEqual({ outcome: "released" });
    expect((await listDue()).refunds.map((row) => row.tokenPaymentId)).toEqual([later.tokenId]);
    expect(live.published).toContainEqual({ type: "holds.changed", siteId: w.siteA, at: expect.any(String) });
  });

  it("refuses Refund now on a hold with no token, and from a buyer", async () => {
    const claimed = await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: plot(1).id });
    if (claimed.outcome !== "held") throw new Error("expected a hold");

    await denied(
      as(w.staffA).holds.release({
        siteId: w.siteA,
        holdId: claimed.hold.id,
        reason: "no_cash",
        refundNow: { clientRef: randomUUID() },
      }),
      "BAD_REQUEST",
      "refund_not_allowed",
    );
    await denied(
      as(w.customer1.userId).holds.release({
        siteId: w.siteA,
        holdId: claimed.hold.id,
        refundNow: { clientRef: randomUUID() },
      }),
      "BAD_REQUEST",
      "refund_not_allowed",
    );
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: claimed.hold.id } })).toMatchObject({
      status: "active",
    });
  });
});

describe("a buyer with a Refund due token (spec 0016, Soft delete rule)", () => {
  it("cannot be deleted until the token is paid back", async () => {
    const token = await expired(1);
    const customer = await fixtures.customer.findFirstOrThrow({
      where: { tenantId: w.t1, mobile: token.buyer.mobile },
    });

    await expect(softDelete(fixtures, "customer", customer.id, { tenantId: w.t1, by: w.admin1 })).rejects.toMatchObject(
      {
        blockers: ["they have a token to refund"],
      },
    );

    await refund(token.tokenId);
    await expect(
      softDelete(fixtures, "customer", customer.id, { tenantId: w.t1, by: w.admin1 }),
    ).resolves.toMatchObject({
      deletedBy: w.admin1,
    });
  });
});
