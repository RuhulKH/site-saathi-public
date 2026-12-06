import type { AccessResolver, SiteAccess } from "./resolver";

/** A 10 digit Indian mobile, as PhoneInput emits it; the same rule as the `customer_mobile_india` CHECK. */
export const MOBILE_PATTERN = /^[6-9][0-9]{9}$/;

/**
 * The counter's exact mobile lookup (AC-11): the tenant's live customer for that mobile, id and
 * name only, so staff can confirm a returning buyer from any site of the tenant. Their records on
 * other sites stay behind the site customer filter. It is the same row findOrCreateCustomer (spec
 * 0003) returns for the tenant and mobile.
 */
export function lookupCustomerByMobile(resolver: AccessResolver, access: SiteAccess, mobile: string) {
  return resolver.unscopedDb.customer.findFirst({
    where: { tenantId: access.tenantId, mobile },
    select: { id: true, name: true },
  });
}

/**
 * The caller's own live customer row on the site's builder, or null (spec 0005). A claim always acts
 * for it, staff and admins included, so it is read past the site customer filter, which would hide a
 * customer with nothing on this site yet. The id only. Live because the base client's guards add
 * `deletedAt: null` to every `findFirst` (spec 0003); the claim then locks the row with
 * `lockCustomer`, which checks it again.
 */
export function customerOfCaller(resolver: AccessResolver, access: SiteAccess) {
  return resolver.unscopedDb.customer.findFirst({
    where: { tenantId: access.tenantId, userId: access.userId },
    select: { id: true },
  });
}
