import type { PaymentPlanType } from "@site-saathi/api/modules/payments/rules";
import type { ScheduleFailure } from "@site-saathi/api/modules/payments/schedule";

/**
 * Message keys for the words of spec 0011's stored values. Every label goes through these typed maps of literal
 * keys, never a template string, so a missing word fails `check-types` (spec 0002, AC-5).
 */

/** A booking's status in words, under `schedule.booking`. */
export const BOOKING_STATUS_KEYS = {
  pending_approval: "bookingStatus.pending_approval",
  active: "bookingStatus.active",
  completed: "bookingStatus.completed",
  cancelled: "bookingStatus.cancelled",
  transferred: "bookingStatus.transferred",
} as const satisfies Record<"pending_approval" | "active" | "completed" | "cancelled" | "transferred", string>;

/** What a payment was for, under `schedule.booking.payments`. */
export const PAYMENT_PURPOSE_KEYS = {
  registration_fee: "purposes.registration_fee",
  token: "purposes.token",
  booking_amount: "purposes.booking_amount",
  installment: "purposes.installment",
  transfer_fee: "purposes.transfer_fee",
  late_fee: "purposes.late_fee",
  refund: "purposes.refund",
  other: "purposes.other",
} as const satisfies Record<
  "registration_fee" | "token" | "booking_amount" | "installment" | "transfer_fee" | "late_fee" | "refund" | "other",
  string
>;

/** A plan template's type, under `plans`. */
export const PLAN_TYPE_KEYS = {
  full_payment: "type.full_payment",
  down_payment_emi: "type.down_payment_emi",
  milestone: "type.milestone",
  custom: "type.custom",
} as const satisfies Record<PaymentPlanType, string>;

/** Why a plan does not apply to a plot (AC-3), under `plans.counter`. */
export const PLAN_NOT_APPLICABLE_KEYS = {
  payable_not_positive: "notApplicable.payable_not_positive",
  row_below_one_rupee: "notApplicable.row_below_one_rupee",
  needs_price_lines: "notApplicable.needs_price_lines",
} as const satisfies Record<ScheduleFailure, string>;
