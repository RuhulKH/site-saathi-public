import type { Database, SiteRole, TenantRole, TenantStatus } from "@site-saathi/db";

/** Everything the resolver knows about one user's roles, from live memberships (spec 0004). */
export type AccessProfile = {
  userId: string;
  isSuperAdmin: boolean;
  tenants: Record<string, TenantRole[]>;
  sites: Record<string, { tenantId: string; roles: SiteRole[] }>;
};

export type SiteMeta = { tenantId: string; deleted: boolean; name: string };

export type TenantMeta = { status: TenantStatus; name: string };

/** Where access checks read from: Postgres directly, or the Valkey cache in front of it (cache.ts). */
export type AccessSource = {
  profile(userId: string): Promise<AccessProfile>;
  /** Soft deleted sites included, so the resolver can tell NOT_FOUND from a live site. */
  site(siteId: string): Promise<SiteMeta | null>;
  tenant(tenantId: string): Promise<TenantMeta | null>;
  /** A view for one access check, so the cache reads its epoch once and shares it across the check's lookups. */
  forCheck?(): AccessSource;
};

/** Reads straight from Postgres through the unscoped client. */
export function postgresAccessSource(db: Database): AccessSource {
  return {
    async profile(userId) {
      const [user, tenantMembers, siteMembers] = await Promise.all([
        db.user.findUnique({ where: { id: userId }, select: { isSuperAdmin: true } }),
        // The soft delete filter (spec 0003) keeps only live memberships.
        db.tenantMember.findMany({ where: { userId }, select: { tenantId: true, role: true } }),
        db.siteMember.findMany({ where: { userId }, select: { tenantId: true, siteId: true, role: true } }),
      ]);

      const tenants: AccessProfile["tenants"] = {};
      for (const member of tenantMembers) {
        (tenants[member.tenantId] ??= []).push(member.role);
      }
      const sites: AccessProfile["sites"] = {};
      for (const member of siteMembers) {
        (sites[member.siteId] ??= { tenantId: member.tenantId, roles: [] }).roles.push(member.role);
      }
      return { userId, isSuperAdmin: user?.isSuperAdmin ?? false, tenants, sites };
    },

    async site(siteId) {
      // Raw SQL, because the soft delete filter would hide a deleted site and turn a 404 into a miss.
      const [row] = await db.$queryRaw<{ tenant_id: string; name: string; deleted: boolean }[]>`
        SELECT tenant_id::text AS tenant_id, name, deleted_at IS NOT NULL AS deleted
        FROM site WHERE id = ${siteId}::uuid`;
      return row ? { tenantId: row.tenant_id, name: row.name, deleted: row.deleted } : null;
    },

    async tenant(tenantId) {
      return db.tenant.findUnique({ where: { id: tenantId }, select: { status: true, name: true } });
    },
  };
}
