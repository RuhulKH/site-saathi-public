import { setAuditContext, softDelete } from "@site-saathi/db";

import { auditContextOf } from "../../index";
import type { SiteStatus } from "./rules";
import { lockSiteForChange, logSites, type SitesContext } from "./status";

export type DeleteSiteResult =
  | { outcome: "deleted" }
  /** The site has left Draft (its first map was published), so it can only move along its path. */
  | { outcome: "not_draft"; status: SiteStatus };

/**
 * `sites.delete` (AC-16): a Draft site leaves every list through spec 0003's soft delete, in one audited transaction
 * labelled `site.delete`. Under the site row lock it must still be Draft; a Draft site never has plots or bookings,
 * so nothing blocks the delete. Its code stays taken (that unique covers deleted sites) and its slug becomes free
 * (that one covers live sites only). Members, drafts, and plans stay attached, out of reach, and the site's access
 * trigger tells every server to forget it at commit, so its URLs answer not found.
 */
export async function deleteSite(ctx: SitesContext): Promise<DeleteSiteResult> {
  const { tenantId, siteId, userId } = ctx.access;
  const result = await ctx.db.$transaction(async (tx): Promise<DeleteSiteResult> => {
    await setAuditContext(tx, { ...auditContextOf(ctx.access, ctx.requestId), action: "site.delete" });
    const site = await lockSiteForChange(tx, ctx.access);
    if (site.status !== "draft") return { outcome: "not_draft", status: site.status };
    await softDelete(tx, "site", siteId, { tenantId, by: userId });
    return { outcome: "deleted" };
  });
  logSites(ctx, { action: "delete", siteId, outcome: result.outcome });
  return result;
}
