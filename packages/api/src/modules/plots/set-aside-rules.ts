// Setting plots aside (spec 0014). No server dependencies: the web app imports this file too, so the Set aside
// dialog, Select mode, and `plots.setAside` plan and count the same changes; only the server's plan is written.

/** Must match the `ReservedReason` enum in packages/db (set-aside-rules.test.ts compares them). */
export const RESERVED_REASONS = ["vip", "future_price_hike", "legal", "other"] as const;

export type ReservedReason = (typeof RESERVED_REASONS)[number];

/** What an admin sets a plot aside as (AC-1). */
export const SET_ASIDE_STATUSES = ["reserved", "owner_share", "not_for_sale"] as const;

export type SetAsideStatus = (typeof SET_ASIDE_STATUSES)[number];

/** Where a set aside save can take a plot: a set aside status, or back to Available (Make available). */
export type SetAsideTargetStatus = SetAsideStatus | "available";

/** The statuses a request is sent on and approved from, and the admin's direct hold and Book now take (AC-6, AC-15). */
export const REQUESTABLE_STATUSES = ["reserved", "owner_share"] as const;

export type RequestableStatus = (typeof REQUESTABLE_STATUSES)[number];

/** Longest note on a set aside plot (`plot_reserved_note_length`). */
export const SET_ASIDE_NOTE_MAX_LENGTH = 500;

/** Most plots one save takes (AC-3): the board's plot cap. */
export const SET_ASIDE_MAX_PLOTS = 2000;

/** What a save asks for. A Reserved plot with reason Other also needs a note (AC-1); the input schema checks it. */
export type SetAsideTarget =
  | { status: "reserved"; reason: ReservedReason; note?: string | null }
  | { status: "owner_share"; siteOwnerId: string; note?: string | null }
  | { status: "not_for_sale"; note?: string | null }
  | { status: "available" };

/** A plot's set aside fields: the status, reason, owner tag, and note (trimmed, an empty note counted as none). */
export type SetAsideFields = {
  status: string;
  reason: ReservedReason | null;
  siteOwnerId: string | null;
  note: string | null;
};

/** A note as it is stored and compared: trimmed, and empty means none (AC-3). */
export function noteOf(note: string | null | undefined): string | null {
  const trimmed = note?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

/** The fields a target writes. Available clears all three (AC-2). */
export function fieldsOf(target: SetAsideTarget): SetAsideFields {
  switch (target.status) {
    case "reserved":
      return { status: "reserved", reason: target.reason, siteOwnerId: null, note: noteOf(target.note) };
    case "owner_share":
      return { status: "owner_share", reason: null, siteOwnerId: target.siteOwnerId, note: noteOf(target.note) };
    case "not_for_sale":
      return { status: "not_for_sale", reason: null, siteOwnerId: null, note: noteOf(target.note) };
    case "available":
      return { status: "available", reason: null, siteOwnerId: null, note: null };
  }
}

/** Set aside works from Available or another set aside status; Make available only from a set aside status (AC-3). */
export function eligibleFrom(target: SetAsideTargetStatus): readonly string[] {
  return target === "available" ? SET_ASIDE_STATUSES : ["available", ...SET_ASIDE_STATUSES];
}

/** Reserved, Owner share, or Not for sale: a plot with set aside details (AC-2, AC-5). */
export function isSetAside(status: string): status is SetAsideStatus {
  return (SET_ASIDE_STATUSES as readonly string[]).includes(status);
}

export function isRequestable(status: string): status is RequestableStatus {
  return (REQUESTABLE_STATUSES as readonly string[]).includes(status);
}

/**
 * Whether moving a plot from `current` to `next` closes its open requests (AC-4): only a Reserved or Owner share
 * plot has any, and they close on a new status, or a new owner on Owner share. A new reason or note alone closes
 * nothing.
 */
export function closesRequests(current: SetAsideFields, next: SetAsideFields): boolean {
  if (!isRequestable(current.status)) return false;
  if (current.status !== next.status) return true;
  return next.status === "owner_share" && current.siteOwnerId !== next.siteOwnerId;
}

/** Why a plot the admin picked was left as it is (AC-2, AC-3). */
export type SkipReason = "not_eligible" | "unchanged" | "not_found";

/** A live plot of the site, as the save locked it. */
export type PlannedPlot = SetAsideFields & { id: string; number: string };

export type SetAsidePlan = {
  /** In the order the plots were given. `closes` marks the plots whose open requests close as `plot_changed`. */
  changes: { plotId: string; number: string; closes: boolean }[];
  skipped: { plotId: string; number: string | null; status: string | null; why: SkipReason }[];
};

/**
 * Splits the picked plots into changes and skips (AC-2, AC-3): an id with no live plot on the site is
 * `not_found`, a plot outside the target's eligible statuses is `not_eligible`, and a plot already exactly at the
 * target (status, reason, owner, and note) is `unchanged`. Pure: the server runs it over the rows it locked.
 */
export function planSetAside(
  plotIds: readonly string[],
  plots: readonly PlannedPlot[],
  target: SetAsideTarget,
): SetAsidePlan {
  const byId = new Map(plots.map((plot) => [plot.id, plot]));
  const next = fieldsOf(target);
  const eligible = eligibleFrom(target.status);
  const plan: SetAsidePlan = { changes: [], skipped: [] };
  for (const plotId of plotIds) {
    const plot = byId.get(plotId);
    if (!plot) {
      plan.skipped.push({ plotId, number: null, status: null, why: "not_found" });
      continue;
    }
    if (!eligible.includes(plot.status)) {
      plan.skipped.push({ plotId, number: plot.number, status: plot.status, why: "not_eligible" });
      continue;
    }
    const current: SetAsideFields = { ...plot, note: noteOf(plot.note) };
    if (
      current.status === next.status &&
      current.reason === next.reason &&
      current.siteOwnerId === next.siteOwnerId &&
      current.note === next.note
    ) {
      plan.skipped.push({ plotId, number: plot.number, status: plot.status, why: "unchanged" });
      continue;
    }
    plan.changes.push({ plotId, number: plot.number, closes: closesRequests(current, next) });
  }
  return plan;
}
