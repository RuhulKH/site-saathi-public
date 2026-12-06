import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor as callerWith, denied, loggedText } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";
import { addDays } from "./dates";
import type { DuesFilter } from "./rules";
import type { DuesCursor } from "./schema";

// Spec 0011, milestone 4: the collection tools. The Dues page's filters, totals, order, and cursor, and the
// booking search both it and the Collect payment tab use, against real Postgres as the app login.
const app = createTestClient({ poolMax: 10 });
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
const DOWN_PAYMENT = rupees(4_50_000);
const MONTHLY = rupees(56_250);

type Buyer = { mobile: string; name: string };
const buyerOf = (n: number): Buyer => ({ mobile: `90000001${String(n).padStart(2, "0")}`, name: `Buyer ${n}` });

async function booked(n: number, amountPaise: bigint, plan = emi, buyer = buyerOf(n)) {
  const result = await as(w.staffA).bookings.create({
    siteId: w.siteA,
    clientRef: randomUUID(),
    source: { kind: "direct", plotId: plot(n).id, buyer },
    expectedListPricePaise: TOTAL,
    plan,
    amountPaise,
  });
  if (result.outcome !== "booked") throw new Error(`book ${n}: ${result.outcome}`);
  return result.booking;
}

/** Moves a booking's row to today plus `days` in Asia/Kolkata, as a stage date or a past booking would. */
async function dueIn(bookingId: string, seq: number, days: number) {
  await fixtures.$executeRaw`
    UPDATE installment SET due_date = (now() AT TIME ZONE 'Asia/Kolkata')::date + ${days}::int
    WHERE booking_id = ${bookingId}::uuid AND seq = ${seq}`;
}

const dues = (filter: DuesFilter, more: { q?: string; cursor?: DuesCursor; limit?: number } = {}, userId = w.staffA) =>
  as(userId).dues.list({ siteId: w.siteA, filter, ...more });

/** Every page of a filter, `limit` rows at a time. */
async function allPages(filter: DuesFilter, limit: number) {
  const pages = [];
  let cursor: DuesCursor | undefined;
  do {
    const page = await dues(filter, { limit, ...(cursor ? { cursor } : {}) });
    pages.push(page);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && pages.length < 50);
  return pages;
}

describe("dues.list (AC-14, AC-15)", () => {
  it("lists unpaid rows of active bookings under each filter, with days overdue and totals", async () => {
    const booking = await booked(1, rupees(51_000));
    // Paid in full at booking: completed, so none of its rows are dues.
    await booked(2, TOTAL, w.planA);
    await dueIn(booking.id, 1, -3);
    await dueIn(booking.id, 2, 0);
    await dueIn(booking.id, 3, 6);
    await dueIn(booking.id, 4, 7);

    const overdue = await dues("overdue");
    const { today } = overdue;
    expect(overdue.rows).toEqual([
      {
        kind: "down_payment",
        installmentId: expect.any(String),
        dueDate: addDays(today, -3),
        daysOverdue: 3,
        leftPaise: DOWN_PAYMENT - rupees(51_000),
        booking: { id: booking.id, number: booking.number },
        plot: { number: "1" },
        buyer: buyerOf(1),
        stageName: null,
      },
    ]);
    expect(overdue.totals).toEqual({ count: 1, leftPaise: DOWN_PAYMENT - rupees(51_000) });
    expect(overdue.nextCursor).toBeNull();

    // Today to today + 6: due today is not overdue yet; today + 7 is outside.
    const soon = await dues("next_7_days");
    expect(soon.rows.map((row) => [row.kind, row.number, row.count, row.dueDate, row.daysOverdue])).toEqual([
      ["monthly", 1, 24, today, null],
      ["monthly", 2, 24, addDays(today, 6), null],
    ]);
    expect(soon.totals).toEqual({ count: 2, leftPaise: 2n * MONTHLY });

    const dated = await dues("dated");
    expect(dated.totals).toEqual({ count: 25, leftPaise: TOTAL - rupees(51_000) });
    expect(dated.rows[0]).toMatchObject({ kind: "down_payment", daysOverdue: 3 });
    expect(dated.rows.every((row) => row.booking.id === booking.id)).toBe(true);

    expect(await dues("awaiting_stage")).toMatchObject({ rows: [], totals: { count: 0, leftPaise: 0n } });

    // Paying the down payment off takes it off the list at once.
    const paid = await as(w.staffA).payments.collect({
      siteId: w.siteA,
      bookingId: booking.id,
      clientRef: randomUUID(),
      amountPaise: DOWN_PAYMENT - rupees(51_000),
    });
    expect(paid.outcome).toBe("collected");
    expect(await dues("overdue")).toMatchObject({ rows: [], totals: { count: 0, leftPaise: 0n } });
  });

  it("lists rows awaiting a stage by stage order, then booking date, under the stage's live name", async () => {
    const stage = (name: string, sortOrder: number) =>
      fixtures.siteMilestone.create({ data: { tenantId: w.t1, siteId: w.siteA, name, sortOrder } });
    const roads = await stage("Roads", 2);
    const wall = await stage("Wall", 1);
    const plan = await fixtures.paymentPlan.create({
      data: {
        tenantId: w.t1,
        siteId: w.siteA,
        name: "Development linked",
        type: "milestone",
        rules: {
          rows: [
            { label: "On booking", shareBp: 1000, due: { kind: "after_start", days: 7 } },
            { label: "Roads done", shareBp: 4500, due: { kind: "stage", milestoneId: roads.id, daysToPay: 30 } },
            { label: "Wall done", shareBp: 4500, due: { kind: "stage", milestoneId: wall.id, daysToPay: 15 } },
          ],
        },
      },
    });
    const linked = { planId: plan.id, expectedVersion: plan.version };
    const first = await booked(3, rupees(10_000), linked);
    const second = await booked(4, rupees(10_000), linked);
    await fixtures.siteMilestone.update({ where: { id: wall.id }, data: { name: "Boundary wall" } });

    const awaiting = await dues("awaiting_stage");
    expect(
      awaiting.rows.map((row) => [row.booking.number, row.label, row.stageName, row.dueDate, row.daysOverdue]),
    ).toEqual([
      [first.number, "Wall done", "Boundary wall", null, null],
      [second.number, "Wall done", "Boundary wall", null, null],
      [first.number, "Roads done", "Roads", null, null],
      [second.number, "Roads done", "Roads", null, null],
    ]);
    expect(awaiting.totals).toEqual({ count: 4, leftPaise: 4n * rupees(8_10_000) });

    // One row a page walks the same order, with a stage cursor, and every page counts all four.
    const pages = await allPages("awaiting_stage", 1);
    expect(pages.flatMap((page) => page.rows.map((row) => row.installmentId))).toEqual(
      awaiting.rows.map((row) => row.installmentId),
    );
    expect(pages.every((page) => page.totals.count === 4)).toBe(true);
    expect(pages[0]!.nextCursor).toMatchObject({ kind: "stage", stageName: "Boundary wall" });

    // Marking the wall reached dates its rows: they leave Awaiting a stage for the dated filters.
    const marked = await as(w.admin1).milestones.markReached({
      siteId: w.siteA,
      milestoneId: wall.id,
      reachedOn: awaiting.today,
    });
    expect(marked).toMatchObject({ outcome: "reached", rowsDated: 2 });
    expect((await dues("awaiting_stage")).rows.map((row) => row.label)).toEqual(["Roads done", "Roads done"]);
    expect((await dues("dated")).totals.count).toBe(4);
  });

  it("pages dated rows with a cursor, in due date order, and counts every row in the totals", async () => {
    await booked(1, rupees(51_000));

    const pages = await allPages("dated", 10);
    expect(pages.map((page) => page.rows.length)).toEqual([10, 10, 5]);
    expect(pages.every((page) => page.totals.count === 25)).toBe(true);
    expect(pages[0]!.nextCursor).toMatchObject({ kind: "dated" });
    expect(pages.at(-1)!.nextCursor).toBeNull();
    const rows = pages.flatMap((page) => page.rows);
    expect(new Set(rows.map((row) => row.installmentId)).size).toBe(25);
    const dates = rows.map((row) => row.dueDate ?? "");
    expect(dates).toEqual(dates.toSorted());
  });

  it("refuses a cursor of another filter", async () => {
    await denied(
      dues("overdue", {
        cursor: { kind: "stage", sortOrder: 1, stageName: "Wall", bookedAt: new Date(), id: randomUUID() },
      }),
      "BAD_REQUEST",
    );
  });
});

describe("search (AC-12, AC-14)", () => {
  const asha = { mobile: "9811100001", name: "Asha Patel" };
  const ravi = { mobile: "9822200002", name: "Ravi Shah" };

  it("matches the booking number exactly, the plot number by prefix, the mobile by prefix, and the name in part", async () => {
    const first = await booked(1, rupees(51_000), emi, asha);
    const second = await booked(2, rupees(51_000), emi, ravi);

    const bookingsFor = async (q: string) =>
      (await as(w.staffA).bookings.search({ siteId: w.siteA, q })).bookings.map((row) => row.number);
    const duesFor = async (q: string) =>
      [...new Set((await dues("dated", { q })).rows.map((row) => row.booking.number))].toSorted();

    for (const search of [bookingsFor, duesFor]) {
      expect(await search(first.number.toLowerCase())).toEqual([first.number]);
      expect(await search("2")).toEqual([second.number]);
      expect(await search("98222")).toEqual([second.number]);
      expect(await search("98-111")).toEqual([first.number]);
      expect(await search("asha")).toEqual([first.number]);
      // The booking number matches only in full.
      expect(await search(first.number.slice(0, -1))).toEqual([]);
    }
    // A blank search on Dues is no search.
    expect((await dues("dated", { q: "  " })).totals.count).toBe(50);
  });

  it("finds bookings in every status, newest first, with each one's balance and plan", async () => {
    const active = await booked(1, rupees(51_000), emi, asha);
    const completed = await booked(2, TOTAL, w.planA, { ...asha, name: "Asha Patel" });

    const found = await as(w.admin1).bookings.search({ siteId: w.siteA, q: "patel" });
    expect(found.bookings).toEqual([
      {
        id: completed.id,
        number: completed.number,
        status: "completed",
        plot: { id: plot(2).id, number: "2" },
        buyer: asha,
        balancePaise: 0n,
        hasPlan: true,
      },
      {
        id: active.id,
        number: active.number,
        status: "active",
        plot: { id: plot(1).id, number: "1" },
        buyer: asha,
        balancePaise: TOTAL - rupees(51_000),
        hasPlan: true,
      },
    ]);
    // Another site's bookings never show.
    expect((await as(w.admin1).bookings.search({ siteId: w.siteB, q: "patel" })).bookings).toEqual([]);
  });
});

describe("permissions (AC-17)", () => {
  it("lets builder admins, staff, and accountants see dues, and records every refusal", async () => {
    await booked(1, rupees(51_000));

    for (const userId of [w.admin1, w.staffA, w.accountant])
      expect((await dues("dated", {}, userId)).totals.count).toBe(25);
    for (const userId of [w.owner, w.multi]) await denied(dues("dated", {}, userId), "FORBIDDEN", "no_permission");
    expect(
      await fixtures.auditEvent.count({
        where: { actorId: { in: [w.owner, w.multi] }, action: "dues.view", outcome: "denied" },
      }),
    ).toBe(2);
    // Another site's dues are its own.
    expect((await as(w.admin1).dues.list({ siteId: w.siteB, filter: "dated" })).totals.count).toBe(0);
  });

  it("lets only collectors search bookings", async () => {
    await booked(1, rupees(51_000));

    expect((await as(w.staffA).bookings.search({ siteId: w.siteA, q: "Buyer" })).bookings).toHaveLength(1);
    await denied(as(w.accountant).bookings.search({ siteId: w.siteA, q: "Buyer" }), "FORBIDDEN", "no_permission");
    expect(
      await fixtures.auditEvent.count({
        where: { actorId: w.accountant, action: "payment.record", outcome: "denied" },
      }),
    ).toBe(1);
  });
});

describe("what the logs carry (AC-20)", () => {
  it("logs the filter and counts of a dues list, never the search typed", async () => {
    await booked(1, rupees(51_000), emi, { mobile: "9812345670", name: "Kavita Desai" });
    const { caller, calls } = callerWith(resolver, w.staffA, live.live);

    for (const q of ["Kavita", "98123"]) {
      expect((await caller.dues.list({ siteId: w.siteA, filter: "dated", q })).totals.count).toBe(25);
    }
    await caller.bookings.search({ siteId: w.siteA, q: "Desai" });

    const text = loggedText(calls);
    for (const secret of ["Kavita", "Desai", "98123"]) expect(text).not.toContain(secret);
    expect(calls).toContainEqual({
      method: "set",
      args: [{ dues: { action: "dues.list", filter: "dated", rows: 25, total: 25 } }],
    });
  });
});
