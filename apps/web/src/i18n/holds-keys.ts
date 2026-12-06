import type { DueRefund } from "@site-saathi/api/modules/refunds/list";
import type { NotRefundDueReason } from "@site-saathi/api/modules/refunds/record";
import type { useTranslations } from "next-intl";

/**
 * Message keys for tokens and refunds (spec 0016): typed maps of literal keys, never template strings, so a missing
 * word fails `check-types`.
 */
type BookingKey = Parameters<ReturnType<typeof useTranslations<"booking">>>[0];
type CounterKey = Parameters<ReturnType<typeof useTranslations<"counter">>>[0];

/** How a Refund due token's hold was released (AC-8); an expired one says Expired instead. */
export const RELEASED_REASON_MESSAGE_KEYS = {
  buyer_changed_mind: "release.reasons.buyerChangedMind",
  no_cash: "release.reasons.noCash",
  entered_by_mistake: "release.reasons.enteredByMistake",
  other: "release.reasons.other",
  released_by_customer: "release.reasons.releasedByCustomer",
} as const satisfies Record<Exclude<DueRefund["endedAs"], "expired">, BookingKey>;

/** Why a token is not due a refund (AC-9). */
export const NOT_REFUND_DUE_MESSAGE_KEYS = {
  hold_active: "refunds.notDue.holdActive",
  applied: "refunds.notDue.applied",
  refunded: "refunds.notDue.refunded",
} as const satisfies Record<NotRefundDueReason, CounterKey>;
