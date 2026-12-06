import { randomUUID } from "node:crypto";

import { createPrismaClient } from "@site-saathi/db";
import { createFixtureClient, createTestClient, FIXTURE_ACTOR } from "@site-saathi/db/test/database";
import { testBookingPriceColumns } from "@site-saathi/db/test/prices";
import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor as callerWith, denied, loggedText } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";
import { addDays } from "./dates";

// Spec 0011, milestone 3: plan changes, Custom for this booking, and a first plan for a booking from before #12,
// against real Postgres as the app login. The deferred triggers check every commit here too.
const app = createTestClient({ poolMax: 10 });
const fixtures = createFixtureClient({ poolMax: 4 });
/** The table owner, with the fixtures' audit context: only to write a booking as it was before plans existed. */
const owner = createPrismaClient(
  {
    DATABASE_URL: (() => {
      const url = new URL(inject("ownerDatabaseUrl"));
      url.searchParams.set("options", `-c audit.actor_type=system -c audit.actor_id=${FIXTURE_ACTOR}`);
      return url.toString();
    })(),
  },
  { poolMax: 1 },
);
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect(), owner.$disconnect()]);
});

let w: BookingWorld;
let live: ReturnType<typeof memoryLive>;
/** "25% down, 24 monthly": 25% in 7 days, then 24 on the 5th from the next month. */
let emi: { planId: string; expectedVersion: number };
/** "Full payment": 5% off the plot price, in 15 days. */
let full: { planId: string; expectedVersion: number };

beforeEach(async () => {
  w = await createBookingWorld(fixtures, { plotCount: 6 });
  live = memoryLive();
  const plan = (name: string, type: "down_payment_emi" | "full_payment", rules: object) =>
    fixtures.paymentPlan.create({ data: { tenantId: w.t1, siteId: w.siteA, name, type, rules } });
  const emiPlan = await plan("25% down, 24 monthly", "down_payment_emi", {
    downPaymentBp: 2500,
    downPaymentDueDays: 7,
    count: 24,
    dayOfMonth: 5,
    startGapMonths: 1,
  });
  const fullPlan = await plan("Full payment", "full_payment", { discountBp: 500, dueDays: 15 });
  emi = { planId: emiPlan.id, expectedVersion: emiPlan.version };
  full = { planId: fullPlan.id, expectedVersion: fullPlan.version };
});

const as = (userId: string) => callerWith(resolver, userId, live.live).caller;
const plot = (n: number) => w.plots[n - 1]!;
const rupees = (value: number) => BigInt(value) * 100n;
/** ₹18,00,000: the list price of every plot in the booking world, all of it plot price (no charges). */
const TOTAL = BOOKING_WORLD_PRICE_PAISE;
/** 5% of the plot price. */
const FULL_DISCOUNT = rupees(90_000);

async function booked(n: number, amountPaise: bigint, plan = emi) {
  const result = await as(w.staffA).bookings.create({
    siteId: w.siteA,
    clientRef: randomUUID(),
    source: {
      kind: "direct",
      plotId: plot(n).id,
      buyer: { mobile: `90000002${String(n).padStart(2, "0")}`, name: "Buyer" },
    },
    expectedListPricePaise: TOTAL,
    plan,
    amountPaise,
  });
  if (result.outcome !== "booked") throw new Error(`book ${n}: ${result.outcome}`);
  return result.booking;
}

async function collected(bookingId: string, amountPaise: bigint) {
  const result = await as(w.staffA).payments.collect({
    siteId: w.siteA,
    bookingId,
    clientRef: randomUUID(),
    amountPaise,
  });
  if (result.outcome !== "collected") throw new Error(`collect: ${result.outcome}`);
  return result;
}

const detail = (bookingId: string, userId = w.admin1) => as(userId).bookings.detail({ siteId: w.siteA, bookingId });

type Target = { kind: "site_plan"; planId: string; expectedVersion: number } | CustomTarget;
type CustomTarget = { kind: "custom"; rows: { label: string; dueDate: string; amountPaise: bigint }[] };

const changePlan = (
  bookingId: string,
  target: Target,
  { expectedPlanSeq = 1 as number | null, reason = "Buyer asked to change", userId = w.admin1 } = {},
) => as(userId).bookings.changePlan({ siteId: w.siteA, bookingId, expectedPlanSeq, target, reason });

const sitePlan = (plan: { planId: string; expectedVersion: number }): Target => ({ kind: "site_plan", ...plan });

/** What the booking's plan history and rows hold, to show a refusal changed nothing. */
const ledgerOf = async (bookingId: string) => ({
  plans: await fixtures.bookingPlan.findMany({ where: { bookingId }, orderBy: { seq: "asc" } }),
  rows: await fixtures.installment.findMany({ where: { bookingId }, orderBy: { seq: "asc" } }),
});

/**
 * A booking as #5 and #11 left it, before plans existed (AC-10): active, priced, with its booking amount paid and
 * applied to nothing, and no plan. `booking_has_plan` refuses such a booking today, so the table owner turns that
 * one trigger off for its own insert, inside the transaction, and back on before commit.
 */
async function bookingBeforePlans(n: number, paidPaise: bigint): Promise<{ bookingId: string; paymentId: string }> {
  const price = testBookingPriceColumns(w.priceListA, TOTAL);
  return owner.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`ALTER TABLE booking DISABLE TRIGGER booking_has_plan`);
    const [booking] = await tx.$queryRawUnsafe<{ id: string }[]>(
      `INSERT INTO booking (tenant_id, site_id, plot_id, customer_id, number, total_paise, booked_by, price_list_id,
         list_price_paise, discount_paise, price_snapshot)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::bigint, $7, $8::uuid, $9::bigint, $10::bigint, $11::jsonb)
       RETURNING id`,
      w.t1,
      w.siteA,
      plot(n).id,
      w.customer1.customerId,
      `AP-B-OLD${n}`,
      String(TOTAL),
      w.staffA,
      price.price_list_id,
      price.list_price_paise,
      price.discount_paise,
      price.price_snapshot,
    );
    if (!booking) throw new Error("the old booking was not inserted");
    const [payment] = await tx.$queryRawUnsafe<{ id: string }[]>(
      `INSERT INTO payment (tenant_id, site_id, customer_id, booking_id, direction, purpose, amount_paise, received_by,
         receipt_number, client_ref)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'incoming', 'booking_amount', $5::bigint, $6, $7, gen_random_uuid())
       RETURNING id`,
      w.t1,
      w.siteA,
      w.customer1.customerId,
      booking.id,
      String(paidPaise),
      w.staffA,
      `AP-R-OLD${n}`,
    );
    if (!payment) throw new Error("the old payment was not inserted");
    await tx.$executeRawUnsafe(`ALTER TABLE booking ENABLE TRIGGER booking_has_plan`);
    return { bookingId: booking.id, paymentId: payment.id };
  });
}

describe("moving a booking to another site plan (AC-8, AC-11)", () => {
  it("keeps paid rows, closes the part paid row, supersedes the rest, and splits what is left from today", async () => {
    // ₹5,16,250 paid: the ₹4,50,000 down payment, installment 1 (₹56,250), and ₹10,000 of installment 2.
    const booking = await booked(1, rupees(51_000));
    await collected(booking.id, rupees(4_65_250));

    expect(await changePlan(booking.id, sitePlan(full), { reason: "Buyer paying in full" })).toEqual({
      outcome: "changed",
      planSeq: 2,
      completed: false,
    });

    const page = await detail(booking.id);
    expect(page.plan).toMatchObject({
      seq: 2,
      source: "site_plan",
      name: "Full payment",
      type: "full_payment",
      discountPaise: FULL_DISCOUNT,
      payablePaise: TOTAL - FULL_DISCOUNT,
      startsOn: page.today,
    });
    expect(page.rows).toHaveLength(26);
    expect(page.rows[0]).toMatchObject({ kind: "down_payment", status: "paid", originalAmountPaise: null });
    expect(page.rows[1]).toMatchObject({ kind: "monthly", number: 1, status: "paid", originalAmountPaise: null });
    expect(page.rows[2]).toMatchObject({
      kind: "monthly",
      number: 2,
      count: 24,
      amountPaise: rupees(10_000),
      paidPaise: rupees(10_000),
      leftPaise: 0n,
      status: "paid",
      originalAmountPaise: rupees(56_250),
    });
    expect(page.rows.slice(3, 25).every((row) => row.status === "superseded" && row.leftPaise === 0n)).toBe(true);
    expect(page.rows[25]).toMatchObject({
      seq: 26,
      kind: "full_payment",
      dueDate: addDays(page.today, 15),
      amountPaise: rupees(11_93_750),
      paidPaise: 0n,
      status: "due",
    });
    expect(page.totals).toEqual({
      payablePaise: rupees(17_10_000),
      paidPaise: rupees(5_16_250),
      balancePaise: rupees(11_93_750),
      overduePaise: 0n,
    });
    expect(page.planHistory).toMatchObject([
      { seq: 1, status: "replaced", name: "25% down, 24 monthly" },
      { seq: 2, status: "current", name: "Full payment", reason: "Buyer paying in full" },
    ]);

    // The closed and superseded rows name the plan that ended them; the frozen copy is the template's.
    const plans = await fixtures.bookingPlan.findMany({ where: { bookingId: booking.id }, orderBy: { seq: "asc" } });
    expect(plans[0]?.replacedAt).toEqual(plans[1]?.assignedAt);
    expect(plans[1]).toMatchObject({
      source: "site_plan",
      paymentPlanId: full.planId,
      planDiscountPaise: FULL_DISCOUNT,
    });
    expect(await fixtures.installment.count({ where: { endedByPlanId: plans[1]!.id } })).toBe(23);

    // Paying what is left completes the booking.
    expect((await collected(booking.id, rupees(11_93_750))).bookingStatus).toBe("completed");
  });

  it("completes the booking when what is paid equals the new payable, making no rows", async () => {
    const booking = await booked(2, rupees(51_000));
    await collected(booking.id, TOTAL - FULL_DISCOUNT - rupees(51_000));
    expect(await changePlan(booking.id, sitePlan(full))).toEqual({ outcome: "changed", planSeq: 2, completed: true });
    const page = await detail(booking.id);
    expect(page.booking.status).toBe("completed");
    expect(page.totals.balancePaise).toBe(0n);
    expect(page.rows.filter((row) => row.status !== "superseded").every((row) => row.status === "paid")).toBe(true);
  });

  it("refuses a move that would leave the buyer overpaid, changing nothing", async () => {
    const booking = await booked(2, rupees(51_000));
    await collected(booking.id, rupees(16_69_000));
    const before = await ledgerOf(booking.id);
    expect(await changePlan(booking.id, sitePlan(full))).toEqual({
      outcome: "paid_exceeds_new_total",
      paidPaise: rupees(17_20_000),
      payablePaise: rupees(17_10_000),
    });
    expect(await ledgerOf(booking.id)).toEqual(before);
  });

  it("refuses a stale plan number, an old plan version, another site's or an archived plan, and a completed booking", async () => {
    const booking = await booked(3, rupees(51_000));
    const before = await ledgerOf(booking.id);

    expect(await changePlan(booking.id, sitePlan(full), { expectedPlanSeq: 2 })).toEqual({
      outcome: "schedule_changed",
      planSeq: 1,
    });
    expect(await changePlan(booking.id, sitePlan(full), { expectedPlanSeq: null })).toEqual({
      outcome: "schedule_changed",
      planSeq: 1,
    });
    await fixtures.paymentPlan.update({ where: { id: full.planId }, data: { version: 2 } });
    expect(await changePlan(booking.id, sitePlan(full))).toMatchObject({
      outcome: "plan_changed",
      plan: { id: full.planId, version: 2, type: "full_payment" },
    });
    expect(await changePlan(booking.id, sitePlan(w.planB))).toEqual({ outcome: "plan_not_available" });
    await fixtures.$executeRaw`UPDATE payment_plan SET deleted_at = now() WHERE id = ${emi.planId}::uuid`;
    expect(await changePlan(booking.id, sitePlan(emi))).toEqual({ outcome: "plan_not_available" });
    expect(await ledgerOf(booking.id)).toEqual(before);

    const paidOff = await booked(4, TOTAL, w.planA);
    expect(await changePlan(paidOff.id, sitePlan(w.planA))).toEqual({
      outcome: "booking_not_active",
      status: "completed",
    });
  });
});

describe("Custom for this booking (AC-9)", () => {
  /** On full payment with ₹1,10,000 paid: the plan discount stays, and ₹16,00,000 is left. */
  async function partPaidFull() {
    const booking = await booked(1, rupees(1_10_000), full);
    return { booking, today: (await detail(booking.id)).today };
  }

  it("replaces the unpaid part with typed rows that add up to what is left, keeping the plan discount", async () => {
    const { booking, today } = await partPaidFull();
    const rows = [
      { label: "First half", dueDate: addDays(today, 30), amountPaise: rupees(6_00_000) },
      { label: "Rest", dueDate: addDays(today, 60), amountPaise: rupees(10_00_000) },
    ];
    expect(await changePlan(booking.id, { kind: "custom", rows }, { reason: "Agreed two payments" })).toEqual({
      outcome: "changed",
      planSeq: 2,
      completed: false,
    });

    const page = await detail(booking.id);
    expect(page.plan).toMatchObject({
      seq: 2,
      source: "custom_booking",
      name: null,
      type: null,
      discountPaise: FULL_DISCOUNT,
      payablePaise: rupees(17_10_000),
    });
    expect(page.rows).toMatchObject([
      { kind: "full_payment", amountPaise: rupees(1_10_000), originalAmountPaise: rupees(17_10_000), status: "paid" },
      { seq: 2, kind: "custom", label: "First half", dueDate: rows[0]!.dueDate, amountPaise: rupees(6_00_000) },
      { seq: 3, kind: "custom", label: "Rest", dueDate: rows[1]!.dueDate, amountPaise: rupees(10_00_000) },
    ]);
    expect(page.planHistory[1]).toMatchObject({ source: "custom_booking", name: null, reason: "Agreed two payments" });
    const plan = await fixtures.bookingPlan.findFirstOrThrow({ where: { bookingId: booking.id, seq: 2 } });
    expect(plan).toMatchObject({ paymentPlanId: null, planDiscountPaise: FULL_DISCOUNT });
    expect(plan.planSnapshot).toEqual({
      rows: rows.map((row) => ({ ...row, amountPaise: String(row.amountPaise) })),
    });
  });

  it("answers the difference when the rows do not add up, and today when a date is out of range", async () => {
    const { booking, today } = await partPaidFull();
    const before = await ledgerOf(booking.id);
    const one = (dueDate: string, amountPaise: bigint): CustomTarget => ({
      kind: "custom",
      rows: [{ label: "Balance", dueDate, amountPaise }],
    });
    expect(await changePlan(booking.id, one(today, rupees(15_99_999)))).toEqual({
      outcome: "rows_do_not_add_up",
      differencePaise: -rupees(1),
    });
    expect(await changePlan(booking.id, one(addDays(today, -1), rupees(16_00_000)))).toEqual({
      outcome: "bad_dates",
      today,
    });
    expect(await ledgerOf(booking.id)).toEqual(before);
  });

  it("refuses paise on any row but the last as a bad request", async () => {
    const { booking, today } = await partPaidFull();
    await denied(
      changePlan(booking.id, {
        kind: "custom",
        rows: [
          { label: "One", dueDate: today, amountPaise: rupees(1_000) + 50n },
          { label: "Two", dueDate: today, amountPaise: rupees(15_99_000) - 50n },
        ],
      }),
      "BAD_REQUEST",
    );
  });
});

describe("a first plan for a booking from before #12 (AC-10)", () => {
  it("shows no plan, refuses collection, then splits the whole payable and applies the earlier payment", async () => {
    const { bookingId, paymentId } = await bookingBeforePlans(1, rupees(51_000));

    const before = await detail(bookingId);
    expect(before.plan).toBeNull();
    expect(before.rows).toEqual([]);
    expect(before.totals).toEqual({
      payablePaise: TOTAL,
      paidPaise: rupees(51_000),
      balancePaise: TOTAL - rupees(51_000),
      overduePaise: 0n,
    });
    expect(
      await as(w.staffA).payments.collect({ siteId: w.siteA, bookingId, clientRef: randomUUID(), amountPaise: 100n }),
    ).toEqual({ outcome: "no_plan" });
    expect(await changePlan(bookingId, sitePlan(emi))).toEqual({ outcome: "schedule_changed", planSeq: null });

    expect(await changePlan(bookingId, sitePlan(emi), { expectedPlanSeq: null, reason: "Plan agreed" })).toEqual({
      outcome: "changed",
      planSeq: 1,
      completed: false,
    });
    const page = await detail(bookingId);
    expect(page.plan).toMatchObject({ seq: 1, payablePaise: TOTAL, startsOn: page.today });
    expect(page.rows).toHaveLength(25);
    expect(page.rows[0]).toMatchObject({
      kind: "down_payment",
      dueDate: addDays(page.today, 7),
      amountPaise: rupees(4_50_000),
      paidPaise: rupees(51_000),
      status: "partially_paid",
    });
    expect(page.totals).toMatchObject({ paidPaise: rupees(51_000), balancePaise: TOTAL - rupees(51_000) });
    expect(page.planHistory).toMatchObject([{ seq: 1, status: "current", reason: "Plan agreed" }]);

    // The old payment got its own allocation; its receipt stays as printed.
    expect(await fixtures.paymentAllocation.findMany({ where: { paymentId } })).toMatchObject([
      { installmentId: page.rows[0]!.id, amountPaise: rupees(51_000) },
    ]);
    expect((await fixtures.payment.findUniqueOrThrow({ where: { id: paymentId } })).receiptSummary).toBeNull();
  });

  it("counts the earlier payment against the new payable", async () => {
    const { bookingId } = await bookingBeforePlans(2, TOTAL - rupees(50_000));
    expect(await changePlan(bookingId, sitePlan(full), { expectedPlanSeq: null })).toEqual({
      outcome: "paid_exceeds_new_total",
      paidPaise: TOTAL - rupees(50_000),
      payablePaise: TOTAL - FULL_DISCOUNT,
    });
  });

  it("completes the booking when the earlier payment covers the new payable", async () => {
    const { bookingId } = await bookingBeforePlans(3, TOTAL - FULL_DISCOUNT);
    expect(await changePlan(bookingId, sitePlan(full), { expectedPlanSeq: null })).toEqual({
      outcome: "changed",
      planSeq: 1,
      completed: true,
    });
    expect((await detail(bookingId)).booking.status).toBe("completed");
  });
});

describe("who may change a plan, and racing a collection (AC-7, AC-17)", () => {
  it("lets only builder admins change a plan, and answers another site's booking per findInScopeOrThrow", async () => {
    const booking = await booked(1, rupees(51_000));
    const before = await ledgerOf(booking.id);
    await denied(changePlan(booking.id, sitePlan(full), { userId: w.staffA }), "FORBIDDEN", "no_permission");
    await denied(changePlan(booking.id, sitePlan(full), { userId: w.accountant }), "FORBIDDEN", "no_permission");
    expect(
      await fixtures.auditEvent.count({
        where: { actorId: { in: [w.staffA, w.accountant] }, action: "booking.change_plan", outcome: "denied" },
      }),
    ).toBe(2);
    expect(await ledgerOf(booking.id)).toEqual(before);
    await denied(
      as(w.admin1).bookings.changePlan({
        siteId: w.siteB,
        bookingId: booking.id,
        expectedPlanSeq: 1,
        target: sitePlan(w.planB),
        reason: "Wrong site",
      }),
      "FORBIDDEN",
      "no_role_on_site",
    );
  });

  it("runs a plan change and a collection on one booking one after the other", async () => {
    const booking = await booked(2, rupees(51_000));
    const [changed, collection] = await Promise.all([
      changePlan(booking.id, sitePlan(full)),
      as(w.staffA).payments.collect({
        siteId: w.siteA,
        bookingId: booking.id,
        clientRef: randomUUID(),
        amountPaise: rupees(1_00_000),
      }),
    ]);
    expect(changed.outcome).toBe("changed");
    expect(collection.outcome).toBe("collected");
    const page = await detail(booking.id);
    expect(page.totals).toEqual({
      payablePaise: rupees(17_10_000),
      paidPaise: rupees(1_51_000),
      balancePaise: rupees(17_10_000 - 1_51_000),
      overduePaise: 0n,
    });
  });
});

describe("what the logs carry (AC-20)", () => {
  it("logs the rows kept, closed, superseded, and made, and the refusal code, never the reason", async () => {
    const booking = await booked(1, rupees(51_000));
    const { caller, calls } = callerWith(resolver, w.admin1, live.live);
    const change = (reason: string) =>
      caller.bookings.changePlan({
        siteId: w.siteA,
        bookingId: booking.id,
        expectedPlanSeq: 1,
        target: sitePlan(full),
        reason,
      });

    expect((await change("Mr Vikram Singh's home loan came through")).outcome).toBe("changed");
    // The plan number moved, so the same change again is refused.
    expect((await change("Vikram asked again")).outcome).toBe("schedule_changed");

    const text = loggedText(calls);
    for (const secret of ["Vikram", "Singh", "loan"]) expect(text).not.toContain(secret);
    expect(calls).toContainEqual({
      method: "set",
      args: [
        {
          payments: {
            action: "bookings.changePlan",
            outcome: "changed",
            bookingId: booking.id,
            fromPlanSeq: 1,
            toSource: "site_plan",
            toPlanId: full.planId,
            rowsKept: 0,
            rowsClosed: 1,
            rowsSuperseded: 24,
            rowsCreated: 1,
            firstAssignment: false,
            completed: false,
          },
        },
      ],
    });
    expect(calls).toContainEqual({
      method: "set",
      args: [{ payments: { action: "bookings.changePlan", outcome: "schedule_changed", bookingId: booking.id } }],
    });
  });
});
