import type { Database } from "@site-saathi/db";

import { forbidden, notFound, unauthorized, withIds } from "./errors";
import {
  modeFor,
  type Grant,
  type Mode,
  type OwnRule,
  type PlatformAction,
  type Role,
  type SiteAction,
  type TenantAction,
} from "./policy";
import type { AccessProfile, AccessSource } from "./source";

/** The parts of a Better Auth session the access checks use. */
export type CallerSession = {
  user: { id: string };
  session: { id: string; expiresAt: Date };
};

type Caller = {
  userId: string;
  sessionId: string;
  sessionExpiresAt: Date;
  isSuperAdmin: boolean;
};

export type SiteAccess = Caller & {
  scope: "site";
  tenantId: string;
  siteId: string;
  roles: Role[];
  action: SiteAction;
  mode: Exclude<Mode, "none">;
  ownRules: readonly OwnRule[];
  /** Customer reads narrowed to customers with a booking or payment on the site (AC-11). */
  siteCustomersOnly: boolean;
  /** A super admin acting in a tenant where they hold no membership; the request log records it (AC-12). */
  superAdminOutside: boolean;
};

export type TenantAccess = Caller & {
  scope: "tenant";
  tenantId: string;
  roles: Role[];
  action: TenantAction;
  mode: Exclude<Mode, "none">;
  ownRules: readonly OwnRule[];
  superAdminOutside: boolean;
};

export type PlatformAccess = Caller & {
  scope: "platform";
  action: PlatformAction;
};

/** While a tenant is suspended, only a customer's own reads go through (AC-13). */
export const SUSPENDED_CUSTOMER_READS: ReadonlySet<SiteAction> = new Set([
  "booking.view",
  "payment.view",
  "customer.view",
  "document.view",
]);

const NO_GRANT: Grant = { mode: "none", ownRules: [] };

/** Site memberships on the site, plus an implicit builder admin from the site's tenant. */
export function effectiveSiteRoles(profile: AccessProfile, siteId: string, tenantId: string): Role[] {
  const roles: Role[] = [...(profile.sites[siteId]?.roles ?? [])];
  if (profile.tenants[tenantId]?.includes("builder_admin")) roles.unshift("builder_admin");
  return roles;
}

/** Tenant level roles the policy map knows (the retired tenant accountant never counts). */
export function effectiveTenantRoles(profile: AccessProfile, tenantId: string): Role[] {
  return (profile.tenants[tenantId] ?? []).filter((role): role is "builder_admin" => role === "builder_admin");
}

/** The grant on a site with suspension applied. The super admin is handled by the caller. */
export function siteGrant(roles: readonly Role[], action: SiteAction, suspended: boolean): Grant {
  if (!suspended) return modeFor(roles, action);
  if (!roles.includes("customer") || !SUSPENDED_CUSTOMER_READS.has(action)) return NO_GRANT;
  const grant = modeFor(["customer"], action);
  return grant.mode === "own" ? grant : NO_GRANT;
}

/**
 * Whether the caller holds any tenant or site membership in this builder: the one definition both
 * super admin outside access and an outsider's denial (spec 0006, AC-8) use.
 */
export function holdsMembershipIn(profile: AccessProfile, tenantId: string) {
  return tenantId in profile.tenants || Object.values(profile.sites).some((site) => site.tenantId === tenantId);
}

/**
 * Resolves who the caller is, which tenant and site they act in, and what one action allows there
 * (spec 0004, "Access resolution"). Throws AccessError on any failure; never trusts a role from the client.
 */
export function createAccessResolver({
  db,
  source,
  accessChanged = async () => {},
}: {
  db: Database;
  source: AccessSource;
  /**
   * Spec 0018: forget one user's cached access at once (the access cache's `bumpVersion`), after a call gave them a
   * role. The database's `access_changed` notice does the same a moment later.
   */
  accessChanged?: (userId: string) => Promise<void>;
}) {
  /** One check's lookups: through the cache, they share one epoch read. */
  const lookupsForCheck = () => source.forCheck?.() ?? source;

  async function caller(
    session: CallerSession | null,
    lookups: AccessSource = lookupsForCheck(),
  ): Promise<{ caller: Caller; profile: AccessProfile }> {
    if (!session) throw unauthorized();
    const profile = await lookups.profile(session.user.id);
    return {
      profile,
      caller: {
        userId: session.user.id,
        sessionId: session.session.id,
        sessionExpiresAt: new Date(session.session.expiresAt),
        isSuperAdmin: profile.isSuperAdmin,
      },
    };
  }

  return {
    /** The unscoped client. Only code in packages/api/src/access and superAdminProcedure use it. */
    unscopedDb: db,
    source,
    accessChanged,

    async site(
      session: CallerSession | null,
      siteId: string,
      action: SiteAction,
      { allowRequest = false }: { allowRequest?: boolean } = {},
    ): Promise<SiteAccess> {
      if (!session) throw unauthorized();
      const lookups = lookupsForCheck();
      // The profile and the site load together; the tenant waits for the site's tenant id.
      const [{ caller: who, profile }, site] = await Promise.all([caller(session, lookups), lookups.site(siteId)]);
      const ids = { userId: who.userId, siteId, action };

      if (!site || site.deleted) throw notFound();
      const tenantId = site.tenantId;
      const roles = effectiveSiteRoles(profile, siteId, tenantId);

      if (who.isSuperAdmin) {
        return {
          ...who,
          scope: "site",
          tenantId,
          siteId,
          roles,
          action,
          mode: "all",
          ownRules: [],
          siteCustomersOnly: false,
          superAdminOutside: !holdsMembershipIn(profile, tenantId),
        };
      }

      // Someone with no role here learns nothing more, suspended tenant or not.
      if (roles.length === 0) {
        throw withIds(forbidden("no_role_on_site"), {
          ...ids,
          tenantId,
          outside: !holdsMembershipIn(profile, tenantId),
        });
      }

      const tenant = await lookups.tenant(tenantId);
      if (!tenant) throw notFound();
      const suspended = tenant.status === "suspended";
      const grant = siteGrant(roles, action, suspended);
      if (grant.mode === "none") {
        throw withIds(forbidden(suspended ? "tenant_suspended" : "no_permission"), { ...ids, tenantId });
      }
      if (grant.mode === "request" && !allowRequest) {
        throw withIds(forbidden("no_permission"), { ...ids, tenantId });
      }

      // In a suspended tenant only the customer role counts.
      const acting: Role[] = suspended ? ["customer"] : roles;
      return {
        ...who,
        scope: "site",
        tenantId,
        siteId,
        roles: acting,
        action,
        mode: grant.mode,
        ownRules: grant.ownRules,
        siteCustomersOnly: !acting.includes("builder_admin"),
        superAdminOutside: false,
      };
    },

    async tenant(session: CallerSession | null, tenantId: string, action: TenantAction): Promise<TenantAccess> {
      if (!session) throw unauthorized();
      const lookups = lookupsForCheck();
      const [{ caller: who, profile }, tenant] = await Promise.all([
        caller(session, lookups),
        lookups.tenant(tenantId),
      ]);
      const ids = { userId: who.userId, tenantId, action };

      if (!tenant) throw notFound();
      const roles = effectiveTenantRoles(profile, tenantId);

      if (who.isSuperAdmin) {
        return {
          ...who,
          scope: "tenant",
          tenantId,
          roles,
          action,
          mode: "all",
          ownRules: [],
          superAdminOutside: !holdsMembershipIn(profile, tenantId),
        };
      }
      if (roles.length === 0) {
        throw withIds(forbidden("no_role_on_tenant"), { ...ids, outside: !holdsMembershipIn(profile, tenantId) });
      }
      if (tenant.status === "suspended") throw withIds(forbidden("tenant_suspended"), ids);

      const grant = modeFor(roles, action);
      if (grant.mode === "none" || grant.mode === "request") throw withIds(forbidden("no_permission"), ids);
      return {
        ...who,
        scope: "tenant",
        tenantId,
        roles,
        action,
        mode: grant.mode,
        ownRules: grant.ownRules,
        superAdminOutside: false,
      };
    },

    async platform(session: CallerSession | null, action: PlatformAction): Promise<PlatformAccess> {
      const { caller: who } = await caller(session);
      if (!who.isSuperAdmin) throw withIds(forbidden("no_permission"), { userId: who.userId, action });
      return { ...who, scope: "platform", action };
    },

    /** The caller's profile, for `access.me`. */
    async profile(session: CallerSession | null) {
      return caller(session);
    },
  };
}

export type AccessResolver = ReturnType<typeof createAccessResolver>;
