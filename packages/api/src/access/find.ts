import type {
  Booking,
  Customer,
  Database,
  Hold,
  Launch,
  LaunchRegistration,
  Payment,
  PaymentPlan,
  Plot,
  PriceList,
  Request,
  Site,
  SiteMember,
  SiteMilestone,
  StoredFile,
  TenantMember,
} from "@site-saathi/db";

import { forbidden, notFound, withIds } from "./errors";
import type { AccessResolver, SiteAccess, TenantAccess } from "./resolver";

type Rows = {
  site: Site;
  siteMember: SiteMember;
  plot: Plot;
  booking: Booking;
  payment: Payment;
  hold: Hold;
  priceList: PriceList;
  request: Request;
  paymentPlan: PaymentPlan;
  siteMilestone: SiteMilestone;
  customer: Customer;
  tenantMember: TenantMember;
  storedFile: StoredFile;
  // Spec 0018.
  launch: Launch;
  launchRegistration: LaunchRegistration;
};

export type ScopedModel = keyof Rows;

type Delegate<Row> = {
  findUnique(args: {
    where: { id: string } & Record<string, unknown>;
    select?: Record<string, boolean>;
  }): Promise<Row | null>;
};

/** Where a row lives, read without scope to tell FORBIDDEN from NOT_FOUND. */
type Location = { tenantId: string | null; siteId?: string | null; id?: string };

const HAS_SITE: ReadonlySet<ScopedModel> = new Set([
  "siteMember",
  "plot",
  "booking",
  "payment",
  "hold",
  "priceList",
  "request",
  "paymentPlan",
  "siteMilestone",
  "storedFile",
  "launch",
  "launchRegistration",
]);

/** Models with deleted_at (spec 0003): the read filter hides their soft deleted rows unless asked. */
const SOFT_DELETED: ReadonlySet<ScopedModel> = new Set([
  "site",
  "siteMember",
  "plot",
  "customer",
  "tenantMember",
  "paymentPlan",
  "siteMilestone",
]);

/** Naming deletedAt turns the soft delete read filter off (spec 0003), so deleted rows are found too. */
export const ANY_DELETED_AT = { OR: [{ deletedAt: null }, { deletedAt: { not: null } }] };

/**
 * One row by id through the scoped client. On a miss, one unscoped existence check: a row in another
 * site or tenant is FORBIDDEN `no_role_on_site` (or `no_role_on_tenant` in a tenant call), a row in
 * scope that the ownership rules or the site customer filter hide is FORBIDDEN `not_owner`, and no
 * row at all (or a soft deleted one) is NOT_FOUND. With `includeDeleted`, a soft deleted row is
 * found like any other (the history of a removed plot, spec 0006).
 */
export async function findInScopeOrThrow<M extends ScopedModel>(
  ctx: { db: Database; access: SiteAccess | TenantAccess; resolver: AccessResolver },
  model: M,
  id: string,
  { includeDeleted = false }: { includeDeleted?: boolean } = {},
): Promise<Rows[M]> {
  const where = includeDeleted && SOFT_DELETED.has(model) ? { id, ...ANY_DELETED_AT } : { id };
  const scoped = ctx.db[model] as unknown as Delegate<Rows[M]>;
  const row = await scoped.findUnique({ where });
  if (row) return row;

  const unscoped = ctx.resolver.unscopedDb[model] as unknown as Delegate<Location>;
  const select: Record<string, boolean> =
    model === "site"
      ? { id: true, tenantId: true }
      : { tenantId: true, ...(HAS_SITE.has(model) ? { siteId: true } : {}) };
  const found = await unscoped.findUnique({ where, select });
  if (!found) throw notFound();

  const { access } = ctx;
  const siteId = access.scope === "site" ? access.siteId : undefined;
  const foundSite = model === "site" ? found.id : found.siteId;
  const ids = { userId: access.userId, tenantId: access.tenantId, siteId, action: access.action };
  if (found.tenantId !== access.tenantId || (siteId && foundSite && foundSite !== siteId)) {
    throw withIds(forbidden(access.scope === "site" ? "no_role_on_site" : "no_role_on_tenant"), ids);
  }
  throw withIds(forbidden("not_owner"), ids);
}
