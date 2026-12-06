import type { Database } from "@site-saathi/db";

import { notFound } from "../../access/errors";
import type { RequestLog } from "../../access/log";
import type { SiteAccess } from "../../access/resolver";
import type { SiteLive } from "../../lib/live";
import { refuseWhenClosed } from "./closed";

/** What `sites.setShowPlan` takes from a site procedure's context. */
export type ShowPlanContext = { db: Database; access: SiteAccess; live: SiteLive; log: RequestLog | null };

/**
 * `sites.setShowPlan` (spec 0009, AC-15): whether customers and brokers see the plan drawing behind
 * the map; the team always does. One audited update, which spec 0006's site trigger records with the
 * user and `site.edit`, then `site.show_plan_changed` after commit, so open customer and broker maps
 * drop or gain the drawing within a second (AC-14). A Closed site is left as it is (spec 0012, AC-14).
 */
export async function setShowPlan(ctx: ShowPlanContext, showPlan: boolean): Promise<{ showPlan: boolean }> {
  const { siteId } = ctx.access;
  const { count } = await ctx.db.$transaction(async (tx) => {
    const updated = await tx.site.updateMany({
      where: { id: siteId, deletedAt: null, status: { not: "closed" } },
      data: { showPlan },
    });
    if (updated.count === 0) {
      const site = await tx.site.findFirst({ where: { id: siteId }, select: { status: true } });
      if (site) refuseWhenClosed(site.status);
    }
    return updated;
  });
  if (count !== 1) throw notFound();
  ctx.log?.set({ site: { siteId, showPlan } });
  await ctx.live.publishAfterCommit(siteId, [{ type: "site.show_plan_changed", siteId, at: new Date().toISOString() }]);
  return { showPlan };
}
