import type { Role } from "@site-saathi/api/access/policy";
import type { Route } from "next";

import { siteHref } from "@/components/shell/nav-config";

/**
 * A site's first screen (spec 0009, AC-17): Plots, which opens on the Map, for someone whose only
 * roles there are customer, broker, or both; the Dashboard for everyone else, including someone with
 * no role on the site (the super admin).
 */
export function siteStartOf(roles: readonly Role[]): "plots" | "dashboard" {
  return roles.length > 0 && roles.every((role) => role === "customer" || role === "broker") ? "plots" : "dashboard";
}

/**
 * Where a signed in user starts (AC-19): their only site's first screen, the picker when they have
 * several (the super admin always), or the "no access yet" page.
 */
export function landingPath(me: {
  isSuperAdmin: boolean;
  sites: readonly { id: string; roles: readonly Role[] }[];
}): Route {
  if (me.isSuperAdmin || me.sites.length > 1) return "/sites";
  const [only] = me.sites;
  return only ? siteHref(only.id, siteStartOf(only.roles)) : "/no-access";
}
