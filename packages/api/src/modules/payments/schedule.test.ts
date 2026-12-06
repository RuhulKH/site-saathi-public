import { describe, expect, it } from "vitest";

import type { PlanDefinition } from "./plan-rules";
import { planSchedule, planTerms, plotPriceOf, type ScheduleInput } from "./schedule";

const rupees = (value: number) => BigInt(Math.round(value * 100));

/** "25% down, 24 monthly": 25% in 7 days, then 24 on the 5th, a gap of 1. */
const emi = (rules: Partial<Extract<PlanDefinition, { type: "down_payment_emi" }>["rules"]> = {}): PlanDefinition => ({
  type: "down_payment_emi",
  rules: { downPaymentBp: 2500, downPaymentDueDays: 7, count: 24, dayOfMonth: 5, startGapMonths: 1, ...rules },
});

function schedule(input: Partial<ScheduleInput> & Pick<ScheduleInput, "plan">) {
  const result = planSchedule({
    startsOn: "2027-01-23",
    plotPricePaise: null,
    totalPaise: rupees(10_00_000),
    ...input,
  });
  if (!result.ok) throw new Error(`expected a schedule, got ${result.reason}`);
  return result;
}

describe("planSchedule (AC-3)", () => {
  it("splits a down payment and 24 monthly installments", () => {
    const { rows, discountPaise, payablePaise } = schedule({ plan: emi() });
    expect(discountPaise).toBe(0n);
    expect(payablePaise).toBe(rupees(10_00_000));
    expect(rows[0]).toEqual({ kind: "down_payment", dueDate: "2027-01-30", amountPaise: rupees(2_50_000) });
    const monthly = rows.slice(1);
    expect(monthly).toHaveLength(24);
    expect(monthly.every((row) => row.kind === "monthly" && row.amountPaise === rupees(31_250))).toBe(true);
    expect(monthly[0]).toMatchObject({ number: 1, dueDate: "2027-02-05" });
    expect(monthly[23]).toMatchObject({ number: 24, dueDate: "2029-01-05" });
  });

  it("rounds the down payment and gives the last installment the remainder", () => {
    const { rows } = schedule({ plan: emi(), totalPaise: rupees(9_99_999) });
    expect(rows[0]?.amountPaise).toBe(rupees(2_50_000));
    expect(rows.slice(1, 24).every((row) => row.amountPaise === rupees(31_249))).toBe(true);
    expect(rows[24]?.amountPaise).toBe(rupees(31_272));
    expect(rows.reduce((sum, row) => sum + row.amountPaise, 0n)).toBe(rupees(9_99_999));
  });

  it("takes a full payment discount off the plot price, charges excluded", () => {
    const result = schedule({
      plan: { type: "full_payment", rules: { discountBp: 500, dueDays: 15 } },
      plotPricePaise: rupees(9_00_000),
      totalPaise: rupees(10_00_000),
    });
    expect(result.discountPaise).toBe(rupees(45_000));
    expect(result.payablePaise).toBe(rupees(9_55_000));
    expect(result.rows).toEqual([{ kind: "full_payment", dueDate: "2027-02-07", amountPaise: rupees(9_55_000) }]);
  });

  it("moves every installment a month later while the first is on or before the down payment's due date", () => {
    const { rows } = schedule({ plan: emi(), startsOn: "2027-01-30" });
    expect(rows[0]?.dueDate).toBe("2027-02-06");
    expect(rows[1]?.dueDate).toBe("2027-03-05");
    expect(rows[24]?.dueDate).toBe("2029-02-05");
  });

  it("clamps day 31 to the month's last day, leap years included", () => {
    const { rows } = schedule({
      plan: emi({ dayOfMonth: 31, downPaymentBp: 0, startGapMonths: 1 }),
      startsOn: "2027-01-10",
    });
    expect(rows.map((row) => row.dueDate).slice(0, 3)).toEqual(["2027-02-28", "2027-03-31", "2027-04-30"]);
    expect(rows[12]?.dueDate).toBe("2028-02-29");
  });
});

describe("planSchedule edges", () => {
  it("makes no down payment row at 0%, and moves a gap of 0 that lands before the start", () => {
    const { rows } = schedule({ plan: emi({ downPaymentBp: 0, startGapMonths: 0, dayOfMonth: 5, count: 2 }) });
    expect(rows).toEqual([
      { kind: "monthly", number: 1, dueDate: "2027-02-05", amountPaise: rupees(5_00_000) },
      { kind: "monthly", number: 2, dueDate: "2027-03-05", amountPaise: rupees(5_00_000) },
    ]);
  });

  it("gives one monthly installment the whole rest", () => {
    const { rows } = schedule({ plan: emi({ count: 1 }) });
    expect(rows.map((row) => row.amountPaise)).toEqual([rupees(2_50_000), rupees(7_50_000)]);
  });

  it("moves a gap of 0 past the down payment's due date", () => {
    const { rows } = schedule({ plan: emi({ startGapMonths: 0, dayOfMonth: 25 }), startsOn: "2027-01-23" });
    expect(rows[0]?.dueDate).toBe("2027-01-30");
    expect(rows[1]?.dueDate).toBe("2027-02-25");
  });

  it("moves month by month past a 120 day down payment window", () => {
    const { rows } = schedule({ plan: emi({ downPaymentDueDays: 120, startGapMonths: 0, dayOfMonth: 5 }) });
    expect(rows[0]?.dueDate).toBe("2027-05-23");
    expect(rows[1]?.dueDate).toBe("2027-06-05");
  });

  it("splits zero into no rows", () => {
    expect(schedule({ plan: emi(), amountPaise: 0n }).rows).toEqual([]);
  });

  it("puts a total's paise on the last row", () => {
    const { rows } = schedule({ plan: emi({ count: 3 }), totalPaise: rupees(1_00_000.5) });
    expect(rows.map((row) => row.amountPaise)).toEqual([
      rupees(25_000),
      rupees(25_000),
      rupees(25_000),
      rupees(25_000.5),
    ]);
  });

  it("lets the last percent row absorb the rounding", () => {
    const { rows } = schedule({
      plan: {
        type: "custom",
        rules: {
          rows: [
            { label: "First", shareBp: 3333, due: { kind: "after_start", days: 0 } },
            { label: "Second", shareBp: 3333, due: { kind: "after_start", days: 30 } },
            { label: "Third", shareBp: 3334, due: { kind: "after_start", days: 60 } },
          ],
        },
      },
      totalPaise: rupees(1_000),
    });
    expect(rows.map((row) => row.amountPaise)).toEqual([rupees(333), rupees(333), rupees(334)]);
    expect(rows.map((row) => row.dueDate)).toEqual(["2027-01-23", "2027-02-22", "2027-03-24"]);
  });

  it("dates stage rows from the later of the stage's date and the start, and leaves pending ones undated", () => {
    const wall = "0192f0a0-0000-7000-8000-000000000001";
    const roads = "0192f0a0-0000-7000-8000-000000000002";
    const registry = "0192f0a0-0000-7000-8000-000000000003";
    const { rows } = schedule({
      plan: {
        type: "milestone",
        rules: {
          rows: [
            { label: "Booking", shareBp: 1000, due: { kind: "after_start", days: 7 } },
            { label: "Boundary wall", shareBp: 3000, due: { kind: "stage", milestoneId: wall, daysToPay: 15 } },
            { label: "Roads", shareBp: 3000, due: { kind: "stage", milestoneId: roads, daysToPay: 15 } },
            { label: "Registry", shareBp: 3000, due: { kind: "stage", milestoneId: registry, daysToPay: 30 } },
          ],
        },
      },
      stages: new Map([
        [wall, "2026-12-01"],
        [roads, "2027-03-01"],
        [registry, null],
      ]),
    });
    expect(rows.map((row) => row.dueDate)).toEqual(["2027-01-30", "2027-02-07", "2027-03-16", null]);
    expect(rows[3]).toMatchObject({ milestoneId: registry, daysToPay: 30, amountPaise: rupees(3_00_000) });
  });

  it("refuses a payable of zero or less", () => {
    const result = planSchedule({
      plan: { type: "full_payment", rules: { discountBp: 3000, dueDays: 0 } },
      startsOn: "2027-01-23",
      plotPricePaise: rupees(10_00_000),
      totalPaise: rupees(3_00_000),
    });
    expect(result).toEqual({ ok: false, reason: "payable_not_positive" });
  });

  it("refuses a row under one rupee", () => {
    const result = planSchedule({
      plan: emi({ downPaymentBp: 0, count: 240 }),
      startsOn: "2027-01-23",
      plotPricePaise: null,
      totalPaise: rupees(100),
    });
    expect(result).toEqual({ ok: false, reason: "row_below_one_rupee" });
  });

  it("refuses a discount on a booking with no price lines", () => {
    const plan: PlanDefinition = { type: "full_payment", rules: { discountBp: 500, dueDays: 15 } };
    expect(planTerms(plan, { plotPricePaise: null, totalPaise: rupees(10_00_000) })).toEqual({
      ok: false,
      reason: "needs_price_lines",
    });
    // No discount needs no price lines.
    const plain: PlanDefinition = { type: "full_payment", rules: { discountBp: 0, dueDays: 15 } };
    expect(planTerms(plain, { plotPricePaise: null, totalPaise: rupees(10_00_000) })).toMatchObject({ ok: true });
  });

  it("keeps the current discount for Custom for this booking", () => {
    const result = schedule({
      plan: {
        type: "custom_booking",
        discountPaise: rupees(45_000),
        rows: [{ label: "Balance", dueDate: "2027-02-01", amountPaise: rupees(9_55_000) }],
      },
    });
    expect(result.payablePaise).toBe(rupees(9_55_000));
    expect(result.rows).toEqual([
      { kind: "custom", label: "Balance", dueDate: "2027-02-01", amountPaise: rupees(9_55_000) },
    ]);
  });
});

describe("plotPriceOf", () => {
  it("sums base and premium lines and leaves charges out", () => {
    expect(
      plotPriceOf([
        { group: "base", amountPaise: rupees(8_00_000) },
        { group: "premium", amountPaise: rupees(1_00_000) },
        { group: "charge", amountPaise: rupees(1_00_000) },
      ]),
    ).toBe(rupees(9_00_000));
    expect(plotPriceOf(null)).toBeNull();
  });
});
