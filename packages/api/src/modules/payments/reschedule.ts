// What a plan change does to a booking's schedule (spec 0011, AC-8 to AC-10). The Change plan sheet's preview and
// `bookings.changePlan` both call it, so what the admin confirms is what gets written; only the server's result is
// ever stored. No server dependencies: the web app imports this file too.

import { addMonthsClamped, type CalendarDate } from "./dates";
import { CUSTOM_HORIZON_YEARS } from "./rules";
import { planSchedule, planTerms, type ScheduleFailure, type SchedulePlan, type ScheduleRow } from "./schedule";

/** A live (not superseded) row as a plan change reads it. */
export type ChangeRow = { id: string; amountPaise: bigint; paidPaise: bigint };

export type RescheduleInput<R extends ChangeRow> = {
  /** The booking's live rows; none on a first assignment (AC-10). */
  liveRows: readonly R[];
  /** Cash received but applied to no row: only a booking with no plan yet has any (AC-10). */
  unappliedPaise: bigint;
  /** A site plan's rules, or the typed rows of Custom for this booking with the current plan's discount. */
  plan: SchedulePlan;
  /** Reached dates of the stages the plan's rows name. */
  stages?: ReadonlyMap<string, CalendarDate | null>;
  /** The day of the change in Asia/Kolkata: the new rows count from it. */
  today: CalendarDate;
  /** The booking's base and premium lines; null for a booking with no price snapshot. */
  plotPricePaise: bigint | null;
  totalPaise: bigint;
};

export type RescheduleRefusal =
  | { ok: false; reason: "plan_not_applicable"; detail: ScheduleFailure }
  | { ok: false; reason: "paid_exceeds_new_total"; paidPaise: bigint; payablePaise: bigint }
  /** The typed rows minus what is left: below zero when the rows are short. */
  | { ok: false; reason: "rows_do_not_add_up"; differencePaise: bigint }
  | { ok: false; reason: "bad_dates" };

export type Reschedule<R extends ChangeRow> = {
  ok: true;
  discountPaise: bigint;
  payablePaise: bigint;
  /** Money on the rows that stay: rows paid in full, and part paid rows closed at what was paid. */
  keptPaise: bigint;
  /** What the new rows split: the new payable minus the kept money. */
  leftPaise: bigint;
  /** Rows paid in full: they stay exactly as they are. */
  kept: R[];
  /** Part paid rows: each closes at what was paid, keeping its old amount. */
  closed: R[];
  /** Unpaid rows: superseded by the new plan. */
  superseded: R[];
  /** The new plan's rows, counted from today. None when nothing is left, and the booking completes. */
  newRows: ScheduleRow[];
};

/**
 * What a plan change does to each live row (AC-8): rows paid in full stay, part paid rows close at what was paid,
 * and unpaid rows are superseded. The kept money is what all of them hold.
 */
export function partitionRows<R extends ChangeRow>(
  liveRows: readonly R[],
): Pick<Reschedule<R>, "kept" | "closed" | "superseded" | "keptPaise"> {
  return {
    kept: liveRows.filter((row) => row.paidPaise === row.amountPaise),
    closed: liveRows.filter((row) => row.paidPaise > 0n && row.paidPaise < row.amountPaise),
    superseded: liveRows.filter((row) => row.paidPaise === 0n),
    keptPaise: liveRows.reduce((sum, row) => sum + row.paidPaise, 0n),
  };
}

/** The latest date a row of Custom for this booking may fall due: ten years from today (AC-9). */
export function latestCustomDateOf(today: CalendarDate): CalendarDate {
  return addMonthsClamped(today, CUSTOM_HORIZON_YEARS * 12, Number(today.slice(8, 10)));
}

/**
 * A plan change worked out (AC-8 to AC-10), refused in the server's order: a plan that does not apply to the
 * booking, then more paid (kept plus unapplied) than the new payable, then typed rows that do not add up to what is
 * left or fall due outside today to ten years ahead, then a generated row under ₹1. Otherwise the rows paid in full
 * stay, part paid rows close at what was paid, unpaid rows are superseded, and the new plan splits the new payable
 * minus the kept money from today. Unapplied money is not subtracted: it is applied to the new rows afterwards.
 */
export function rescheduleOf<R extends ChangeRow>(input: RescheduleInput<R>): Reschedule<R> | RescheduleRefusal {
  const { plan, today } = input;
  const terms = planTerms(plan, input);
  if (!terms.ok) return { ok: false, reason: "plan_not_applicable", detail: terms.reason };

  const { kept, closed, superseded, keptPaise } = partitionRows(input.liveRows);
  const paidPaise = keptPaise + input.unappliedPaise;
  if (paidPaise > terms.payablePaise)
    return { ok: false, reason: "paid_exceeds_new_total", paidPaise, payablePaise: terms.payablePaise };
  const leftPaise = terms.payablePaise - keptPaise;

  if (plan.type === "custom_booking") {
    const typedPaise = plan.rows.reduce((sum, row) => sum + row.amountPaise, 0n);
    if (typedPaise !== leftPaise)
      return { ok: false, reason: "rows_do_not_add_up", differencePaise: typedPaise - leftPaise };
    const latest = latestCustomDateOf(today);
    if (plan.rows.some((row) => row.dueDate < today || row.dueDate > latest)) return { ok: false, reason: "bad_dates" };
  }

  const schedule = planSchedule({
    plan,
    ...(input.stages ? { stages: input.stages } : {}),
    startsOn: today,
    plotPricePaise: input.plotPricePaise,
    totalPaise: input.totalPaise,
    amountPaise: leftPaise,
  });
  if (!schedule.ok) return { ok: false, reason: "plan_not_applicable", detail: schedule.reason };

  return {
    ok: true,
    discountPaise: terms.discountPaise,
    payablePaise: terms.payablePaise,
    keptPaise,
    leftPaise,
    kept,
    closed,
    superseded,
    newRows: schedule.rows,
  };
}
