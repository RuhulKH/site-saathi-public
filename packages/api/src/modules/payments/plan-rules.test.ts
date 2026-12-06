import { describe, expect, it } from "vitest";

import { planRulesSchema, stagesOf, type PlanRow } from "./plan-rules";
import { MAX_PLAN_ROWS, ROW_LABEL_MAX } from "./rules";

const STAGE = "01a17293-46c8-7292-99f1-495712c09701";
const OTHER_STAGE = "01a17293-46c8-7292-99f1-495712c09702";

const issuesOf = (result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  result.error?.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })) ?? [];

const fullPayment = (rules: Record<string, unknown>) =>
  planRulesSchema.safeParse({ type: "full_payment", rules: { discountBp: 500, dueDays: 15, ...rules } }).success;

const emi = (rules: Record<string, unknown>) =>
  planRulesSchema.safeParse({
    type: "down_payment_emi",
    rules: { downPaymentBp: 2500, downPaymentDueDays: 7, count: 24, dayOfMonth: 5, startGapMonths: 1, ...rules },
  }).success;

const afterStart = (shareBp: number, days = 0, label = "Part"): PlanRow => ({
  label,
  shareBp,
  due: { kind: "after_start", days },
});
const atStage = (shareBp: number, daysToPay = 15, milestoneId = STAGE): PlanRow => ({
  label: "Stage",
  shareBp,
  due: { kind: "stage", milestoneId, daysToPay },
});

describe("full payment rules (spec 0011, AC-1)", () => {
  it("takes a discount from 0% to 30% in steps of 0.01%, and refuses anything else", () => {
    expect(fullPayment({ discountBp: 0 })).toBe(true);
    expect(fullPayment({ discountBp: 3000 })).toBe(true);
    expect(fullPayment({ discountBp: 3001 })).toBe(false);
    expect(fullPayment({ discountBp: -1 })).toBe(false);
    expect(fullPayment({ discountBp: 12.5 })).toBe(false);
  });

  it("takes 0 to 365 days to pay", () => {
    expect(fullPayment({ dueDays: 0 })).toBe(true);
    expect(fullPayment({ dueDays: 365 })).toBe(true);
    expect(fullPayment({ dueDays: 366 })).toBe(false);
  });
});

describe("down payment plus monthly rules (spec 0011, AC-1)", () => {
  it("takes a down payment from 0% to 90% in 0 to 365 days", () => {
    expect(emi({ downPaymentBp: 0 })).toBe(true);
    expect(emi({ downPaymentBp: 9000 })).toBe(true);
    expect(emi({ downPaymentBp: 9001 })).toBe(false);
    expect(emi({ downPaymentDueDays: 365 })).toBe(true);
    expect(emi({ downPaymentDueDays: 366 })).toBe(false);
  });

  it("takes 1 to 240 monthly installments on day 1 to 31, a gap of 0 to 12 months after the start month", () => {
    expect(emi({ count: 1, dayOfMonth: 1, startGapMonths: 0 })).toBe(true);
    expect(emi({ count: 240, dayOfMonth: 31, startGapMonths: 12 })).toBe(true);
    expect(emi({ count: 0 })).toBe(false);
    expect(emi({ count: 241 })).toBe(false);
    expect(emi({ dayOfMonth: 0 })).toBe(false);
    expect(emi({ dayOfMonth: 32 })).toBe(false);
    expect(emi({ startGapMonths: 13 })).toBe(false);
  });
});

describe("milestone and custom rows (spec 0011, AC-1)", () => {
  const custom = (rows: PlanRow[]) => planRulesSchema.safeParse({ type: "custom", rules: { rows } });
  const milestone = (rows: PlanRow[]) => planRulesSchema.safeParse({ type: "milestone", rules: { rows } });

  it("takes 1 to 60 rows whose shares add up to exactly 100%", () => {
    expect(custom([afterStart(10_000)]).success).toBe(true);
    const sixty = Array.from({ length: MAX_PLAN_ROWS }, (_, index) => afterStart(index === 0 ? 10_000 - 59 : 1));
    expect(custom(sixty).success).toBe(true);
    expect(custom([...sixty, afterStart(1)]).success).toBe(false);
    expect(custom([]).success).toBe(false);
  });

  it("answers shares_not_whole for 99.99% and for 100.01%", () => {
    expect(issuesOf(custom([afterStart(5000), afterStart(4999)]))).toEqual([
      { path: "rules.rows", message: "shares_not_whole" },
    ]);
    expect(issuesOf(custom([afterStart(5000), afterStart(5001)]))).toEqual([
      { path: "rules.rows", message: "shares_not_whole" },
    ]);
  });

  it("needs a share above 0% on every row", () => {
    expect(custom([afterStart(10_000), afterStart(0)]).success).toBe(false);
  });

  it("trims a label to 1 to 60 characters", () => {
    const parsed = planRulesSchema.parse({ type: "custom", rules: { rows: [afterStart(10_000, 0, "  Booking  ")] } });
    expect(parsed.type === "custom" && parsed.rules.rows[0]?.label).toBe("Booking");
    expect(custom([afterStart(10_000, 0, "   ")]).success).toBe(false);
    expect(custom([afterStart(10_000, 0, "x".repeat(ROW_LABEL_MAX))]).success).toBe(true);
    expect(custom([afterStart(10_000, 0, "x".repeat(ROW_LABEL_MAX + 1))]).success).toBe(false);
  });

  it("takes 0 to 3650 days after the start, or a stage plus 0 to 365 days to pay", () => {
    expect(custom([afterStart(10_000, 3650)]).success).toBe(true);
    expect(custom([afterStart(10_000, 3651)]).success).toBe(false);
    expect(custom([atStage(10_000, 365)]).success).toBe(true);
    expect(custom([atStage(10_000, 366)]).success).toBe(false);
    expect(custom([atStage(10_000, 15, "boundary-wall")]).success).toBe(false);
  });

  it("needs at least one stage row in a milestone plan, and none in a custom plan", () => {
    expect(issuesOf(milestone([afterStart(10_000)]))).toEqual([{ path: "rules.rows", message: "needs_stage_row" }]);
    expect(milestone([afterStart(1000, 7), atStage(9000)]).success).toBe(true);
    expect(custom([afterStart(1000, 7), atStage(9000)]).success).toBe(true);
  });

  it("refuses rules of another type", () => {
    expect(planRulesSchema.safeParse({ type: "full_payment", rules: { rows: [afterStart(10_000)] } }).success).toBe(
      false,
    );
    expect(planRulesSchema.safeParse({ type: "instalments", rules: {} }).success).toBe(false);
  });
});

describe("stagesOf", () => {
  it("names each stage a plan's rows use once, in row order", () => {
    const plan = planRulesSchema.parse({
      type: "milestone",
      rules: {
        rows: [afterStart(1000), atStage(3000, 15, OTHER_STAGE), atStage(3000), atStage(3000, 30, OTHER_STAGE)],
      },
    });

    expect(stagesOf(plan)).toEqual([OTHER_STAGE, STAGE]);
  });

  it("names no stage for full payment or down payment plus monthly", () => {
    expect(stagesOf(planRulesSchema.parse({ type: "full_payment", rules: { discountBp: 0, dueDays: 0 } }))).toEqual([]);
  });
});
