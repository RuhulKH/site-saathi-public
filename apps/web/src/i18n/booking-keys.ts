import type { BookingErrorReason } from "@site-saathi/api/modules/bookings/errors";
import type { StaffReleaseReason } from "@site-saathi/api/modules/bookings/rules";
import type { BoardPlot } from "@site-saathi/api/modules/plots/service";
import type { useTranslations } from "next-intl";

type Facing = NonNullable<BoardPlot["facing"]>;

/**
 * Message keys for holds and bookings (namespace `booking`, spec 0005): typed maps of literal keys,
 * never template strings, so a missing word fails `check-types`.
 */
type BookingKey = Parameters<ReturnType<typeof useTranslations<"booking">>>[0];

/** A refused call's reason, in words. */
export const BOOKING_ERROR_MESSAGE_KEYS = {
  no_customer_profile: "errors.noCustomerProfile",
  site_not_open: "errors.siteNotOpen",
  rate_limited: "errors.rateLimited",
  client_ref_reused: "errors.clientRefReused",
  release_reason_required: "errors.releaseReasonRequired",
  buyer_required: "errors.buyerRequired",
  buyer_not_allowed: "errors.buyerNotAllowed",
  not_a_token: "errors.notAToken",
  refund_not_allowed: "errors.refundNotAllowed",
} as const satisfies Record<BookingErrorReason, BookingKey>;

export const FACING_MESSAGE_KEYS = {
  n: "facing.n",
  ne: "facing.ne",
  e: "facing.e",
  se: "facing.se",
  s: "facing.s",
  sw: "facing.sw",
  w: "facing.w",
  nw: "facing.nw",
} as const satisfies Record<Facing, BookingKey>;

/** The reasons staff choose from when they release a hold (AC-9). */
export const RELEASE_REASON_MESSAGE_KEYS = {
  buyer_changed_mind: "release.reasons.buyerChangedMind",
  no_cash: "release.reasons.noCash",
  entered_by_mistake: "release.reasons.enteredByMistake",
  other: "release.reasons.other",
} as const satisfies Record<StaffReleaseReason, BookingKey>;
