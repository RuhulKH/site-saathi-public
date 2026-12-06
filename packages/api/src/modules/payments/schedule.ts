// One pure function turns a plan into a schedule (spec 0011, AC-3). The counter preview, the plan editor's
// sample, the Change plan preview, and the booking transaction all call it, so what staff show a buyer is
// what gets written; only the server's result is ever stored. No server dependencies.

import { divideRounded } from "../prices/pricing";
import { addDays, addMonthsClamped, laterOf, type CalendarDate } from "./dates";
import type { PlanDefinition } from "./plan-rules";
import type { InstallmentKind } from "./rules";

/** A typed row of Custom for this booking (AC-9). */
export type CustomRow = { label: string; dueDate: CalendarDate; amountPaise: bigint };

/** A site plan's rules, or the typed rows of Custom for this booking, which keep the current plan's discount. */
export type SchedulePlan =
  PlanDefinition | { type: "custom_booking"; rows: readonly CustomRow[]; discountPaise: bigint };

/** One row the schedule will write. Generated names come from the messages by `kind` and `number`. */
export type ScheduleRow = {
  kind: InstallmentKind;
  /** Admin typed, only for plan and custom rows. */
  label?: string;
  /** The monthly index, from 1. */
  number?: number;
  /** Null while its stage is pending. */
  dueDate: CalendarDate | null;
  milestoneId?: string;
  daysToPay?: number;
  amountPaise: bigint;
};

export type ScheduleFailure = "payable_not_positive" | "row_below_one_rupee" | "needs_price_lines";

export type PlanTerms =
  | { ok: true; discountPaise: bigint; payablePaise: bigint }
  | { ok: false; reason: Exclude<ScheduleFailure, "row_below_one_rupee"> };

export type ScheduleResult =
  | { ok: true; discountPaise: bigint; payablePaise: bigint; rows: ScheduleRow[] }
  | { ok: false; reason: ScheduleFailure };

export type ScheduleInput = {
  plan: SchedulePlan;
  /** Reached dates of the stages the plan's rows name; a stage not in the map counts as pending. */
  stages?: ReadonlyMap<string, CalendarDate | null>;
  /** The date the schedule counts from: the booking's date in Asia/Kolkata, or the plan change date. */
  startsOn: CalendarDate;
  /** The booking's base and premium lines (charges excluded); null for a booking with no snapshot. */
  plotPricePaise: bigint | null;
  totalPaise: bigint;
  /** The amount to split: the payable at booking (the default), or what is left at a plan change. */
  amountPaise?: bigint;
};

/** One rupee: no row is ever smaller. */
const RUPEE = 100n;

/** `bp` of `amount`, rounded to whole rupees, halves away from zero. */
function shareOf(amountPaise: bigint, bp: number): bigint {
  return divideRounded(amountPaise * BigInt(bp), 1_000_000n) * RUPEE;
}

/**
 * What a plan takes off and leaves to pay on a booking (AC-3): a full payment plan's discount is its percent of
 * the plot price, in whole rupees, taken off a total that already carries any admin discount (spec 0010), so
 * the two stack. Every other type has no discount; Custom for this booking keeps the current plan's.
 */
export function planTerms(
  plan: SchedulePlan,
  booking: { plotPricePaise: bigint | null; totalPaise: bigint },
): PlanTerms {
  let discountPaise = 0n;
  if (plan.type === "full_payment" && plan.rules.discountBp > 0) {
    if (booking.plotPricePaise === null) return { ok: false, reason: "needs_price_lines" };
    discountPaise = shareOf(booking.plotPricePaise, plan.rules.discountBp);
  } else if (plan.type === "custom_booking") {
    discountPaise = plan.discountPaise;
  }
  const payablePaise = booking.totalPaise - discountPaise;
  if (payablePaise <= 0n) return { ok: false, reason: "payable_not_positive" };
  return { ok: true, discountPaise, payablePaise };
}

/** Percent rows: each its share of the amount, and the last whatever is left, so the rows add up exactly. */
function splitByShares(amountPaise: bigint, shares: readonly number[]): bigint[] {
  let given = 0n;
  return shares.map((bp, index) => {
    const share = index === shares.length - 1 ? amountPaise - given : shareOf(amountPaise, bp);
    given += share;
    return share;
  });
}

function downPaymentEmiRows(
  rules: Extract<PlanDefinition, { type: "down_payment_emi" }>["rules"],
  amountPaise: bigint,
  startsOn: CalendarDate,
): ScheduleRow[] {
  const rows: ScheduleRow[] = [];
  const downPaymentPaise = rules.downPaymentBp > 0 ? shareOf(amountPaise, rules.downPaymentBp) : 0n;
  const downPaymentDue = addDays(startsOn, rules.downPaymentDueDays);
  if (rules.downPaymentBp > 0)
    rows.push({ kind: "down_payment", dueDate: downPaymentDue, amountPaise: downPaymentPaise });

  // The first installment never falls on or before the down payment's due date (or the start, with none):
  // while it would, every installment moves one month later.
  const after = rules.downPaymentBp > 0 ? downPaymentDue : startsOn;
  let gap = rules.startGapMonths;
  while (addMonthsClamped(startsOn, gap, rules.dayOfMonth) <= after) gap += 1;

  const rest = amountPaise - downPaymentPaise;
  const count = BigInt(rules.count);
  const each = (rest / count / RUPEE) * RUPEE;
  for (let number = 1; number <= rules.count; number += 1) {
    rows.push({
      kind: "monthly",
      number,
      dueDate: addMonthsClamped(startsOn, gap + number - 1, rules.dayOfMonth),
      amountPaise: number === rules.count ? rest - each * (count - 1n) : each,
    });
  }
  return rows;
}

function planRows(
  rules: Extract<PlanDefinition, { type: "milestone" | "custom" }>["rules"],
  amountPaise: bigint,
  startsOn: CalendarDate,
  stages: ReadonlyMap<string, CalendarDate | null>,
): ScheduleRow[] {
  const amounts = splitByShares(
    amountPaise,
    rules.rows.map((row) => row.shareBp),
  );
  return rules.rows.map((row, index): ScheduleRow => {
    const amount = amounts[index] ?? 0n;
    if (row.due.kind === "after_start")
      return { kind: "plan_row", label: row.label, dueDate: addDays(startsOn, row.due.days), amountPaise: amount };
    const reachedOn = stages.get(row.due.milestoneId) ?? null;
    return {
      kind: "plan_row",
      label: row.label,
      // A stage row is due the later of the stage's date and the start, plus its days to pay.
      dueDate: reachedOn === null ? null : addDays(laterOf(reachedOn, startsOn), row.due.daysToPay),
      milestoneId: row.due.milestoneId,
      daysToPay: row.due.daysToPay,
      amountPaise: amount,
    };
  });
}

/**
 * A plan's schedule for a booking (AC-3): its discount, its payable, and the rows that split the amount, each
 * in whole rupees (the last of a group takes any remainder, paise included) with its due date counted from
 * `startsOn`. `plan_not_applicable` reasons: a payable of zero or less, a row under ₹1, or a discount on a
 * booking with no price lines. Splitting zero gives no rows.
 */
export function planSchedule(input: ScheduleInput): ScheduleResult {
  const terms = planTerms(input.plan, input);
  if (!terms.ok) return terms;
  const amountPaise = input.amountPaise ?? terms.payablePaise;
  if (amountPaise < 0n) throw new Error("planSchedule: the amount to split is below zero");
  if (amountPaise === 0n) return { ...terms, rows: [] };

  const { plan, startsOn } = input;
  let rows: ScheduleRow[];
  switch (plan.type) {
    case "full_payment":
      rows = [{ kind: "full_payment", dueDate: addDays(startsOn, plan.rules.dueDays), amountPaise }];
      break;
    case "down_payment_emi":
      rows = downPaymentEmiRows(plan.rules, amountPaise, startsOn);
      break;
    case "milestone":
    case "custom":
      rows = planRows(plan.rules, amountPaise, startsOn, input.stages ?? new Map());
      break;
    case "custom_booking":
      rows = plan.rows.map((row) => ({
        kind: "custom",
        label: row.label,
        dueDate: row.dueDate,
        amountPaise: row.amountPaise,
      }));
      break;
  }
  if (rows.some((row) => row.amountPaise < RUPEE)) return { ok: false, reason: "row_below_one_rupee" };
  return { ...terms, rows };
}

/** The plot price a full payment discount is a percent of: the base and premium lines of a price snapshot. */
export function plotPriceOf(lines: readonly { group: string; amountPaise: bigint }[] | null): bigint | null {
  if (lines === null) return null;
  return lines.reduce((sum, line) => (line.group === "charge" ? sum : sum + line.amountPaise), 0n);
}
