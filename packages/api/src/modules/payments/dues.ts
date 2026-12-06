import type { BookingStatus } from "@site-saathi/db";

import type { BookingContext } from "../bookings/context";
import { balanceOf } from "./allocate";
import { addDays, calendarDateOf, dateColumnOf, daysBetween, type CalendarDate } from "./dates";
import { unappliedPaidOf } from "./detail";
import { planNamesOf, todayOf, type PlanNames } from "./ledger";
import { rowNameOf } from "./receipt-summary";
import { DUE_SOON_DAYS, SEARCH_LIMIT, type DuesFilter, type InstallmentKind } from "./rules";
import type { DuesCursor, DuesInput, RowName } from "./schema";

// The collection tools (spec 0011, AC-12, AC-14, AC-15): the Collect payment tab's booking search and the Dues
// page. Both read through the call's scoped client and match a search the same way. Overdue is worked out from
// today on every read, never stored, so both change at midnight with no job.

/**
 * AC-12's match on a booking for one search text: booking number (exact, any case), plot number (exact or
 * prefix, any case), buyer mobile (digits prefix), or name (contains, any case). Mobile and name match as spec
 * 0005's `holds.listActive` does.
 */
export function bookingMatchOf(q: string) {
  const digits = q.replace(/\D/g, "");
  return {
    OR: [
      { number: { equals: q, mode: "insensitive" as const } },
      { plot: { is: { number: { startsWith: q, mode: "insensitive" as const } } } },
      { customer: { is: { name: { contains: q, mode: "insensitive" as const } } } },
      ...(digits ? [{ customer: { is: { mobile: { startsWith: digits } } } }] : []),
    ],
  };
}

/** One booking the Collect payment tab found. Only an `active` one can be chosen. */
export type BookingMatch = {
  id: string;
  number: string;
  status: BookingStatus;
  plot: { id: string; number: string };
  buyer: { name: string; mobile: string };
  /** Payable minus paid, as the booking page works it out (with no plan: the total minus unapplied cash). */
  balancePaise: bigint;
  hasPlan: boolean;
};

/**
 * `bookings.search` (AC-12): the site's bookings matching one search, in every status, newest first, at most
 * 20, each with its balance, so staff find the buyer at the counter whatever they remember.
 */
export async function searchBookings(ctx: BookingContext, input: { q: string }): Promise<{ bookings: BookingMatch[] }> {
  const rows = await ctx.db.booking.findMany({
    where: bookingMatchOf(input.q),
    select: {
      id: true,
      number: true,
      status: true,
      totalPaise: true,
      plot: { select: { id: true, number: true } },
      customer: { select: { name: true, mobile: true } },
      plans: { where: { status: "current" }, select: { id: true } },
      installments: { where: { status: { not: "superseded" } }, select: { amountPaise: true, paidPaise: true } },
      payments: {
        select: {
          direction: true,
          amountPaise: true,
          reversesPaymentId: true,
          reversedBy: { select: { id: true } },
          allocations: { select: { amountPaise: true } },
        },
      },
    },
    orderBy: [{ bookedAt: "desc" }, { id: "desc" }],
    take: SEARCH_LIMIT,
  });
  return {
    bookings: rows.map((row) => {
      const hasPlan = row.plans.length > 0;
      return {
        id: row.id,
        number: row.number,
        status: row.status,
        plot: row.plot,
        buyer: { name: row.customer.name, mobile: row.customer.mobile },
        balancePaise: hasPlan ? balanceOf(row.installments) : row.totalPaise - unappliedPaidOf(row.payments),
        hasPlan,
      };
    }),
  };
}

/** One unpaid row on the Dues page (AC-14). */
export type DuesRow = RowName & {
  installmentId: string;
  /** Null while its stage is pending (Awaiting a stage). */
  dueDate: CalendarDate | null;
  /** Today minus the due date when positive; null when not overdue. */
  daysOverdue: number | null;
  leftPaise: bigint;
  booking: { id: string; number: string };
  plot: { number: string };
  buyer: { name: string; mobile: string };
  /** The stage's live name, for a stage row. */
  stageName: string | null;
};

export type DuesPage = {
  rows: DuesRow[];
  /** Every row the filter and search match, not only this page. */
  totals: { count: number; leftPaise: bigint };
  nextCursor: DuesCursor | null;
  today: CalendarDate;
};

/** The rows a filter covers: unpaid rows of active bookings, by their due date against today. */
function duesWhere(filter: DuesFilter, today: CalendarDate, q: string | undefined) {
  const day = dateColumnOf(today);
  const dueDate =
    filter === "overdue"
      ? { lt: day }
      : filter === "next_7_days"
        ? { gte: day, lte: dateColumnOf(addDays(today, DUE_SOON_DAYS - 1)) }
        : filter === "dated"
          ? { not: null }
          : null;
  return {
    status: { in: ["due" as const, "partially_paid" as const] },
    booking: { is: { status: "active" as const, ...(q ? bookingMatchOf(q) : {}) } },
    dueDate,
  };
}

/** The rows after the cursor, in the filter's order (AC-14). */
function afterCursor(cursor: DuesCursor) {
  if (cursor.kind === "dated") {
    const due = dateColumnOf(cursor.dueDate);
    return { OR: [{ dueDate: { gt: due } }, { dueDate: due, id: { gt: cursor.id } }] };
  }
  const { sortOrder, stageName, bookedAt, id } = cursor;
  const sameStage = { sortOrder, name: stageName };
  return {
    OR: [
      { milestone: { is: { sortOrder: { gt: sortOrder } } } },
      { milestone: { is: { sortOrder, name: { gt: stageName } } } },
      { milestone: { is: sameStage }, booking: { is: { bookedAt: { gt: bookedAt } } } },
      { milestone: { is: sameStage }, booking: { is: { bookedAt } }, id: { gt: id } },
    ],
  };
}

/** Dated filters by due date then row id; Awaiting a stage by stage order, then booking date, then row id. */
function duesOrder(filter: DuesFilter) {
  return filter === "awaiting_stage"
    ? [
        { milestone: { sortOrder: "asc" as const } },
        { milestone: { name: "asc" as const } },
        { booking: { bookedAt: "asc" as const } },
        { id: "asc" as const },
      ]
    : [{ dueDate: "asc" as const }, { id: "asc" as const }];
}

/**
 * `dues.list` (AC-14, AC-15): one page of what buyers owe on the site under a filter, with the count and amount
 * left over every matching row. Today is the Postgres date in Asia/Kolkata, read in the same transaction as the
 * rows and totals, so a page and its totals always agree. Row names come from each row's own frozen plan; stage
 * names are the live ones.
 */
export async function listDues(ctx: BookingContext, input: DuesInput): Promise<DuesPage> {
  const read = await ctx.db.$transaction(async (tx) => {
    const today = await todayOf(tx);
    const where = duesWhere(input.filter, today, input.q);
    const rows = await tx.installment.findMany({
      where: input.cursor ? { AND: [where, afterCursor(input.cursor)] } : where,
      select: {
        id: true,
        bookingPlanId: true,
        kind: true,
        label: true,
        number: true,
        dueDate: true,
        amountPaise: true,
        paidPaise: true,
        booking: {
          select: {
            id: true,
            number: true,
            bookedAt: true,
            plot: { select: { number: true } },
            customer: { select: { name: true, mobile: true } },
          },
        },
        bookingPlan: { select: { source: true, planSnapshot: true } },
        milestone: { select: { name: true, sortOrder: true } },
      },
      orderBy: duesOrder(input.filter),
      take: input.limit + 1,
    });
    const sums = await tx.installment.aggregate({
      where,
      _count: { _all: true },
      _sum: { amountPaise: true, paidPaise: true },
    });
    return { today, rows, sums };
  });
  const { today, sums } = read;
  const page = read.rows.slice(0, input.limit);

  // Many rows share a plan: read each frozen copy once.
  const names = new Map<string, PlanNames>();
  const namesOf = (row: (typeof page)[number]): PlanNames => {
    const known = names.get(row.bookingPlanId);
    if (known) return known;
    const parsed = planNamesOf(row.bookingPlan);
    names.set(row.bookingPlanId, parsed);
    return parsed;
  };

  const rows: DuesRow[] = page.map((row) => {
    const dueDate = row.dueDate ? calendarDateOf(row.dueDate) : null;
    const late = dueDate === null ? 0 : daysBetween(dueDate, today);
    return {
      ...rowNameOf({ kind: row.kind as InstallmentKind, label: row.label, number: row.number }, namesOf(row)),
      installmentId: row.id,
      dueDate,
      daysOverdue: late > 0 ? late : null,
      leftPaise: row.amountPaise - row.paidPaise,
      booking: { id: row.booking.id, number: row.booking.number },
      plot: row.booking.plot,
      buyer: { name: row.booking.customer.name, mobile: row.booking.customer.mobile },
      stageName: row.milestone?.name ?? null,
    };
  });

  const last = page.at(-1);
  let nextCursor: DuesCursor | null = null;
  if (read.rows.length > input.limit && last) {
    if (input.filter === "awaiting_stage") {
      // `installment_dated_or_staged`: a row with no date always has a stage.
      if (!last.milestone) throw new Error("dues.list: a row awaiting a stage has no stage");
      nextCursor = {
        kind: "stage",
        sortOrder: last.milestone.sortOrder,
        stageName: last.milestone.name,
        bookedAt: last.booking.bookedAt,
        id: last.id,
      };
    } else {
      if (!last.dueDate) throw new Error("dues.list: a row of a dated filter has no due date");
      nextCursor = { kind: "dated", dueDate: calendarDateOf(last.dueDate), id: last.id };
    }
  }

  ctx.log?.set({ dues: { action: "dues.list", filter: input.filter, rows: rows.length, total: sums._count._all } });
  return {
    rows,
    totals: {
      count: sums._count._all,
      leftPaise: (sums._sum.amountPaise ?? 0n) - (sums._sum.paidPaise ?? 0n),
    },
    nextCursor,
    today,
  };
}
