import type { PaymentPlanType } from "@site-saathi/api/modules/payments/rules";
import type { ScheduleFailure } from "@site-saathi/api/modules/payments/schedule";

/**
 * Message keys for the Payment plans page (spec 0011, AC-1, AC-2). Words for stored values go through these typed
 * maps of literal keys, never a template string, so a missing word fails `check-types` (spec 0002, AC-5).
 */

/** What each plan type means, under `plans`, beside its radio in the editor. */
export const PLAN_TYPE_HINT_KEYS = {
  full_payment: "editor.typeHints.full_payment",
  down_payment_emi: "editor.typeHints.down_payment_emi",
  milestone: "editor.typeHints.milestone",
  custom: "editor.typeHints.custom",
} as const satisfies Record<PaymentPlanType, string>;

/** Why the editor's sample schedule cannot show a plan, under `plans.sample`. */
export const SAMPLE_NOT_APPLICABLE_KEYS = {
  payable_not_positive: "notApplicable.payable_not_positive",
  row_below_one_rupee: "notApplicable.row_below_one_rupee",
  needs_price_lines: "notApplicable.needs_price_lines",
} as const satisfies Record<ScheduleFailure, string>;
