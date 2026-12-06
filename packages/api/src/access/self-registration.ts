import { createScopedClient, type Database } from "@site-saathi/db";

import type { AccessResolver } from "./resolver";

// Spec 0018, AC-7, AC-8: online self registration, the one place a person gives themselves a site role. These reads
// run past every scope, because the caller has no role on the site yet; they are the allowed place for that.

/** A live, non Draft site by its public slug, with its builder; null otherwise. */
export async function siteOfSlug(
  resolver: Pick<AccessResolver, "unscopedDb">,
  slug: string,
): Promise<{ tenantId: string; siteId: string } | null> {
  // The base client's guards add `deletedAt: null` to this read.
  const site = await resolver.unscopedDb.site.findFirst({
    where: { slug, status: { not: "draft" } },
    select: { id: true, tenantId: true },
  });
  return site ? { tenantId: site.tenantId, siteId: site.id } : null;
}

/**
 * Whether the account belongs to the builder's team (AC-8 `team_member`): a live role on the site other than
 * customer, any live role with the builder (builder admin, accountant), or the super admin. A team account never
 * registers itself as a buyer.
 */
export async function isTeamMember(
  resolver: Pick<AccessResolver, "unscopedDb">,
  { userId, tenantId, siteId }: { userId: string; tenantId: string; siteId: string },
): Promise<boolean> {
  const db = resolver.unscopedDb;
  const [user, siteRole, tenantRole] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { isSuperAdmin: true } }),
    db.siteMember.findFirst({ where: { siteId, userId, role: { not: "customer" } }, select: { id: true } }),
    db.tenantMember.findFirst({ where: { tenantId, userId }, select: { id: true } }),
  ]);
  return Boolean(user?.isSuperAdmin || siteRole || tenantRole);
}

/** The account's own live customer row with the builder, if one is linked to it (`customer.user_id`). */
export function linkedCustomer(
  resolver: Pick<AccessResolver, "unscopedDb">,
  { userId, tenantId }: { userId: string; tenantId: string },
) {
  return resolver.unscopedDb.customer.findFirst({
    where: { tenantId, userId },
    select: { id: true, name: true, mobile: true },
  });
}

/** The customer's registration on one launch, if any: the register form's link to their registration page. */
export function registrationOf(
  resolver: Pick<AccessResolver, "unscopedDb">,
  { launchId, customerId }: { launchId: string; customerId: string },
) {
  return resolver.unscopedDb.launchRegistration.findFirst({ where: { launchId, customerId }, select: { id: true } });
}

/** The account's display name, the register form's prefill when it has no customer row yet. */
export async function accountName(resolver: Pick<AccessResolver, "unscopedDb">, userId: string): Promise<string> {
  const user = await resolver.unscopedDb.user.findUnique({ where: { id: userId }, select: { name: true } });
  return user?.name ?? "";
}

/**
 * The scoped client an online registration writes through: the slug's builder and site, the caller as the actor,
 * and the action `registration.register_online` on every audit entry. The caller may hold no role on the site yet,
 * so it is built here rather than by a site procedure.
 */
export function selfRegistrationClient(
  resolver: Pick<AccessResolver, "unscopedDb">,
  { tenantId, siteId, userId, requestId }: { tenantId: string; siteId: string; userId: string; requestId: string },
): Database {
  return createScopedClient(resolver.unscopedDb, {
    tenantId,
    siteId,
    userId,
    mode: "all",
    ownRules: [],
    siteCustomersOnly: false,
    audit: { actorType: "user", actorId: userId, superAdmin: false, action: "registration.register_online", requestId },
  });
}
