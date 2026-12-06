import type { Database } from "@site-saathi/db";

import type { AccessProfile, AccessSource, SiteMeta, TenantMeta } from "../access/source";

/** Fixed version 4 uuids, so `z.uuid()` and the route id checks accept them. */
const uuid = (n: number) => `10000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

export const IDS = {
  t1: uuid(0x01),
  t2: uuid(0x02),
  siteA: uuid(0x11),
  siteB: uuid(0x12),
  siteC: uuid(0x13),
  siteGone: uuid(0x14),
  admin1: uuid(0x21),
  admin2: uuid(0x22),
  staffA: uuid(0x23),
  multi: uuid(0x24),
  staffAndCustomer: uuid(0x25),
  brokerAndCustomer: uuid(0x26),
  superAdmin: uuid(0x27),
  superMember: uuid(0x28),
  tenantAccountant: uuid(0x29),
  nobody: uuid(0x2a),
  unknown: uuid(0x99),
} as const;

type Profile = Omit<AccessProfile, "userId">;

/**
 * The same shape as `createAccessWorld` (access-world.ts), held in memory for tests that need no
 * Postgres. Tenant T1 has sites A, B, and a soft deleted one; T2 has site C. Change the maps to
 * suspend a tenant or move a role; the source reads them on every call.
 */
export function memoryAccessWorld() {
  const tenants: Record<string, TenantMeta> = {
    [IDS.t1]: { status: "active", name: "Sample Builder" },
    [IDS.t2]: { status: "active", name: "Other Builder" },
  };
  const sites: Record<string, SiteMeta> = {
    [IDS.siteA]: { tenantId: IDS.t1, deleted: false, name: "Site A" },
    [IDS.siteB]: { tenantId: IDS.t1, deleted: false, name: "Site B" },
    [IDS.siteGone]: { tenantId: IDS.t1, deleted: true, name: "Gone" },
    [IDS.siteC]: { tenantId: IDS.t2, deleted: false, name: "Site C" },
  };
  const onA = (...roles: AccessProfile["sites"][string]["roles"]) => ({ tenantId: IDS.t1, roles });
  const profiles: Record<string, Profile> = {
    [IDS.admin1]: { isSuperAdmin: false, tenants: { [IDS.t1]: ["builder_admin"] }, sites: {} },
    [IDS.admin2]: { isSuperAdmin: false, tenants: { [IDS.t2]: ["builder_admin"] }, sites: {} },
    [IDS.staffA]: { isSuperAdmin: false, tenants: {}, sites: { [IDS.siteA]: onA("site_staff") } },
    [IDS.multi]: {
      isSuperAdmin: false,
      tenants: {},
      sites: { [IDS.siteA]: onA("broker"), [IDS.siteC]: { tenantId: IDS.t2, roles: ["customer"] } },
    },
    [IDS.staffAndCustomer]: { isSuperAdmin: false, tenants: {}, sites: { [IDS.siteA]: onA("site_staff", "customer") } },
    [IDS.brokerAndCustomer]: { isSuperAdmin: false, tenants: {}, sites: { [IDS.siteA]: onA("broker", "customer") } },
    [IDS.superAdmin]: { isSuperAdmin: true, tenants: {}, sites: {} },
    [IDS.superMember]: { isSuperAdmin: true, tenants: {}, sites: { [IDS.siteA]: onA("site_staff") } },
    // A tenant accountant left over from before spec 0004; the policy map never counts it.
    [IDS.tenantAccountant]: { isSuperAdmin: false, tenants: { [IDS.t1]: ["accountant"] }, sites: {} },
  };

  const source: AccessSource = {
    async profile(userId) {
      const profile = profiles[userId] ?? { isSuperAdmin: false, tenants: {}, sites: {} };
      return { userId, ...structuredClone(profile) };
    },
    async site(siteId) {
      return sites[siteId] ?? null;
    },
    async tenant(tenantId) {
      return tenants[tenantId] ?? null;
    },
  };

  return { tenants, sites, profiles, source };
}

/**
 * A stand in for the Prisma client: enough for the procedure builders to build a scoped client,
 * which these tests never query.
 */
export const NO_DATABASE = { $extends: () => NO_DATABASE } as unknown as Database;
