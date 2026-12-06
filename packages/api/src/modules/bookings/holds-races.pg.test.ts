import { randomUUID } from "node:crypto";

import type { Transaction } from "@site-saathi/db";
import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryJobs } from "../../test/memory-jobs";
import { memoryLive } from "../../test/memory-live";
import { expireHold } from "./expire";

// Spec 0016, AC-3, AC-16: races around a hold's deadline and its token, against real Postgres, as the app login. The
// lock wait is fixed with a gate (a fixture transaction holding the buyer's row); the rest run both calls at once, in
// several rounds, and check every round left one consistent result.
const app = createTestClient({ poolMax: 16 });
const fixtures = createFixtureClient({ poolMax: 6 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

const TOKEN = 11_000_00n;
const AMOUNT = 1_00_000_00n;
const ROUNDS = 5;
const JOB = { actorType: "system" as const, actorId: "job:holds:holds.expire", action: "job:holds:holds.expire" };

let w: BookingWorld;

beforeEach(async () => {
  w = await createBookingWorld(fixtures, { plotCount: 24 });
  await fixtures.site.update({ where: { id: w.siteA }, data: { tokenPaise: TOKEN, brokerHoldCap: 2 } });
});

const as = (userId: string) => callerFor(resolver, userId, memoryLive().live, memoryJobs().jobs).caller;
const plot = (n: number) => w.plots[n - 1]!;
const target = (holdId: string) => ({ tenantId: w.t1, siteId: w.siteA, holdId });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function pastDue(holdId: string, client: { $executeRaw: Transaction["$executeRaw"] } = fixtures) {
  await client.$executeRaw`
    UPDATE hold SET expires_at = date_trunc('milliseconds', clock_timestamp()) - interval '1 millisecond'
    WHERE id = ${holdId}::uuid`;
}

/** Plot `n` held for the buyer with this mobile, with the site's token, by staff. */
async function tokenHold(n: number, buyer: { mobile: string; name: string }) {
  const held = await as(w.staffA).holds.createForBuyer({
    siteId: w.siteA,
    plotId: plot(n).id,
    buyer,
    token: { clientRef: randomUUID() },
  });
  if (held.outcome !== "held" || !held.token) throw new Error(`expected a token hold, got ${held.outcome}`);
  return { holdId: held.hold.id, tokenId: held.token.paymentId };
}

const bookHold = (holdId: string, expectedTokenPaymentIds: string[] = []) =>
  as(w.staffA).bookings.create({
    siteId: w.siteA,
    clientRef: randomUUID(),
    source: { kind: "hold", holdId },
    expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
    plan: w.planA,
    amountPaise: AMOUNT,
    expectedTokenPaymentIds,
  });

/** A plot is held exactly when it has one active hold, and booked exactly when it has a live booking. */
async function expectConsistent() {
  const mismatches = await fixtures.$queryRaw<{ number: string }[]>`
    SELECT p.number FROM plot p
    WHERE p.site_id = ${w.siteA}::uuid AND (
      (p.status = 'held') <> EXISTS (SELECT 1 FROM hold h WHERE h.plot_id = p.id AND h.status = 'active')
      OR (p.status = 'booked') <> EXISTS (SELECT 1 FROM booking b WHERE b.plot_id = p.id AND b.status IN ('active', 'completed'))
    )`;
  expect(mismatches).toEqual([]);
  // Spec 0016: a hold's token amount mirrors its token payment, or is 0 with none.
  const mirrors = await fixtures.$queryRaw<{ id: string }[]>`
    SELECT h.id FROM hold h LEFT JOIN payment p ON p.hold_id = h.id
    WHERE h.site_id = ${w.siteA}::uuid AND h.token_paise <> coalesce(p.amount_paise, 0)`;
  expect(mirrors).toEqual([]);
}

describe("a booking that waited on a lock across the deadline (AC-3)", () => {
  it("does not convert the hold, because the deadline is read when the booking gets there", async () => {
    const claimed = await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: plot(1).id });
    if (claimed.outcome !== "held") throw new Error("expected a hold");
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let pid = 0;
    const holding = fixtures.$transaction(
      async (tx) => {
        const [row] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        pid = row!.pid;
        await tx.$queryRaw`SELECT id FROM customer WHERE id = ${w.customer1.customerId}::uuid FOR UPDATE`;
        await released;
        // The deadline passes while the booking waits on the buyer's row.
        await pastDue(claimed.hold.id, tx);
      },
      { timeout: 20_000 },
    );
    while (pid === 0) await sleep(10);

    const booking = bookHold(claimed.hold.id);
    for (let tries = 0; tries < 200; tries += 1) {
      const [row] = await fixtures.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;
      if (row && row.waiting > 0) break;
      await sleep(25);
    }
    release();
    await holding;

    expect(await booking).toEqual({ outcome: "hold_not_active", plotNumber: "1" });
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: claimed.hold.id } })).toMatchObject({
      status: "active",
    });
    await expectConsistent();
  });
});

const holdRow = (id: string) => fixtures.hold.findUniqueOrThrow({ where: { id } });

/**
 * Claims plot `n` for customer 1 with a deadline `leadMs` out, then waits `round` × `stepMs`, so across the rounds the
 * two calls land before, at, and after the deadline. A booking does more work before it reaches the hold, so it races
 * with a longer lead.
 */
async function claimDueSoon(n: number, round: number, { leadMs = 30, stepMs = 15 } = {}) {
  const claimed = await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: plot(n).id });
  if (claimed.outcome !== "held") throw new Error(`plot ${n}: ${claimed.outcome}`);
  await fixtures.$executeRaw`
    UPDATE hold SET expires_at = date_trunc('milliseconds', clock_timestamp()) + make_interval(secs => ${leadMs / 1000})
    WHERE id = ${claimed.hold.id}::uuid`;
  await sleep(round * stepMs);
  return claimed.hold.id;
}

/**
 * The side that lost to the deadline: the expiry ended the hold, or it ran a moment early (`not_due`) and left the
 * hold active past its deadline for the sweep, which this then runs.
 */
async function expectLostToDeadline(holdId: string, expired: Awaited<ReturnType<typeof expireHold>>) {
  if (expired.outcome === "expired") {
    expect((await holdRow(holdId)).status).toBe("expired");
    return;
  }
  expect(expired.outcome).toBe("not_due");
  const [row] = await fixtures.$queryRaw<{ due: boolean }[]>`
    SELECT status = 'active' AND expires_at <= clock_timestamp() AS due FROM hold WHERE id = ${holdId}::uuid`;
  expect(row).toEqual({ due: true });
  expect((await expireHold(app, JOB, target(holdId))).outcome).toBe("expired");
}

/** The calls that race an expiry, each by the role allowed to make it. */
const ACTS = {
  "Take token": (holdId: string) =>
    as(w.staffA).holds.recordToken({ siteId: w.siteA, holdId, clientRef: randomUUID() }),
  Extend: (holdId: string) =>
    as(w.admin1).holds.extend({ siteId: w.siteA, holdId, expiresAt: new Date(Date.now() + 60 * 60_000), note: "Race" }),
  "a release": (holdId: string) => as(w.staffA).holds.release({ siteId: w.siteA, holdId, reason: "no_cash" }),
};

describe("races at a hold's deadline and over its token (AC-16)", () => {
  it("lets a booking or an expiry at the deadline win, never both", async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const holdId = await claimDueSoon(round + 1, round, { leadMs: 150, stepMs: 50 });

      const [booked, expired] = await Promise.all([bookHold(holdId), expireHold(app, JOB, target(holdId))]);

      if (booked.outcome === "booked") {
        expect((await holdRow(holdId)).status).toBe("converted");
        expect(["already_ended", "not_due"]).toContain(expired.outcome);
      } else {
        expect(booked).toEqual({ outcome: "hold_not_active", plotNumber: String(round + 1) });
        await expectLostToDeadline(holdId, expired);
      }
      await expectConsistent();
    }
  });

  it.each([
    ["Take token", "token_recorded"],
    ["Extend", "extended"],
    ["a release", "released"],
  ] as const)("lets %s or an expiry win, never both", async (action, won) => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const holdId = await claimDueSoon(round + 1, round);

      const [acted, expired] = await Promise.all([ACTS[action](holdId), expireHold(app, JOB, target(holdId))]);

      if (acted.outcome === won) {
        expect(["already_ended", "not_due"]).toContain(expired.outcome);
        const hold = await holdRow(holdId);
        expect(hold).toMatchObject({
          status: won === "released" ? "released" : "active",
          tokenPaise: won === "token_recorded" ? TOKEN : 0n,
        });
        // Leave no active hold behind for the next round's buyer cap.
        if (hold.status === "active") await ACTS["a release"](holdId);
      } else {
        expect(acted).toEqual({ outcome: "hold_not_active", plotNumber: String(round + 1) });
        await expectLostToDeadline(holdId, expired);
      }
      await expectConsistent();
    }
  });

  it("lets a refund or a booking that applies the same Refund due token win, never both", async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const buyer = { mobile: `90000165${String(round).padStart(2, "0")}`, name: `Race Buyer ${round}` };
      const token = await tokenHold(round * 2 + 1, buyer);
      await pastDue(token.holdId);
      await expireHold(app, JOB, target(token.holdId));

      const [refunded, booked] = await Promise.all([
        as(w.staffA).refunds.record({ siteId: w.siteA, tokenPaymentId: token.tokenId, clientRef: randomUUID() }),
        as(w.staffA).bookings.create({
          siteId: w.siteA,
          clientRef: randomUUID(),
          source: { kind: "direct", plotId: plot(round * 2 + 2).id, buyer },
          expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
          plan: w.planA,
          amountPaise: AMOUNT,
          expectedTokenPaymentIds: [token.tokenId],
        }),
      ]);

      const outcomes = [refunded.outcome, booked.outcome].toSorted();
      expect([
        ["refunded", "tokens_changed"],
        ["booked", "not_refund_due"],
      ]).toContainEqual(outcomes);
      if (refunded.outcome === "not_refund_due") expect(refunded.reason).toBe("applied");
      await expectConsistent();
    }
  });

  it("writes one refund for two at once, and one token for two Take tokens at once", async () => {
    const buyer = { mobile: "9000016600", name: "Double Buyer" };
    const token = await tokenHold(1, buyer);
    await pastDue(token.holdId);
    await expireHold(app, JOB, target(token.holdId));

    const refunds = await Promise.all(
      [0, 1].map(() =>
        as(w.staffA).refunds.record({ siteId: w.siteA, tokenPaymentId: token.tokenId, clientRef: randomUUID() }),
      ),
    );
    expect(refunds.map((result) => result.outcome).toSorted()).toEqual(["not_refund_due", "refunded"]);
    expect(await fixtures.payment.count({ where: { refundsPaymentId: token.tokenId } })).toBe(1);

    const claimed = await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: plot(2).id });
    if (claimed.outcome !== "held") throw new Error("expected a hold");
    const takes = await Promise.all(
      [0, 1].map(() =>
        as(w.staffA).holds.recordToken({ siteId: w.siteA, holdId: claimed.hold.id, clientRef: randomUUID() }),
      ),
    );
    expect(takes.map((result) => result.outcome).toSorted()).toEqual(["token_exists", "token_recorded"]);
    expect(await fixtures.payment.count({ where: { holdId: claimed.hold.id } })).toBe(1);
    await expectConsistent();
  });

  it("gives one hold to two broker holds at one below the cap", async () => {
    for (const n of [1, 2, 3]) {
      await fixtures.brokerAllocation.create({
        data: { tenantId: w.t1, siteId: w.siteA, plotId: plot(n).id, brokerId: w.multi, exclusive: true },
      });
    }
    const first = await as(w.multi).holds.createForBuyer({
      siteId: w.siteA,
      plotId: plot(1).id,
      buyer: { mobile: "9000016601", name: "Cap One" },
    });
    expect(first).toMatchObject({ outcome: "held" });

    const both = await Promise.all(
      [2, 3].map((n) =>
        as(w.multi).holds.createForBuyer({
          siteId: w.siteA,
          plotId: plot(n).id,
          buyer: { mobile: `900001660${n}`, name: `Cap ${n}` },
        }),
      ),
    );

    expect(both.map((result) => result.outcome).toSorted()).toEqual(["broker_hold_cap", "held"]);
    expect(await fixtures.hold.count({ where: { siteId: w.siteA, brokerId: w.multi, status: "active" } })).toBe(2);
  });

  it("answers tokens_changed when a token was swapped for another of the same amount after the quote", async () => {
    const buyer = { mobile: "9000016610", name: "Swap Token Buyer" };
    const first = await tokenHold(1, buyer);
    await pastDue(first.holdId);
    await expireHold(app, JOB, target(first.holdId));
    const quote = await as(w.staffA).prices.quote({
      siteId: w.siteA,
      source: { kind: "plot", plotId: plot(2).id, buyerMobile: buyer.mobile },
    });
    if (quote.outcome !== "priced") throw new Error("expected a price");
    expect(quote.tokens.items.map((item) => item.paymentId)).toEqual([first.tokenId]);

    await as(w.staffA).refunds.record({ siteId: w.siteA, tokenPaymentId: first.tokenId, clientRef: randomUUID() });
    const second = await tokenHold(3, buyer);

    const result = await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "direct", plotId: plot(2).id, buyer },
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise: AMOUNT,
      releaseOtherHold: true,
      expectedTokenPaymentIds: quote.tokens.items.map((item) => item.paymentId),
    });

    expect(result).toEqual({
      outcome: "tokens_changed",
      tokens: [{ paymentId: second.tokenId, receiptNumber: expect.any(String), amountPaise: TOKEN }],
    });
    await expectConsistent();
  });
});
