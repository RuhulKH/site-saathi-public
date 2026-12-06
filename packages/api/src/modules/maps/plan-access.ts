// The plan rule (spec 0009, AC-14). Pure: the callers read the caller's mode and the site's switch.

import { modeFor, type Mode, type Role } from "../../access/policy";

/** Which version a plan drawing belongs to: the site's published one, an archived one, or a draft's. */
export type PlanVersion = "current" | "archived" | "unpublished";

/**
 * Whether a caller who already holds `map.view` may see a version's plan drawing. `plan.view` holders
 * (the team) always see the published and archived ones; customers and brokers see only the published
 * one, and only while `site.show_plan` is on. A drawing never published is for `site.edit` holders,
 * whom the callers check on their own, so this refuses it.
 */
export function canSeePlan({
  planMode,
  showPlan,
  version,
}: {
  planMode: Mode;
  showPlan: boolean;
  version: PlanVersion;
}): boolean {
  if (version === "current") return planMode === "all" || showPlan;
  if (version === "archived") return planMode === "all";
  return false;
}

/**
 * The caller's mode for `plan.view` on the site, from the roles the procedure already resolved: the
 * super admin always has `all`.
 */
export function planModeOf(access: { isSuperAdmin: boolean; roles: readonly Role[] }): Mode {
  return access.isSuperAdmin ? "all" : modeFor(access.roles, "plan.view").mode;
}
