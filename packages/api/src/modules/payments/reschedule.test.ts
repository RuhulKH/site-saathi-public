import { describe, expect, it } from "vitest";

import type { PlanDefinition } from "./plan-rules";
import { latestCustomDateOf, rescheduleOf, type ChangeRow, type RescheduleInput } from "./reschedule";
import { planSchedule, type CustomRow } from "./schedule";

const rupees = (value: number) => BigInt(Math.round(value * 100));

const EMI_RULES = { downPaymentBp: 2500, downPaymentDueDays: 7, count: 24, dayOfMonth: 5, startGapMonths: 1 };
const EMI: PlanDefinition = { type: "down_payment_emi", rules: EMI_RULES };
const FULL: PlanDefinition = { type: "full_payment", rules: { discountBp: 500, dueDays: 15 } };

/** AC-8's booking: ₹10,00,000 (₹9,00,000 of plot price) on "25% down, 24 monthly", booked 23 Jan 2027. */
function emiRows(): ChangeRow[] {
  const schedule = planSchedule({
    plan: EMI,
    startsOn: "2027-01-23",
    plotPricePaise: rupees(9_00_000),
    totalPaise: rupees(10_00_000),
  });
  if (!schedule.ok) throw new Error("the sample schedule did not apply");
  return schedule.rows.map((row, index) => ({ id: `row-${index + 1}`, amountPaise: row.amountPaise, paidPaise: 0n }));
}

/** The rows with money applied oldest first, as collections would. */
function paid(rows: readonly ChangeRow[], amountPaise: bigint): ChangeRow[] {
  let left = amountPaise;
  return rows.map((row) => {
    const applied = row.amountPaise < left ? row.amountPaise : left;
    left -= applied;
    return { ...row, paidPaise: applied };
  });
}

function change(input: Partial<RescheduleInput<ChangeRow>> & Pick<RescheduleInput<ChangeRow>, "plan">) {
  return rescheduleOf({
    liveRows: [],
    unappliedPaise: 0n,
    today: "2027-04-10",
    plotPricePaise: rupees(9_00_000),
    totalPaise: rupees(10_00_000),
    ...input,
  });
}

const custom = (rows: CustomRow[], discountPaise = 0n) => ({ type: "custom_booking" as const, rows, discountPaise });

describe("rescheduleOf (AC-8)", () => {
  it("keeps paid rows, closes the part paid row, and splits what is left from today (AC-8's example)", () => {
    const rows = paid(emiRows(), rupees(2_91_250));
    const result = change({ plan: FULL, liveRows: rows });
    if (!result.ok) throw new Error(result.reason);
    expect(result.discountPaise).toBe(rupees(45_000));
    expect(result.payablePaise).toBe(rupees(9_55_000));
    expect(result.keptPaise).toBe(rupees(2_91_250));
    expect(result.leftPaise).toBe(rupees(6_63_750));
    expect(result.kept.map((row) => row.id)).toEqual(["row-1", "row-2"]);
    expect(result.closed).toEqual([{ id: "row-3", amountPaise: rupees(31_250), paidPaise: rupees(10_000) }]);
    expect(result.superseded).toHaveLength(22);
    expect(result.newRows).toEqual([{ kind: "full_payment", dueDate: "2027-04-25", amountPaise: rupees(6_63_750) }]);
    // The live rows after the change add up to the new payable.
    const stays = result.keptPaise + result.newRows.reduce((sum, row) => sum + row.amountPaise, 0n);
    expect(stays).toBe(rupees(9_55_000));
  });

  it("applies a down payment percent to what is left, from the day of the change", () => {
    const rows = paid(emiRows(), rupees(2_50_000));
    const result = change({ plan: EMI, liveRows: rows });
    if (!result.ok) throw new Error(result.reason);
    expect(result.leftPaise).toBe(rupees(7_50_000));
    expect(result.newRows[0]).toEqual({ kind: "down_payment", dueDate: "2027-04-17", amountPaise: rupees(1_87_500) });
    expect(result.newRows[1]).toMatchObject({ kind: "monthly", number: 1, dueDate: "2027-05-05" });
    expect(result.closed).toEqual([]);
  });

  it("refuses a move whose discount would leave the buyer overpaid", () => {
    const rows = paid(emiRows(), rupees(9_60_000));
    expect(change({ plan: FULL, liveRows: rows })).toEqual({
      ok: false,
      reason: "paid_exceeds_new_total",
      paidPaise: rupees(9_60_000),
      payablePaise: rupees(9_55_000),
    });
  });

  it("makes no rows when what is paid equals the new payable", () => {
    const rows = paid(emiRows(), rupees(9_55_000));
    const result = change({ plan: FULL, liveRows: rows });
    if (!result.ok) throw new Error(result.reason);
    expect(result.leftPaise).toBe(0n);
    expect(result.newRows).toEqual([]);
    expect(result.superseded.length + result.closed.length).toBeGreaterThan(0);
  });

  it("refuses a plan that does not apply, before anything else", () => {
    expect(change({ plan: FULL, plotPricePaise: null })).toEqual({
      ok: false,
      reason: "plan_not_applicable",
      detail: "needs_price_lines",
    });
    const tiny: PlanDefinition = { type: "down_payment_emi", rules: { ...EMI_RULES, downPaymentBp: 0, count: 240 } };
    expect(change({ plan: tiny, totalPaise: rupees(200), plotPricePaise: rupees(200) })).toEqual({
      ok: false,
      reason: "plan_not_applicable",
      detail: "row_below_one_rupee",
    });
  });
});

describe("rescheduleOf, Custom for this booking (AC-9)", () => {
  const rows = paid(emiRows(), rupees(2_60_000));
  const left = rupees(10_00_000 - 2_60_000);

  it("takes typed rows that add up to what is left, keeping the current discount", () => {
    const typed = [
      { label: "Installment 2 of 24", dueDate: "2027-05-05", amountPaise: rupees(21_250) },
      { label: "Balance", dueDate: "2028-04-10", amountPaise: left - rupees(21_250) },
    ];
    const result = change({ plan: custom(typed), liveRows: rows });
    if (!result.ok) throw new Error(result.reason);
    expect(result.discountPaise).toBe(0n);
    expect(result.leftPaise).toBe(left);
    expect(result.closed.map((row) => row.id)).toEqual(["row-2"]);
    expect(result.newRows).toEqual(typed.map((row) => ({ kind: "custom", ...row })));
  });

  it("answers the difference when the rows do not add up", () => {
    const typed = [{ label: "Balance", dueDate: "2027-05-05", amountPaise: left - rupees(1) }];
    expect(change({ plan: custom(typed), liveRows: rows })).toEqual({
      ok: false,
      reason: "rows_do_not_add_up",
      differencePaise: -rupees(1),
    });
  });

  it("accepts paise of what is left on the last row", () => {
    const typed = [
      { label: "One", dueDate: "2027-05-05", amountPaise: rupees(100) },
      { label: "Two", dueDate: "2027-06-05", amountPaise: rupees(10_00_000) + 50n - rupees(100) },
    ];
    const result = change({ plan: custom(typed), totalPaise: rupees(10_00_000) + 50n });
    expect(result.ok).toBe(true);
  });

  it("refuses a date before today or more than ten years ahead", () => {
    const at = (dueDate: string) =>
      change({ plan: custom([{ label: "Balance", dueDate, amountPaise: left }]), liveRows: rows });
    expect(at("2027-04-09")).toEqual({ ok: false, reason: "bad_dates" });
    expect(at("2037-04-11")).toEqual({ ok: false, reason: "bad_dates" });
    expect(at("2027-04-10").ok).toBe(true);
    expect(at("2037-04-10").ok).toBe(true);
  });

  it("counts ten years ahead from a leap day to the last day of February", () => {
    expect(latestCustomDateOf("2028-02-29")).toBe("2038-02-28");
  });
});

describe("rescheduleOf, first assignment (AC-10)", () => {
  it("splits the whole payable and counts earlier payments as paid, without subtracting them", () => {
    const result = change({ plan: EMI, unappliedPaise: rupees(51_000) });
    if (!result.ok) throw new Error(result.reason);
    expect(result.keptPaise).toBe(0n);
    expect(result.leftPaise).toBe(rupees(10_00_000));
    expect(result.newRows.reduce((sum, row) => sum + row.amountPaise, 0n)).toBe(rupees(10_00_000));
  });

  it("counts earlier payments against the new payable", () => {
    expect(change({ plan: FULL, unappliedPaise: rupees(9_60_000) })).toMatchObject({
      ok: false,
      reason: "paid_exceeds_new_total",
      paidPaise: rupees(9_60_000),
    });
  });
});
