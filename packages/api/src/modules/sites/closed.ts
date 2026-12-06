import type { Transaction } from "@site-saathi/db";

import { notFound } from "../../access/errors";
import type { SiteAccess } from "../../access/resolver";
import { MapError } from "../maps/errors";
import type { SiteStatus } from "./rules";

/**
 * Refuses a setup write on a Closed site with PRECONDITION_FAILED `site_closed` (spec 0012, AC-14), the way bookings
 * raise `site_not_open`. It takes a status the caller already read, under the site lock it takes anyway, and never
 * adds a lock of its own: a FOR SHARE taken before an existing FOR UPDATE would let two publishes deadlock.
 */
export function refuseWhenClosed(status: SiteStatus): void {
  if (status === "closed") throw new MapError("site_closed");
}

/**
 * `refuseWhenClosed` for a setup write that takes no site lock (map and price list draft saves, starting a price list
 * draft): a plain read of the site's status in the caller's transaction, never a lock. NOT_FOUND when the site was
 * soft deleted since the resolver saw it.
 */
export async function refuseClosedSite(tx: Transaction, scope: Pick<SiteAccess, "tenantId" | "siteId">): Promise<void> {
  const [site] = await tx.$queryRaw<{ status: SiteStatus }[]>`
    SELECT status::text AS status FROM site
    WHERE id = ${scope.siteId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND deleted_at IS NULL`;
  if (!site) throw notFound();
  refuseWhenClosed(site.status);
}
