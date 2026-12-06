import { ACTIONS, type Action, type Mode, type Role } from "@site-saathi/api/access/policy";

import type { AccessMe } from "./server-api";

const SUPER_ADMIN_ACTIONS = Object.fromEntries(ACTIONS.map((action) => [action, "all"])) as Record<Action, Mode>;

export type SiteActions = Partial<Record<Action, Mode>>;

/**
 * The caller's modes and roles on one site, from `access.me`. A super admin outside their own
 * memberships gets `all`. What the UI shows from these is a convenience; the server still decides.
 */
export function siteAccessOf(me: AccessMe, siteId: string): { actions: SiteActions; roles: Role[] } {
  const entry = me.sites.find((candidate) => candidate.id === siteId);
  return {
    actions: entry?.actions ?? (me.isSuperAdmin ? SUPER_ADMIN_ACTIONS : {}),
    roles: entry?.roles ?? [],
  };
}

/**
 * Who is looking at the board, for the plot panel's actions (spec 0005, "Screens"): staff and
 * builder admins hold and book for buyers; a broker holds their own allocated plots for buyers (spec 0015);
 * a customer holds for themselves; everyone else (land owner, accountant) sees statuses only.
 */
export type BoardViewer = "staff" | "broker" | "customer" | "readonly";

export function boardViewerOf({ actions, roles }: { actions: SiteActions; roles: readonly Role[] }): BoardViewer {
  if (actions["plot.hold"] === "all") return "staff";
  if (roles.includes("broker") && actions["plot.hold"] === "own") return "broker";
  if (roles.includes("customer") && actions["plot.select"] === "own") return "customer";
  return "readonly";
}
