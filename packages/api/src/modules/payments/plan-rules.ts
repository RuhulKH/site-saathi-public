// The rules of a payment plan template, by type (spec 0011, AC-1). Stored in `payment_plan.rules` and parsed
// with planRulesSchema on every read and write. No server dependencies: the plan editor and the counter
// import this file too. Percentages are basis points (25% is 2500).
import { z } from "zod";

import {
  MAX_DOWN_PAYMENT_BP,
  MAX_DUE_DAYS,
  MAX_MONTHLY_COUNT,
  MAX_PLAN_DISCOUNT_BP,
  MAX_PLAN_ROWS,
  MAX_ROW_DAYS,
  MAX_START_GAP_MONTHS,
  ROW_LABEL_MAX,
  WHOLE_BP,
} from "./rules";

const days = (max: number) => z.int().min(0).max(max);

export const fullPaymentRulesSchema = z.object({
  /** 0% to 30%, in steps of 0.01%. */
  discountBp: z.int().min(0).max(MAX_PLAN_DISCOUNT_BP),
  dueDays: days(MAX_DUE_DAYS),
});

export const downPaymentEmiRulesSchema = z.object({
  /** 0% makes no down payment row. */
  downPaymentBp: z.int().min(0).max(MAX_DOWN_PAYMENT_BP),
  downPaymentDueDays: days(MAX_DUE_DAYS),
  count: z.int().min(1).max(MAX_MONTHLY_COUNT),
  dayOfMonth: z.int().min(1).max(31),
  /** Months from the start month to the first installment (default 1). */
  startGapMonths: z.int().min(0).max(MAX_START_GAP_MONTHS),
});

/** When a plan row falls due: some days after the start, or some days after a stage of the site is reached. */
export const rowDueSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("after_start"), days: days(MAX_ROW_DAYS) }),
  z.object({ kind: z.literal("stage"), milestoneId: z.uuid(), daysToPay: days(MAX_DUE_DAYS) }),
]);

export const planRowSchema = z.object({
  label: z.string().trim().min(1).max(ROW_LABEL_MAX),
  shareBp: z.int().min(1).max(WHOLE_BP),
  due: rowDueSchema,
});

export type PlanRow = z.infer<typeof planRowSchema>;

const rowsShape = z.object({ rows: z.array(planRowSchema).min(1).max(MAX_PLAN_ROWS) });

/** The shares of a plan's rows add up to exactly 100%. */
function sharesWhole(rules: { rows: readonly PlanRow[] }, context: z.RefinementCtx) {
  const total = rules.rows.reduce((sum, row) => sum + row.shareBp, 0);
  if (total !== WHOLE_BP) context.addIssue({ code: "custom", path: ["rows"], message: "shares_not_whole" });
}

export const customRulesSchema = rowsShape.superRefine(sharesWhole);

/** A milestone plan is a custom plan with at least one stage row. */
export const milestoneRulesSchema = rowsShape.superRefine((rules, context) => {
  sharesWhole(rules, context);
  if (!rules.rows.some((row) => row.due.kind === "stage"))
    context.addIssue({ code: "custom", path: ["rows"], message: "needs_stage_row" });
});

/** A template's type and its rules, read together: the rules' shape depends on the type. */
export const planRulesSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("full_payment"), rules: fullPaymentRulesSchema }),
  z.object({ type: z.literal("down_payment_emi"), rules: downPaymentEmiRulesSchema }),
  z.object({ type: z.literal("milestone"), rules: milestoneRulesSchema }),
  z.object({ type: z.literal("custom"), rules: customRulesSchema }),
]);

export type PlanDefinition = z.infer<typeof planRulesSchema>;

/** The stages a template's rows name, each once, in row order. */
export function stagesOf(plan: PlanDefinition): string[] {
  if (plan.type !== "milestone" && plan.type !== "custom") return [];
  const ids = plan.rules.rows.flatMap((row) => (row.due.kind === "stage" ? [row.due.milestoneId] : []));
  return [...new Set(ids)];
}
