// No server dependencies: the web app maps these reason codes to messages.

/** Stable reason codes for a refused site or map call (spec 0007, API surface). */
export const MAP_ERROR_CODES = {
  /** The builder already used this code, on a live or a deleted site (AC-1). */
  site_code_taken: "CONFLICT",
  /** Every slug suffix collided with a live site; the name needs changing. */
  slug_unavailable: "INTERNAL_SERVER_ERROR",
  /** The site already has a draft version (one at a time). */
  draft_exists: "CONFLICT",
  /** Edit map from the published version, on a site with none. */
  no_published_map: "BAD_REQUEST",
  /** The upload is not a layout plan of this site. */
  file_not_plan: "BAD_REQUEST",
  /** The version is no longer a draft (published or discarded meanwhile). */
  not_draft: "CONFLICT",
  /** The plan is still being prepared, or its preparation failed. */
  not_ready: "CONFLICT",
  /** Another admin holds the draft's edit lock; `detail` names them and when they were last active. */
  locked_by_other: "CONFLICT",
  /** The caller's lock token no longer holds the lock (a takeover, or the same admin in another tab). */
  lock_lost: "CONFLICT",
  /** The save was built on an older revision than the stored one. */
  stale_revision: "CONFLICT",
  /** The document failed the schema; `detail.issues` lists where. */
  invalid_doc: "BAD_REQUEST",
  /** The document is over 2 MB. */
  doc_too_large: "BAD_REQUEST",
  /** A plot was held or booked after the editor's checks; `detail` names it (AC-15). */
  plot_changed: "CONFLICT",
  /** The server's rerun found errors or warnings without a reason; `detail` lists them. */
  checks_failed: "PRECONDITION_FAILED",
  /** A setup write on a Closed site (spec 0012, AC-14). */
  site_closed: "PRECONDITION_FAILED",
  /** An approvals save gave an existing row another kind (spec 0012, API surface). */
  approval_kind_changed: "BAD_REQUEST",
} as const;

export type MapErrorReason = keyof typeof MAP_ERROR_CODES;

export const MAP_ERROR_REASONS = Object.keys(MAP_ERROR_CODES) as MapErrorReason[];

export type MapErrorDetail =
  | { holderName: string; seenAt: string }
  | { number: string; status: string }
  | { errors: unknown[]; unacknowledged: unknown[] }
  | { issues: { path: string; message: string }[] }
  | { bytes: number };

/** A refused site or map call. The tRPC boundary turns it into its code with `data.reason` and `data.detail`. */
export class MapError extends Error {
  readonly code: (typeof MAP_ERROR_CODES)[MapErrorReason];

  constructor(
    readonly reason: MapErrorReason,
    readonly detail: MapErrorDetail | null = null,
  ) {
    super(`${MAP_ERROR_CODES[reason]}: ${reason}`);
    this.name = "MapError";
    this.code = MAP_ERROR_CODES[reason];
  }
}
