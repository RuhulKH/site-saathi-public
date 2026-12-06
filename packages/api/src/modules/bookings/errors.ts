// No server dependencies: the web app maps these reason codes to messages.

/**
 * Stable reason codes for a refused hold or booking call (spec 0005). Expected business results
 * (`just_taken`, `hold_limit`, ...) are not errors: they come back as the procedure's `outcome`.
 */
export const BOOKING_ERROR_CODES = {
  /** The caller has no customer row on this builder (claims always act for the caller's own row). */
  no_customer_profile: "PRECONDITION_FAILED",
  /** The site is not `pre_launch` or `launched` (AC-14). */
  site_not_open: "PRECONDITION_FAILED",
  /** More than the per minute hold actions in mode `own` (AC-16). */
  rate_limited: "TOO_MANY_REQUESTS",
  /** The `clientRef` already paid for something on another site of the builder (AC-7). */
  client_ref_reused: "BAD_REQUEST",
  /** Staff release a hold only with a reason from the list (AC-9). */
  release_reason_required: "BAD_REQUEST",
  /** Spec 0014, AC-6: staff and brokers send a reserved plot request for a buyer they name. */
  buyer_required: "BAD_REQUEST",
  /** Spec 0014, AC-6: a customer sends one only for their own buyer row, so names no buyer. */
  buyer_not_allowed: "BAD_REQUEST",
  /** Spec 0016, AC-9: a refund names a payment that is not a token. */
  not_a_token: "BAD_REQUEST",
  /** Spec 0016, AC-7: Refund now on a hold with no token, or from its buyer or broker. */
  refund_not_allowed: "BAD_REQUEST",
} as const;

export type BookingErrorReason = keyof typeof BOOKING_ERROR_CODES;

export const BOOKING_ERROR_REASONS = Object.keys(BOOKING_ERROR_CODES) as BookingErrorReason[];

/** A refused hold or booking call. The tRPC boundary turns it into its code with `data.reason`. */
export class BookingError extends Error {
  readonly code: (typeof BOOKING_ERROR_CODES)[BookingErrorReason];

  constructor(readonly reason: BookingErrorReason) {
    super(`${BOOKING_ERROR_CODES[reason]}: ${reason}`);
    this.name = "BookingError";
    this.code = BOOKING_ERROR_CODES[reason];
  }
}
