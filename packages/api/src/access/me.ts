import type { SiteStatus, TenantStatus } from "@site-saathi/db";

import { ACTIONS, modeFor, POLICY, type Action, type Mode, type Role, type SiteAction } from "./policy";
import {
  effectiveSiteRoles,
  effectiveTenantRoles,
  siteGrant,
  type AccessResolver,
  type CallerSession,
} from "./resolver";

export type AccessMe = {
  isSuperAdmin: boolean;
  tenants: { id: string; name: string; status: TenantStatus; roles: Role[] }[];
  sites: {
    id: string;
    name: string;
    tenantId: string;
    /** Spec 0012: the switcher lists Closed sites last. */
    status: SiteStatus;
    roles: Role[];
    actions: Record<Action, Mode>;
  }[];
};

/**
 * Every action's mode on one site, from the same modeFor the server enforces with: site actions
 * with suspension applied, tenant actions from the tenant roles, platform actions for the super admin.
 */
export function siteActions({
  isSuperAdmin,
  siteRoles,
  tenantRoles,
  suspended,
}: {
  isSuperAdmin: boolean;
  siteRoles: Role[];
  tenantRoles: Role[];
  suspended: boolean;
}): Record<Action, Mode> {
  const actions = {} as Record<Action, Mode>;
  for (const action of ACTIONS) {
    if (isSuperAdmin) {
      actions[action] = "all";
      continue;
    }
    const scope = POLICY[action].scope;
    actions[action] =
      scope === "site"
        ? siteGrant(siteRoles, action as SiteAction, suspended).mode
        : scope === "tenant" && !suspended
          ? modeFor(tenantRoles, action).mode
          : "none";
  }
  return actions;
}

/**
 * `access.me` (AC-19): the caller's tenants and live sites (memberships plus a builder admin's
 * implicit sites, suspended tenants included), each site with its allowed actions. A super admin sees
 * only their own memberships here; the picker lists every site through `sites.listAll`.
 */
export async function describeAccess(resolver: AccessResolver, session: CallerSession | null): Promise<AccessMe> {
  const { caller, profile } = await resolver.profile(session);
  const db = resolver.unscopedDb;

  const adminTenantIds = Object.keys(profile.tenants).filter((id) => profile.tenants[id]?.includes("builder_admin"));
  const memberSiteIds = Object.keys(profile.sites);
  // Every tenant the caller could be shown, known from the profile alone, so both reads run together:
  // their tenant roles, and the tenants of their site memberships (a builder admin's sites are in theirs).
  const candidateTenantIds = [
    ...new Set([...Object.keys(profile.tenants), ...Object.values(profile.sites).map((site) => site.tenantId)]),
  ];
  const [sites, candidateTenants] = await Promise.all([
    adminTenantIds.length + memberSiteIds.length === 0
      ? []
      : db.site.findMany({
          // The soft delete filter (spec 0003) keeps live sites only.
          where: { OR: [{ id: { in: memberSiteIds } }, { tenantId: { in: adminTenantIds } }] },
          select: { id: true, name: true, tenantId: true, status: true },
          orderBy: [{ name: "asc" }, { id: "asc" }],
        }),
    candidateTenantIds.length === 0
      ? []
      : db.tenant.findMany({
          where: { id: { in: candidateTenantIds } },
          select: { id: true, name: true, status: true },
          orderBy: [{ name: "asc" }, { id: "asc" }],
        }),
  ]);

  // A membership on a site that is gone leaves its tenant with nothing to show.
  const shown = new Set([...Object.keys(profile.tenants), ...sites.map((site) => site.tenantId)]);
  const tenants = candidateTenants.filter((tenant) => shown.has(tenant.id));
  const statusOf = new Map(tenants.map((tenant) => [tenant.id, tenant.status]));

  return {
    isSuperAdmin: caller.isSuperAdmin,
    tenants: tenants.map((tenant) => ({ ...tenant, roles: effectiveTenantRoles(profile, tenant.id) })),
    sites: sites.map((site) => {
      const siteRoles = effectiveSiteRoles(profile, site.id, site.tenantId);
      return {
        ...site,
        roles: siteRoles,
        actions: siteActions({
          isSuperAdmin: caller.isSuperAdmin,
          siteRoles,
          tenantRoles: effectiveTenantRoles(profile, site.tenantId),
          suspended: statusOf.get(site.tenantId) === "suspended",
        }),
      };
    }),
  };
}
