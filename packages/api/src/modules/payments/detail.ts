import type { Booking, BookingPlanSource, PaymentDirection, PaymentPurpose } from "@site-saathi/db";

import { findInScopeOrThrow } from "../../access/find";
import { userNames } from "../../access/users";
import type { BookingContext } from "../bookings/context";
import { salePriceOf, type SalePrice } from "../bookings/sale-price";
import { balanceOf, isOverdue, nextDueOf, overdueOf } from "./allocate";
import { calendarDateOf, type CalendarDate } from "./dates";
import type { KycStatus } from "../kyc/rules";
import { kycStatusForBooking } from "../kyc/status";
import { planNamesOf, plotPriceOfSnapshot, todayOf, type PlanNames } from "./ledger";
import { rowNameOf } from "./receipt-summary";
import type { InstallmentKind, InstallmentStatus, PaymentPlanType } from "./rules";
import { sitePlanSnapshotSchema, type RowName } from "./schema";

/** One row of the schedule table (AC-11). Overdue is worked out from today, never stored (AC-15). */
export type ScheduleLine = RowName & {
  id: string;
  seq: number;
  /** Null while its stage is pending: shown as "Awaiting" the stage. */
  dueDate: CalendarDate | null;
  /** The stage's name as the plan froze it, for stage rows. */
  stageName: string | null;
  amountPaise: bigint;
  paidPaise: bigint;
  leftPaise: bigint;
  status: InstallmentStatus;
  overdue: boolean;
  /** Set on a row a plan change closed at what was paid. */
  originalAmountPaise: bigint | null;
};

/** The next row to pay, in AC-6's order. */
export type NextDue = RowName & { dueDate: CalendarDate | null; stageName: string | null; leftPaise: bigint };

export type BookingDetail = {
  booking: {
    id: string;
    number: string;
    status: Booking["status"];
    bookedAt: Date;
    plot: { id: string; number: string };
    buyer: { name: string; mobile: string };
  };
  salePrice: SalePrice;
  /** The base and premium lines a full payment discount is a percent of; null with no price snapshot (Change plan preview). */
  plotPricePaise: bigint | null;
  /** The current plan; null for a booking from before #12 ("No plan yet", AC-10). */
  plan: {
    seq: number;
    source: BookingPlanSource;
    /** Null for Custom for this booking. */
    name: string | null;
    type: PaymentPlanType | null;
    discountPaise: bigint;
    payablePaise: bigint;
    startsOn: CalendarDate;
  } | null;
  /** Every row, superseded ones included (the page hides them behind a toggle). */
  rows: ScheduleLine[];
  totals: { payablePaise: bigint; paidPaise: bigint; balancePaise: bigint; overduePaise: bigint };
  nextDue: NextDue | null;
  payments: {
    id: string;
    receiptNumber: string | null;
    receivedAt: Date;
    purpose: PaymentPurpose;
    direction: PaymentDirection;
    amountPaise: bigint;
    /** The staff member's name; null if their account no longer exists. */
    receivedBy: string | null;
  }[];
  planHistory: {
    seq: number;
    source: BookingPlanSource;
    name: string | null;
    status: "current" | "replaced";
    assignedBy: string | null;
    assignedAt: Date;
    /** Only for callers whose `booking.view` mode is `all`; null otherwise. Never logged. */
    reason: string | null;
  }[];
  /** Today in Asia/Kolkata from the Postgres clock, for previews and quick fills. */
  today: CalendarDate;
  /** Spec 0017, AC-10: the booking's KYC status, for every role that sees the booking; never its details. */
  kycStatus: KycStatus;
};

/** A booking's payment as the no plan totals read it. */
export type PaymentForTotals = {
  direction: PaymentDirection;
  amountPaise: bigint;
  reversesPaymentId: string | null;
  reversedBy: readonly unknown[];
  allocations: readonly { amountPaise: bigint }[];
};

/**
 * What a booking with no plan yet has paid (AC-10, Value sourcing: "Booking page, no plan"): the incoming cash
 * not yet applied, leaving out reversals and reversed payments. The booking page and the booking search share it.
 */
export function unappliedPaidOf(payments: readonly PaymentForTotals[]): bigint {
  return payments.reduce((sum, payment) => {
    if (payment.direction !== "incoming" || payment.reversesPaymentId || payment.reversedBy.length > 0) return sum;
    const allocated = payment.allocations.reduce((total, allocation) => total + allocation.amountPaise, 0n);
    return sum + payment.amountPaise - allocated;
  }, 0n);
}

/**
 * `bookings.detail` (AC-11): everything the booking page shows, read through the call's scoped client in one
 * transaction (so today comes from the Postgres clock), after the booking itself is read in scope, so a
 * customer or broker reaches only their own. Row names and stage names come from each row's own frozen plan.
 */
export async function bookingDetail(ctx: BookingContext, input: { bookingId: string }): Promise<BookingDetail> {
  const scoped = await findInScopeOrThrow(ctx, "booking", input.bookingId);
  const showReason = ctx.access.mode === "all";

  const read = await ctx.db.$transaction(async (tx) => {
    const booking = await tx.booking.findUniqueOrThrow({
      where: { id: scoped.id },
      select: {
        id: true,
        number: true,
        status: true,
        bookedAt: true,
        listPricePaise: true,
        discountPaise: true,
        totalPaise: true,
        priceSnapshot: true,
        discountReason: true,
        plot: { select: { id: true, number: true } },
        customer: { select: { name: true, mobile: true } },
      },
    });
    const plans = await tx.bookingPlan.findMany({ where: { bookingId: scoped.id }, orderBy: { seq: "asc" } });
    const rows = await tx.installment.findMany({ where: { bookingId: scoped.id }, orderBy: { seq: "asc" } });
    const payments = await tx.payment.findMany({
      where: { bookingId: scoped.id },
      select: {
        id: true,
        receiptNumber: true,
        receivedAt: true,
        purpose: true,
        direction: true,
        amountPaise: true,
        receivedBy: true,
        reversesPaymentId: true,
        reversedBy: { select: { id: true } },
        allocations: { select: { amountPaise: true } },
      },
      orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
    });
    // Spec 0017, AC-10: every booking.view holder sees the KYC status alone, whatever their own rules.
    const kycStatus = await kycStatusForBooking(tx, ctx.access.tenantId, scoped.id);
    return { booking, plans, rows, payments, today: await todayOf(tx), kycStatus };
  });
  const { booking, plans, payments, today, kycStatus } = read;

  const names = new Map<string, PlanNames>(plans.map((plan) => [plan.id, planNamesOf(plan)]));
  const namesOf = (bookingPlanId: string): PlanNames =>
    names.get(bookingPlanId) ?? { count: null, stages: new Map(), name: null };

  const rows: ScheduleLine[] = read.rows.map((row) => {
    const plan = namesOf(row.bookingPlanId);
    const dueDate = row.dueDate ? calendarDateOf(row.dueDate) : null;
    const line = {
      dueDate,
      amountPaise: row.amountPaise,
      paidPaise: row.paidPaise,
    };
    return {
      ...rowNameOf({ kind: row.kind as InstallmentKind, label: row.label, number: row.number }, plan),
      id: row.id,
      seq: row.seq,
      dueDate,
      stageName: row.milestoneId ? (plan.stages.get(row.milestoneId) ?? null) : null,
      amountPaise: row.amountPaise,
      paidPaise: row.paidPaise,
      leftPaise: row.status === "superseded" ? 0n : row.amountPaise - row.paidPaise,
      status: row.status,
      overdue: row.status !== "superseded" && isOverdue(line, today),
      originalAmountPaise: row.originalAmountPaise,
    };
  });
  const live = rows.filter((row) => row.status !== "superseded");

  const current = plans.find((plan) => plan.status === "current") ?? null;
  let totals: BookingDetail["totals"];
  if (current) {
    const payablePaise = booking.totalPaise - current.planDiscountPaise;
    const balancePaise = balanceOf(live);
    totals = {
      payablePaise,
      paidPaise: payablePaise - balancePaise,
      balancePaise,
      overduePaise: overdueOf(live, today),
    };
  } else {
    const paidPaise = unappliedPaidOf(payments);
    totals = {
      payablePaise: booking.totalPaise,
      paidPaise,
      balancePaise: booking.totalPaise - paidPaise,
      overduePaise: 0n,
    };
  }

  const next = nextDueOf(live);
  const staff = await userNames(ctx.resolver, [
    ...payments.map((payment) => payment.receivedBy),
    ...plans.map((plan) => plan.assignedBy),
  ]);

  return {
    booking: {
      id: booking.id,
      number: booking.number,
      status: booking.status,
      bookedAt: booking.bookedAt,
      plot: booking.plot,
      buyer: { name: booking.customer.name, mobile: booking.customer.mobile },
    },
    salePrice: salePriceOf(booking, { showReason }),
    plotPricePaise: plotPriceOfSnapshot(booking.priceSnapshot),
    plan: current
      ? {
          seq: current.seq,
          source: current.source,
          name: namesOf(current.id).name,
          type: current.source === "site_plan" ? sitePlanSnapshotSchema.parse(current.planSnapshot).type : null,
          discountPaise: current.planDiscountPaise,
          payablePaise: totals.payablePaise,
          startsOn: calendarDateOf(current.startsOn),
        }
      : null,
    rows,
    totals,
    nextDue: next
      ? {
          kind: next.kind,
          ...(next.label === undefined ? {} : { label: next.label }),
          ...(next.number === undefined ? {} : { number: next.number }),
          ...(next.count === undefined ? {} : { count: next.count }),
          dueDate: next.dueDate,
          stageName: next.stageName,
          leftPaise: next.leftPaise,
        }
      : null,
    payments: payments.map((payment) => ({
      id: payment.id,
      receiptNumber: payment.receiptNumber,
      receivedAt: payment.receivedAt,
      purpose: payment.purpose,
      direction: payment.direction,
      amountPaise: payment.amountPaise,
      receivedBy: staff.get(payment.receivedBy) ?? null,
    })),
    planHistory: plans.map((plan) => ({
      seq: plan.seq,
      source: plan.source,
      name: namesOf(plan.id).name,
      status: plan.status,
      assignedBy: staff.get(plan.assignedBy) ?? null,
      assignedAt: plan.assignedAt,
      reason: showReason ? plan.reason : null,
    })),
    today,
    kycStatus,
  };
}
