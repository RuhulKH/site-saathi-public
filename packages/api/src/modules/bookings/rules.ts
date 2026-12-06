// Slice 1 limits for holds and bookings (spec 0005). No server dependencies: the web app imports
// this file too. #18, #22, and #23 replace the hold cap and the rate limit with launch rules.

/** A customer holds at most this many plots per site at a time; staff holds for them count too (AC-3). */
export const MAX_ACTIVE_HOLDS_PER_CUSTOMER = 1;

/** Claims and releases a user acting in mode `own` may make per minute (AC-16). Staff are not limited. */
export const HOLD_ACTIONS_PER_MINUTE = 10;

/** ₹1,000 crore in paise: a typo guard on the hand entered total price, not a business rule. */
export const MAX_TOTAL_PAISE = 1_000_000_000_000n;

/** The status board loads every plot at once; a site with more is a data problem, not a layout one. */
export const BOARD_PLOT_CAP = 2000;

/** Site statuses that take claims, staff holds, and bookings (AC-14). Releases work in any status. */
export const OPEN_SITE_STATUSES = ["pre_launch", "launched"] as const;

/** The reasons staff choose from when they release a hold (AC-9). */
export const STAFF_RELEASE_REASONS = ["buyer_changed_mind", "no_cash", "entered_by_mistake", "other"] as const;

export type StaffReleaseReason = (typeof STAFF_RELEASE_REASONS)[number];

/** A plot's live booking is in one of these; at most one exists (spec 0003). The plot panel shows its sale price (spec 0010, AC-11). */
export const LIVE_BOOKING_STATUSES = ["pending_approval", "active", "completed"] as const;

/** Paging of the hold queue and the bookings list. */
export const LIST_DEFAULT_LIMIT = 50;
export const LIST_MAX_LIMIT = 100;

/** Longest note on a booking payment or a hold release. */
export const NOTE_MAX_LENGTH = 500;

// Spec 0016: hold lengths, tokens, and the broker cap. The site CHECKs in the plot_holds migration hold the same ranges.

/** A site's hold length in minutes: 5 minutes to 72 hours, 2 hours by default (AC-11). */
export const HOLD_MINUTES_RANGE = { min: 5, max: 72 * 60, default: 2 * 60 } as const;

/** A site's hold length with a token: 30 minutes to 30 days, 48 hours by default, never shorter than the hold length. */
export const TOKEN_HOLD_MINUTES_RANGE = { min: 30, max: 30 * 24 * 60, default: 48 * 60 } as const;

/** How many active holds credited to a broker their own new hold may join: 1 to 100, 5 by default (AC-12). */
export const BROKER_HOLD_CAP_RANGE = { min: 1, max: 100, default: 5 } as const;

/** A site's token in paise: whole rupees from ₹1 up to the booking total's typo guard. */
export const TOKEN_PAISE_RANGE = { min: 100n, max: MAX_TOTAL_PAISE } as const;

/** Under this many minutes left, a hold's time left adds "Expiring soon" (AC-13). */
export const EXPIRING_SOON_MINUTES = 15;

/** The minute sweep ends at most this many past due holds per run, earliest first (AC-2). */
export const SWEEP_EXPIRE_BATCH = 500;

/** The minute sweep arms the expiry job of every active hold due within this many minutes (AC-2). */
export const SWEEP_ARM_AHEAD_MINUTES = 2;
