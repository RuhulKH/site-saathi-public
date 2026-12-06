// Reserved plot requests (spec 0014). No server dependencies: the web app imports this file too, so the plot panel
// and the Requests screen show the same limits and decide buttons the server enforces.

/** Must match the `RequestStatus` enum in packages/db (rules.test.ts compares them). Every status but open is final. */
export const REQUEST_STATUSES = ["open", "approved", "rejected", "withdrawn"] as const;

export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/** Must match the `RequestCloseReason` enum in packages/db: why the system closed an open request (AC-12). */
export const REQUEST_CLOSE_REASONS = ["another_approved", "plot_changed"] as const;

export type RequestCloseReason = (typeof REQUEST_CLOSE_REASONS)[number];

/** The Requests screen's two views (AC-9): Open, oldest first; Decided (every final status), newest first. */
export const REQUEST_VIEWS = ["open", "decided"] as const;

export type RequestView = (typeof REQUEST_VIEWS)[number];

/** A buyer has at most this many open requests on one site (AC-7). */
export const MAX_OPEN_REQUESTS_PER_BUYER = 3;

/** Longest note on a request, and on a decision (`request_note_length`, `request_decision_note_length`). */
export const REQUEST_NOTE_MAX_LENGTH = 500;

/** A rejection's reason is 5 to 500 characters (AC-12, `request_reject_reason`). */
export const REJECT_REASON_MIN_LENGTH = 5;

/** Requests per page on the Requests screen (AC-9). */
export const REQUESTS_PAGE_SIZE = 50;

/** Who may decide a request, as far as the request itself says (AC-8, AC-14). */
export type DecideFacts = {
  /** The caller. */
  userId: string;
  /** A builder admin or the super admin decides any request on the site. */
  isAdmin: boolean;
  /** The caller's live `site_owner` row on the site with "Can approve reserved plot requests" on, if any. */
  approvingOwnerId: string | null;
  request: { requestedBy: string; buyerUserId: string | null; siteOwnerId: string | null };
};

/** Nobody decides a request they sent, or one for their own buyer row, builder admins included (AC-14). */
export function isOwnRequest(facts: {
  userId: string;
  request: Pick<DecideFacts["request"], "requestedBy" | "buyerUserId">;
}): boolean {
  return facts.request.requestedBy === facts.userId || facts.request.buyerUserId === facts.userId;
}

/**
 * Whether the caller may decide the request (AC-8, AC-14): a builder admin may decide any; a land owner with the
 * switch on may decide one routed to any owner (no `siteOwnerId`) or to their own row; never their own request.
 */
export function canDecide(facts: DecideFacts): boolean {
  if (isOwnRequest(facts)) return false;
  if (facts.isAdmin) return true;
  if (!facts.approvingOwnerId) return false;
  return facts.request.siteOwnerId === null || facts.request.siteOwnerId === facts.approvingOwnerId;
}
