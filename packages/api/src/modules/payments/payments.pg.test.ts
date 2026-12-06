import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor as callerWith, denied, loggedText } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";

// Spec 0011, the thin thread: booking on a plan, the schedule, collections, and the receipt block, against
// real Postgres as the app login. The deferred triggers check every commit here too.
const app = createTestClient({ poolMax: 20 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

let w: BookingWorld;
let live: ReturnType<typeof memoryLive>;
/** "25% down, 24 monthly": 25% in 7 days, then 24 on the 5th from the next month. */
let emi: { planId: string; expectedVersion: number };

beforeEach(async () => {
  w = await createBookingWorld(fixtures, { plotCount: 6 });
  live = memoryLive();
  const plan = await fixtures.paymentPlan.create({
    data: {
      tenantId: w.t1,
      siteId: w.siteA,
      name: "25% down, 24 monthly",
      type: "down_payment_emi",
      rules: { downPaymentBp: 2500, downPaymentDueDays: 7, count: 24, dayOfMonth: 5, startGapMonths: 1 },
    },
  });
  emi = { planId: plan.id, expectedVersion: plan.version };
});

const as = (userId: string) => callerWith(resolver, userId, live.live).caller;
const plot = (n: number) => w.plots[n - 1]!;
const rupees = (value: number) => BigInt(value) * 100n;
/** ₹18,00,000: the list price of every plot in the booking world. */
const TOTAL = BOOKING_WORLD_PRICE_PAISE;

function book(n: number, amountPaise: bigint, plan = emi, clientRef = randomUUID()) {
  return as(w.staffA).bookings.create({
    siteId: w.siteA,
    clientRef,
    source: {
      kind: "direct",
      plotId: plot(n).id,
      buyer: { mobile: `90000001${String(n).padStart(2, "0")}`, name: "Buyer" },
    },
    expectedListPricePaise: TOTAL,
    plan,
    amountPaise,
  });
}

async function booked(n: number, amountPaise: bigint, plan = emi) {
  const result = await book(n, amountPaise, plan);
  if (result.outcome !== "booked") throw new Error(`book ${n}: ${result.outcome}`);
  return result;
}

const collect = (bookingId: string, amountPaise: bigint, clientRef = randomUUID(), userId = w.staffA) =>
  as(userId).payments.collect({ siteId: w.siteA, bookingId, clientRef, amountPaise });

const detail = (bookingId: string, userId = w.admin1) => as(userId).bookings.detail({ siteId: w.siteA, bookingId });

describe("booking on a plan (AC-3, AC-4, AC-6, AC-13)", () => {
  it("writes the plan, its schedule, and the booking amount applied to the oldest row", async () => {
    const result = await booked(1, rupees(51_000));
    expect(result.bookingStatus).toBe("active");

    const page = await detail(result.booking.id);
    expect(page.plan).toMatchObject({
      seq: 1,
      source: "site_plan",
      name: "25% down, 24 monthly",
      type: "down_payment_emi",
      discountPaise: 0n,
      payablePaise: TOTAL,
      startsOn: page.today,
    });
    expect(page.rows).toHaveLength(25);
    expect(page.rows[0]).toMatchObject({
      kind: "down_payment",
      amountPaise: rupees(4_50_000),
      paidPaise: rupees(51_000),
      status: "partially_paid",
      overdue: false,
    });
    expect(page.rows.slice(1).every((row) => row.kind === "monthly" && row.amountPaise === rupees(56_250))).toBe(true);
    expect(page.rows[1]).toMatchObject({ number: 1, count: 24 });
    expect(page.totals).toEqual({
      payablePaise: TOTAL,
      paidPaise: rupees(51_000),
      balancePaise: TOTAL - rupees(51_000),
      overduePaise: 0n,
    });
    expect(page.planHistory).toMatchObject([{ seq: 1, source: "site_plan", status: "current", reason: null }]);

    // The receipt carries the frozen schedule block.
    expect(result.receipt).toMatchObject({ purpose: "booking_amount", copy: "original" });
    expect(result.receipt.schedule).toMatchObject({
      settled: [{ kind: "down_payment", appliedPaise: rupees(51_000), nowPaid: false }],
      paidToDatePaise: rupees(51_000),
      payablePaise: TOTAL,
      balancePaise: TOTAL - rupees(51_000),
      nextDue: { kind: "down_payment", leftPaise: rupees(3_99_000) },
    });
  });

  it("takes a full payment discount off the plot price and keeps the booking's total", async () => {
    const plan = await fixtures.paymentPlan.create({
      data: {
        tenantId: w.t1,
        siteId: w.siteA,
        name: "Full payment",
        type: "full_payment",
        rules: { discountBp: 500, dueDays: 15 },
      },
    });
    const result = await booked(2, rupees(1_00_000), { planId: plan.id, expectedVersion: 1 });
    const page = await detail(result.booking.id);
    expect(page.salePrice.totalPaise).toBe(TOTAL);
    expect(page.plan).toMatchObject({ discountPaise: rupees(90_000), payablePaise: rupees(17_10_000) });
    expect(page.rows).toMatchObject([{ kind: "full_payment", amountPaise: rupees(17_10_000) }]);
  });

  it("completes a booking whose booking amount pays the whole payable", async () => {
    const result = await booked(3, TOTAL, w.planA);
    expect(result.bookingStatus).toBe("completed");
    expect(result.receipt.schedule).toMatchObject({ balancePaise: 0n, nextDue: null });
    expect(await collect(result.booking.id, 100n)).toEqual({ outcome: "booking_not_active", status: "completed" });
  });

  it("refuses another site's plan, an old version, and an amount above the payable, taking no number", async () => {
    expect(await book(1, rupees(51_000), w.planB)).toEqual({ outcome: "plan_not_available" });
    const changed = await book(1, rupees(51_000), { ...emi, expectedVersion: 2 });
    expect(changed).toMatchObject({
      outcome: "plan_changed",
      plan: { id: emi.planId, version: 1, type: "down_payment_emi" },
    });
    const discounted = await fixtures.paymentPlan.create({
      data: {
        tenantId: w.t1,
        siteId: w.siteA,
        name: "Full 5%",
        type: "full_payment",
        rules: { discountBp: 500, dueDays: 15 },
      },
    });
    expect(await book(1, rupees(17_50_000), { planId: discounted.id, expectedVersion: 1 })).toEqual({
      outcome: "amount_above_payable",
      payablePaise: rupees(17_10_000),
    });
    expect(await fixtures.booking.count({ where: { siteId: w.siteA } })).toBe(0);

    // Nothing was numbered: the first booking that lands is still number 1.
    const first = await booked(1, rupees(51_000));
    expect(first.booking.number).toBe("AP-B-0001");
  });

  it("lists the site's live plans for the counter, the default first, with today", async () => {
    const counter = await as(w.staffA).paymentPlans.forCounter({ siteId: w.siteA });
    expect(counter.plans.map((plan) => plan.name)).toEqual(["Pay in full", "25% down, 24 monthly"]);
    expect(counter.plans[0]).toMatchObject({
      isDefault: true,
      type: "full_payment",
      rules: { discountBp: 0, dueDays: 15 },
    });
    expect(counter.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await denied(as(w.customer1.userId).paymentPlans.forCounter({ siteId: w.siteA }), "FORBIDDEN", "no_permission");
  });
});

describe("collecting toward a booking (AC-5, AC-6, AC-13)", () => {
  it("applies the cash oldest first and prints what it settled, the balance, and the next due", async () => {
    const { booking } = await booked(1, rupees(51_000));
    const result = await collect(booking.id, rupees(4_55_250));
    if (result.outcome !== "collected") throw new Error(result.outcome);
    expect(result).toMatchObject({ replayed: false, bookingStatus: "active" });
    expect(result.payment.receiptNumber).toMatch(/^AP\/\d{4}-\d{2}\/00002$/);
    expect(result.receipt).toMatchObject({ purpose: "installment", copy: "original", amountPaise: rupees(4_55_250) });
    expect(result.receipt.schedule).toMatchObject({
      settled: [
        { kind: "down_payment", appliedPaise: rupees(3_99_000), nowPaid: true },
        { kind: "monthly", number: 1, count: 24, appliedPaise: rupees(56_250), nowPaid: true },
      ],
      paidToDatePaise: rupees(5_06_250),
      balancePaise: TOTAL - rupees(5_06_250),
      nextDue: { kind: "monthly", number: 2, count: 24, leftPaise: rupees(56_250) },
    });

    // A reprint reads the frozen block, so it matches even after later payments.
    await collect(booking.id, rupees(10_000));
    const reprint = await as(w.staffA).payments.receipt({ siteId: w.siteA, paymentId: result.payment.id });
    expect(reprint).toMatchObject({ copy: "duplicate", schedule: result.receipt.schedule });

    const page = await detail(booking.id);
    expect(page.rows.slice(0, 3).map((row) => row.status)).toEqual(["paid", "paid", "partially_paid"]);
    expect(page.payments.map((payment) => [payment.purpose, payment.amountPaise])).toEqual([
      ["booking_amount", rupees(51_000)],
      ["installment", rupees(4_55_250)],
      ["installment", rupees(10_000)],
    ]);
    const allocated = await fixtures.paymentAllocation.aggregate({
      where: { bookingId: booking.id },
      _sum: { amountPaise: true },
    });
    expect(allocated._sum.amountPaise).toBe(rupees(51_000 + 4_55_250 + 10_000));
  });

  it("completes the booking when a collection pays the balance, then refuses more", async () => {
    const { booking } = await booked(1, rupees(51_000), w.planA);
    const result = await collect(booking.id, TOTAL - rupees(51_000));
    expect(result).toMatchObject({ outcome: "collected", bookingStatus: "completed" });
    expect(await collect(booking.id, 100n)).toEqual({ outcome: "booking_not_active", status: "completed" });
  });

  it("refuses more than the balance with the balance, changing nothing", async () => {
    const { booking } = await booked(1, rupees(51_000), w.planA);
    expect(await collect(booking.id, TOTAL)).toEqual({
      outcome: "amount_above_balance",
      balancePaise: TOTAL - rupees(51_000),
    });
    expect(await fixtures.payment.count({ where: { bookingId: booking.id } })).toBe(1);
  });

  it("replays the same clientRef on the same booking and refuses it on another", async () => {
    const { booking } = await booked(1, rupees(51_000));
    const other = await booked(2, rupees(51_000));
    const clientRef = randomUUID();
    const first = await collect(booking.id, rupees(1_000), clientRef);
    const again = await collect(booking.id, rupees(1_000), clientRef);
    expect(again).toMatchObject({ outcome: "collected", replayed: true, receipt: { copy: "duplicate" } });
    expect(first.outcome === "collected" && again.outcome === "collected" && again.payment).toEqual(
      first.outcome === "collected" && first.payment,
    );
    expect(await fixtures.payment.count({ where: { bookingId: booking.id } })).toBe(2);
    await denied(collect(other.booking.id, rupees(1_000), clientRef), "BAD_REQUEST", "client_ref_reused");
  });

  it("refuses a booking with no current plan", async () => {
    const { booking } = await booked(1, rupees(51_000));
    // A booking from before #12 has no plan; a replaced plan with none current stands in for one here.
    await fixtures.$executeRaw`
      UPDATE booking_plan SET status = 'replaced', replaced_at = now() WHERE booking_id = ${booking.id}::uuid`;
    expect(await collect(booking.id, rupees(1_000))).toEqual({ outcome: "no_plan" });
  });

  it("lets only payment.record holders collect, and answers another site's booking per findInScopeOrThrow", async () => {
    const { booking } = await booked(1, rupees(51_000));
    await denied(collect(booking.id, rupees(1_000), randomUUID(), w.customer1.userId), "FORBIDDEN", "no_permission");
    await denied(
      as(w.admin1).payments.collect({
        siteId: w.siteB,
        bookingId: booking.id,
        clientRef: randomUUID(),
        amountPaise: 100n,
      }),
      "FORBIDDEN",
      "no_role_on_site",
    );
  });

  it("keeps twenty concurrent collections within the balance, with unique receipt numbers (AC-7)", async () => {
    // ₹1,05,000 left: ten ₹10,000 collections fit, and the other ten find only ₹5,000.
    const { booking } = await booked(1, TOTAL - rupees(1_05_000), w.planA);
    const results = await Promise.all(Array.from({ length: 20 }, () => collect(booking.id, rupees(10_000))));
    const collected = results.filter((result) => result.outcome === "collected");
    expect(collected).toHaveLength(10);
    expect(results.filter((result) => result.outcome === "amount_above_balance")).toEqual(
      Array.from({ length: 10 }, () => ({ outcome: "amount_above_balance", balancePaise: rupees(5_000) })),
    );
    // Unique and gap free: the booking amount took 00001, so the ten collections took 00002 to 00011.
    const serials = collected.map((result) =>
      result.outcome === "collected" ? Number(result.payment.receiptNumber.slice(-5)) : 0,
    );
    expect([...serials].sort((a, b) => a - b)).toEqual(Array.from({ length: 10 }, (_, index) => index + 2));
    const page = await detail(booking.id);
    expect(page.booking.status).toBe("active");
    expect(page.totals.balancePaise).toBe(rupees(5_000));
    expect(page.rows.every((row) => row.paidPaise <= row.amountPaise)).toBe(true);
  });

  it("completes the booking once concurrent collections pay it off, and refuses the rest as not active", async () => {
    const { booking } = await booked(1, TOTAL - rupees(1_00_000), w.planA);
    const results = await Promise.all(Array.from({ length: 12 }, () => collect(booking.id, rupees(10_000))));
    expect(results.filter((result) => result.outcome === "collected")).toHaveLength(10);
    expect(results.filter((result) => result.outcome === "booking_not_active")).toHaveLength(2);
    expect((await detail(booking.id)).booking.status).toBe("completed");
  });

  it("reprints the schedule block as it was printed, after a plan change (AC-13)", async () => {
    const { booking } = await booked(1, rupees(51_000));
    const result = await collect(booking.id, rupees(4_55_250));
    if (result.outcome !== "collected") throw new Error(result.outcome);

    const changed = await as(w.admin1).bookings.changePlan({
      siteId: w.siteA,
      bookingId: booking.id,
      expectedPlanSeq: 1,
      target: { kind: "site_plan", ...w.planA },
      reason: "Buyer will pay the rest at once",
    });
    expect(changed.outcome).toBe("changed");
    expect((await detail(booking.id)).plan).toMatchObject({ seq: 2, type: "full_payment" });

    const reprint = await as(w.staffA).payments.receipt({ siteId: w.siteA, paymentId: result.payment.id });
    expect(reprint).toMatchObject({ copy: "duplicate", schedule: result.receipt.schedule });
  });
});

describe("the counter's refusal order (AC-4)", () => {
  it("replays a clientRef as the original booking even after its plan was edited and archived", async () => {
    const clientRef = randomUUID();
    const first = await book(1, rupees(51_000), emi, clientRef);
    if (first.outcome !== "booked") throw new Error(first.outcome);

    const edited = await as(w.admin1).paymentPlans.update({
      siteId: w.siteA,
      planId: emi.planId,
      expectedVersion: 1,
      name: "25% down, 12 monthly",
      isDefault: false,
      type: "down_payment_emi",
      rules: { downPaymentBp: 2500, downPaymentDueDays: 7, count: 12, dayOfMonth: 5, startGapMonths: 1 },
    });
    expect(edited.outcome).toBe("updated");
    expect(await book(1, rupees(51_000), emi, clientRef)).toMatchObject({
      outcome: "booked",
      replayed: true,
      booking: first.booking,
      receipt: { copy: "duplicate" },
    });

    await as(w.admin1).paymentPlans.setArchived({ siteId: w.siteA, planId: emi.planId, archived: true });
    expect(await book(1, rupees(51_000), emi, clientRef)).toMatchObject({ replayed: true, booking: first.booking });
    expect(await fixtures.booking.count({ where: { siteId: w.siteA } })).toBe(1);
    expect((await detail(first.booking.id)).rows).toHaveLength(25);
  });

  it("answers spec 0010's price and amount checks before a plan that is gone", async () => {
    await as(w.admin1).paymentPlans.setArchived({ siteId: w.siteA, planId: emi.planId, archived: true });
    const stalePrice = await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "direct", plotId: plot(1).id, buyer: { mobile: "9000000101", name: "Buyer" } },
      expectedListPricePaise: TOTAL + 100n,
      plan: emi,
      amountPaise: rupees(51_000),
    });
    expect(stalePrice.outcome).toBe("price_changed");
    expect(await book(1, TOTAL + 100n, emi)).toEqual({ outcome: "amount_above_total", totalPaise: TOTAL });
    expect(await book(1, rupees(51_000), emi)).toEqual({ outcome: "plan_not_available" });
    expect(await fixtures.booking.count({ where: { siteId: w.siteA } })).toBe(0);
  });
});

describe("overdue by the date, with no job (AC-15)", () => {
  /** Moves a booking's row to today plus `days` in Asia/Kolkata, as if it had been booked earlier. */
  const dueIn = (bookingId: string, seq: number, days: number) => fixtures.$executeRaw`
    UPDATE installment SET due_date = (now() AT TIME ZONE 'Asia/Kolkata')::date + ${days}::int
    WHERE booking_id = ${bookingId}::uuid AND seq = ${seq}`;

  it("shows a row due yesterday as overdue on the booking page, and one due today as not yet", async () => {
    const { booking } = await booked(1, rupees(51_000));

    await dueIn(booking.id, 1, -1);
    const late = await detail(booking.id);
    expect(late.rows[0]).toMatchObject({ kind: "down_payment", status: "partially_paid", overdue: true });
    expect(late.rows.slice(1).some((row) => row.overdue)).toBe(false);
    expect(late.totals.overduePaise).toBe(rupees(3_99_000));
    // Overdue is never stored: the row's status in the table is still part paid.
    expect((await fixtures.installment.findFirstOrThrow({ where: { bookingId: booking.id, seq: 1 } })).status).toBe(
      "partially_paid",
    );

    await dueIn(booking.id, 1, 0);
    const today = await detail(booking.id);
    expect(today.rows[0]).toMatchObject({ overdue: false });
    expect(today.totals.overduePaise).toBe(0n);
  });
});

describe("who may read a booking's schedule (AC-17)", () => {
  it("shows a customer only their own booking without plan change reasons, and records every refusal", async () => {
    const created = await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "direct", plotId: plot(1).id, buyer: { mobile: "9876543210", name: "Asha Patel" } },
      expectedListPricePaise: TOTAL,
      plan: emi,
      amountPaise: rupees(51_000),
    });
    if (created.outcome !== "booked") throw new Error(created.outcome);
    const bookingId = created.booking.id;
    await as(w.admin1).bookings.changePlan({
      siteId: w.siteA,
      bookingId,
      expectedPlanSeq: 1,
      target: { kind: "site_plan", ...w.planA },
      reason: "Buyer asked to pay in full",
    });

    const own = await detail(bookingId, w.customer1.userId);
    expect(own.planHistory.map((plan) => plan.reason)).toEqual([null, null]);
    for (const userId of [w.admin1, w.owner, w.accountant]) {
      expect((await detail(bookingId, userId)).planHistory.map((plan) => plan.reason)).toContain(
        "Buyer asked to pay in full",
      );
    }

    await denied(detail(bookingId, w.customer2.userId), "FORBIDDEN", "not_owner");
    await denied(detail(bookingId, w.multi), "FORBIDDEN", "not_owner");
    expect(
      await fixtures.auditEvent.count({
        where: { actorId: { in: [w.customer2.userId, w.multi] }, outcome: "denied" },
      }),
    ).toBe(2);
    // Another site, and another builder's site.
    await denied(as(w.admin1).bookings.detail({ siteId: w.siteB, bookingId }), "FORBIDDEN", "no_role_on_site");
    await denied(as(w.admin2).bookings.detail({ siteId: w.siteC, bookingId }), "FORBIDDEN", "no_role_on_site");
  });
});

describe("what the logs carry (AC-20)", () => {
  it("logs ids, counts, and codes for a booking and its collections, never the buyer's name or mobile, or a note", async () => {
    const staff = callerWith(resolver, w.staffA, live.live);
    const created = await staff.caller.bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "direct", plotId: plot(1).id, buyer: { mobile: "9812345670", name: "Kavita Desai" } },
      expectedListPricePaise: TOTAL,
      plan: emi,
      amountPaise: rupees(51_000),
    });
    if (created.outcome !== "booked") throw new Error(created.outcome);
    const bookingId = created.booking.id;
    const collected = await staff.caller.payments.collect({
      siteId: w.siteA,
      bookingId,
      clientRef: randomUUID(),
      amountPaise: rupees(4_55_250),
      note: "Brought by her brother Rohan Desai",
    });
    if (collected.outcome !== "collected") throw new Error(collected.outcome);
    await staff.caller.payments.collect({
      siteId: w.siteA,
      bookingId,
      clientRef: randomUUID(),
      amountPaise: TOTAL,
      note: "Rohan again",
    });

    const text = loggedText(staff.calls);
    for (const secret of ["Kavita", "Desai", "Rohan", "9812345670", "98123 45670"]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain(`"paymentPlanId":"${emi.planId}","planType":"down_payment_emi","rowsCreated":25`);
    expect(staff.calls).toContainEqual({
      method: "set",
      args: [
        {
          payments: {
            action: "payments.collect",
            outcome: "collected",
            bookingId,
            paymentId: collected.payment.id,
            replayed: false,
            rowsSettled: 2,
            completed: false,
          },
        },
      ],
    });
    expect(staff.calls).toContainEqual({
      method: "set",
      args: [{ payments: { action: "payments.collect", outcome: "amount_above_balance", bookingId } }],
    });
  });
});
