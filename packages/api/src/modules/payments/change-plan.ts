import type { Booking, Transaction } from "@site-saathi/db";

import { findInScopeOrThrow } from "../../access/find";
import type { SiteAccess } from "../../access/resolver";
import type { BookingContext } from "../bookings/context";
import { lockSite } from "../bookings/steps";
import { commitOnlySuccess, type Committed } from "../bookings/transaction";
import { allocate, balanceOf } from "./allocate";
import type { CalendarDate } from "./dates";
import {
  completeBooking,
  currentPlanOf,
  insertRows,
  lockBooking,
  lockLiveRows,
  plotPriceOfSnapshot,
  todayOf,
  writeAllocations,
} from "./ledger";
import { stagesOf } from "./plan-rules";
import { lockPlan, reachedDatesOf, snapshotOf, stagesById, type SitePlan, type Stage } from "./plans";
import { rescheduleOf, type RescheduleRefusal } from "./reschedule";
import type { ScheduleFailure, SchedulePlan } from "./schedule";
import { storedJson, type ChangePlanInput, type CustomPlanSnapshot, type SitePlanSnapshot } from "./schema";

type Scope = Pick<SiteAccess, "tenantId" | "siteId">;

/** `bookings.changePlan` (AC-8 to AC-10): the new plan's number, or why not. Each refusal changes nothing. */
export type ChangePlanResult =
  | {
      outcome: "changed";
      /** The new plan history row's number. */
      planSeq: number;
      /** Nothing was left to pay, so the booking completed in the same transaction. */
      completed: boolean;
    }
  | { outcome: "booking_not_active"; status: Booking["status"] }
  /** The current plan moved since the admin looked: its number now (null when none). */
  | { outcome: "schedule_changed"; planSeq: number | null }
  | { outcome: "plan_not_available" }
  /** Another version of the plan: the plan as it is now, so the preview refreshes. */
  | { outcome: "plan_changed"; plan: SitePlan }
  | { outcome: "plan_not_applicable"; reason: ScheduleFailure }
  | { outcome: "paid_exceeds_new_total"; paidPaise: bigint; payablePaise: bigint }
  /** The typed rows minus what is left: below zero when the rows are short. */
  | { outcome: "rows_do_not_add_up"; differencePaise: bigint }
  /** A typed row falls due before today or more than ten years ahead: today as the server counts it. */
  | { outcome: "bad_dates"; today: CalendarDate };

/** The call's fields on the request's wide event (spec 0011, Observability): ids, counts, outcomes, never the reason. */
type ChangeLogFields = {
  fromPlanSeq: number | null;
  toSource: "site_plan" | "custom_booking";
  toPlanId?: string;
  rowsKept: number;
  rowsClosed: number;
  rowsSuperseded: number;
  rowsCreated: number;
  firstAssignment: boolean;
};

type Decided =
  | { outcome: "changed"; planSeq: number; completed: boolean; fields: ChangeLogFields }
  | Exclude<ChangePlanResult, { outcome: "changed" }>;

/** An incoming payment of the booking with money applied to no row yet. */
type UnappliedPayment = { id: string; unappliedPaise: bigint };

/**
 * The booking's incoming payments that are not reversals and not reversed, with what is not yet applied, oldest
 * received first (Value sourcing: unapplied money). Only a booking with no plan yet has any (AC-10).
 */
async function unappliedPaymentsOf(tx: Transaction, scope: Scope, bookingId: string): Promise<UnappliedPayment[]> {
  const payments = await tx.$queryRaw<UnappliedPayment[]>`
    SELECT p.id,
      (p.amount_paise - coalesce((SELECT sum(a.amount_paise) FROM payment_allocation a WHERE a.payment_id = p.id), 0))::bigint
        AS "unappliedPaise"
    FROM payment p
    WHERE p.booking_id = ${bookingId}::uuid AND p.tenant_id = ${scope.tenantId}::uuid AND p.site_id = ${scope.siteId}::uuid
      AND p.direction = 'incoming' AND p.reverses_payment_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM payment r WHERE r.reverses_payment_id = p.id)
    ORDER BY p.received_at, p.id`;
  return payments.filter((payment) => payment.unappliedPaise > 0n);
}

/**
 * The last plan history and row numbers the booking used, replaced plans and superseded rows included: numbers
 * are never reused. Read under the booking lock.
 */
async function lastSeqsOf(tx: Transaction, scope: Scope, bookingId: string): Promise<{ plan: number; row: number }> {
  const [last] = await tx.$queryRaw<{ plan: number; row: number }[]>`
    SELECT
      (SELECT coalesce(max(seq), 0)::int FROM booking_plan
        WHERE booking_id = ${bookingId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid)
        AS plan,
      (SELECT coalesce(max(seq), 0)::int FROM installment
        WHERE booking_id = ${bookingId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid)
        AS row`;
  if (!last) throw new Error("bookings.changePlan: the last numbers query returned no row");
  return last;
}

/** Updates exactly these locked rows, or throws: a miss means a row changed under its lock, a bug. */
async function updateRows(ids: readonly string[], statement: (ids: string[]) => Promise<unknown[]>) {
  if (ids.length === 0) return;
  const updated = await statement([...ids]);
  if (updated.length !== ids.length)
    throw new Error("bookings.changePlan: a locked installment changed under its lock");
}

function refusalOf(refusal: RescheduleRefusal, today: CalendarDate): Decided {
  switch (refusal.reason) {
    case "plan_not_applicable":
      return { outcome: "plan_not_applicable", reason: refusal.detail };
    case "paid_exceeds_new_total":
      return { outcome: "paid_exceeds_new_total", paidPaise: refusal.paidPaise, payablePaise: refusal.payablePaise };
    case "rows_do_not_add_up":
      return { outcome: "rows_do_not_add_up", differencePaise: refusal.differencePaise };
    case "bad_dates":
      return { outcome: "bad_dates", today };
  }
}

/**
 * `bookings.changePlan` (AC-8 to AC-10): a builder admin moves an active booking to another live site plan, or to
 * typed rows (Custom for this booking), with a reason, on the plan number they saw. One audited transaction locks
 * the site (FOR SHARE), the booking, and its live rows, then works the change out with the same `rescheduleOf` the
 * sheet previewed with. It replaces the current plan, writes the new one from today, closes part paid rows at what
 * was paid, supersedes unpaid rows, adds the new rows after the last row number, applies money a booking with no
 * plan yet received (oldest first), and completes the booking when nothing is left. The deferred triggers check
 * the whole result at commit. A refusal changes nothing.
 */
export async function changePlan(ctx: BookingContext, input: ChangePlanInput): Promise<ChangePlanResult> {
  const { access } = ctx;
  const by = access.userId;
  // Ids from input are read in scope first: another site's or builder's booking is FORBIDDEN or NOT_FOUND.
  const scoped = await findInScopeOrThrow(ctx, "booking", input.bookingId);

  const change = async (tx: Transaction, rollback: (result: Decided) => never): Promise<Committed<Decided>> => {
    await lockSite(tx, access, { gate: false });
    const booking = await lockBooking(tx, access, scoped.id);
    if (!booking) throw new Error("bookings.changePlan: the booking read in scope is missing");
    if (booking.status !== "active") rollback({ outcome: "booking_not_active", status: booking.status });
    const current = await currentPlanOf(tx, access, booking.id);
    const fromPlanSeq = current?.seq ?? null;
    if (fromPlanSeq !== input.expectedPlanSeq) rollback({ outcome: "schedule_changed", planSeq: fromPlanSeq });

    const liveRows = await lockLiveRows(tx, access, booking.id);
    let target: SchedulePlan;
    let snapshot: SitePlanSnapshot | CustomPlanSnapshot;
    let sitePlan: SitePlan | null = null;
    let stages: Stage[] = [];
    if (input.target.kind === "site_plan") {
      const plan = await lockPlan(tx, access, input.target.planId);
      if (!plan) rollback({ outcome: "plan_not_available" });
      if (plan.version !== input.target.expectedVersion) rollback({ outcome: "plan_changed", plan });
      stages = await stagesById(tx, access, stagesOf(plan));
      sitePlan = plan;
      target = plan;
      snapshot = snapshotOf(plan, stages);
    } else {
      // Typed rows keep the current plan's discount, so what is left is the booking's balance (AC-9).
      target = { type: "custom_booking", rows: input.target.rows, discountPaise: current?.planDiscountPaise ?? 0n };
      snapshot = { rows: input.target.rows };
    }

    const unapplied = await unappliedPaymentsOf(tx, access, booking.id);
    const today = await todayOf(tx);
    const worked = rescheduleOf({
      liveRows,
      unappliedPaise: unapplied.reduce((sum, payment) => sum + payment.unappliedPaise, 0n),
      plan: target,
      stages: reachedDatesOf(stages),
      today,
      plotPricePaise: plotPriceOfSnapshot(booking.priceSnapshot),
      totalPaise: booking.totalPaise,
    });
    if (!worked.ok) rollback(refusalOf(worked, today));

    const [clock] = await tx.$queryRaw<{ at: Date }[]>`SELECT date_trunc('milliseconds', clock_timestamp()) AS at`;
    if (!clock) throw new Error("bookings.changePlan: clock_timestamp() returned no row");

    // Write order: the old plan is replaced before the new one can be current (one current plan per booking), and
    // the new plan exists before rows name it.
    if (current) {
      const replaced = await tx.$queryRaw<{ id: string }[]>`
        UPDATE booking_plan SET status = 'replaced', replaced_at = ${clock.at}, updated_at = now(), updated_by = ${by}
        WHERE id = ${current.id}::uuid AND tenant_id = ${access.tenantId}::uuid AND site_id = ${access.siteId}::uuid
          AND status = 'current'
        RETURNING id`;
      if (replaced.length === 0)
        throw new Error("bookings.changePlan: the current plan changed under the booking lock");
    }
    const last = await lastSeqsOf(tx, access, booking.id);
    const planSeq = last.plan + 1;
    const source = sitePlan ? "site_plan" : "custom_booking";
    const [newPlan] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO booking_plan (tenant_id, site_id, booking_id, seq, source, payment_plan_id, plan_snapshot,
        plan_discount_paise, starts_on, reason, assigned_by, assigned_at)
      VALUES (${access.tenantId}::uuid, ${access.siteId}::uuid, ${booking.id}::uuid, ${planSeq},
        ${source}::"BookingPlanSource", ${sitePlan?.id ?? null}::uuid, ${storedJson(snapshot)}::jsonb,
        ${worked.discountPaise}, ${today}::date, ${input.reason}, ${by}, ${clock.at})
      RETURNING id`;
    if (!newPlan) throw new Error("bookings.changePlan: the booking plan insert returned no row");

    // A part paid row closes at what was paid and keeps its old amount; an unpaid row is superseded (AC-8).
    await updateRows(
      worked.closed.map((row) => row.id),
      (ids) => tx.$queryRaw<{ id: string }[]>`
        UPDATE installment
        SET original_amount_paise = amount_paise, amount_paise = paid_paise, status = 'paid',
          ended_by_plan_id = ${newPlan.id}::uuid, updated_at = now(), updated_by = ${by}
        WHERE id = ANY(${ids}::uuid[]) AND booking_id = ${booking.id}::uuid AND tenant_id = ${access.tenantId}::uuid
          AND site_id = ${access.siteId}::uuid AND status = 'partially_paid'
        RETURNING id`,
    );
    await updateRows(
      worked.superseded.map((row) => row.id),
      (ids) => tx.$queryRaw<{ id: string }[]>`
        UPDATE installment
        SET status = 'superseded', ended_by_plan_id = ${newPlan.id}::uuid, updated_at = now(), updated_by = ${by}
        WHERE id = ANY(${ids}::uuid[]) AND booking_id = ${booking.id}::uuid AND tenant_id = ${access.tenantId}::uuid
          AND site_id = ${access.siteId}::uuid AND status = 'due' AND paid_paise = 0
        RETURNING id`,
    );
    let newRows = await insertRows(tx, access, {
      bookingId: booking.id,
      bookingPlanId: newPlan.id,
      firstSeq: last.row + 1,
      rows: worked.newRows,
    });

    // AC-10: cash a booking with no plan yet received goes into the new rows, oldest received first, as its own
    // allocations; its receipts stay as printed.
    for (const payment of unapplied) {
      const applied = allocate(newRows, payment.unappliedPaise);
      if (!applied.ok) throw new Error("bookings.changePlan: earlier payments are above the new rows' balance");
      newRows = await writeAllocations(tx, access, {
        paymentId: payment.id,
        bookingId: booking.id,
        rows: newRows,
        allocations: applied.allocations,
        by,
      });
    }

    // Kept and closed rows are paid, so the booking is paid off when the new rows are.
    const completed = balanceOf(newRows) === 0n;
    if (completed) await completeBooking(tx, access, booking.id, by);
    return {
      result: {
        outcome: "changed",
        planSeq,
        completed,
        fields: {
          fromPlanSeq,
          toSource: source,
          ...(sitePlan ? { toPlanId: sitePlan.id } : {}),
          rowsKept: worked.kept.length,
          rowsClosed: worked.closed.length,
          rowsSuperseded: worked.superseded.length,
          rowsCreated: worked.newRows.length,
          firstAssignment: current === null,
        },
      },
      changed: [],
    };
  };

  const { result } = await commitOnlySuccess<Decided>(ctx.db, change);
  ctx.log?.set({
    payments: {
      action: "bookings.changePlan",
      outcome: result.outcome,
      bookingId: scoped.id,
      ...(result.outcome === "changed" ? { ...result.fields, completed: result.completed } : {}),
      ...(result.outcome === "plan_not_applicable" ? { planReason: result.reason } : {}),
    },
  });
  if (result.outcome !== "changed") return result;
  return { outcome: "changed", planSeq: result.planSeq, completed: result.completed };
}
