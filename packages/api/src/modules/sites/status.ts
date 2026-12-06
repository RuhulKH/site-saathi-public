import { setAuditContext, type Database, type Transaction } from "@site-saathi/db";

import { notFound } from "../../access/errors";
import type { RequestLog } from "../../access/log";
import type { AccessResolver, SiteAccess } from "../../access/resolver";
import { auditContextOf } from "../../index";
import type { SiteLive } from "../../lib/live";
import { instantOf, listInForceAt } from "../prices/lists";
import {
  hasRequiredReason,
  MOVE_FROM,
  moveTarget,
  type LaunchMissing,
  type ProfileCard,
  type SiteMove,
  type SiteStatus,
} from "./rules";

// The status moves (spec 0012, "Transactions and locks"). Raw SQL is not filtered by the scoped client, so every
// statement binds tenant_id and site_id from ctx.access (spec 0004).

type Scope = Pick<SiteAccess, "tenantId" | "siteId">;

/** What the site profile and status services take from a site procedure's context. */
export type SitesContext = {
  db: Database;
  access: SiteAccess;
  resolver: AccessResolver;
  live: SiteLive;
  log: RequestLog | null;
  requestId: string;
};

/** The call's fields on the request's wide event (spec 0012, Observability): ids, codes, and counts only. */
export type SitesLogFields =
  | {
      action: "change_status";
      siteId: string;
      move?: SiteMove;
      from?: SiteStatus;
      to?: SiteStatus;
      outcome: string;
      missing?: readonly LaunchMissing[];
      available?: number;
      held?: number;
    }
  | { action: "update_profile"; siteId: string; card: ProfileCard; outcome: string }
  | { action: "set_approvals"; siteId: string; kept?: number; added?: number; removed?: number; outcome: string }
  | { action: "set_owners"; siteId: string; kept?: number; added?: number; removed?: number; outcome: string }
  | { action: "delete"; siteId: string; outcome: string };

export function logSites(ctx: Pick<SitesContext, "log">, fields: SitesLogFields) {
  ctx.log?.set({ sites: fields });
}

/**
 * Locks the site row FOR NO KEY UPDATE and reads its status. It waits for in flight holds and bookings (which take
 * the row FOR SHARE), so every later booking reads what this transaction writes; moves and card saves on one site
 * run one at a time. NOT_FOUND when the site was soft deleted since the resolver saw it.
 */
export async function lockSiteForChange(tx: Transaction, scope: Scope): Promise<{ status: SiteStatus }> {
  const [site] = await tx.$queryRaw<{ status: SiteStatus }[]>`
    SELECT status::text AS status FROM site
    WHERE id = ${scope.siteId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND deleted_at IS NULL
    FOR NO KEY UPDATE`;
  if (!site) throw notFound();
  return site;
}

/**
 * What Launch site needs and the site lacks (AC-11), read through the call's scoped client: a published map, a
 * price list in force at this instant of the Postgres clock (spec 0010), and a live default payment plan (spec 0011).
 */
export async function launchMissingOf(tx: Transaction): Promise<LaunchMissing[]> {
  const map = await tx.layoutMap.findFirst({ where: { status: "published" }, select: { id: true } });
  const list = await listInForceAt(tx, await instantOf(tx));
  const plan = await tx.paymentPlan.findFirst({ where: { isDefault: true }, select: { id: true } });
  const missing: LaunchMissing[] = [];
  if (!map) missing.push("map");
  if (!list) missing.push("price_list");
  if (!plan) missing.push("default_plan");
  return missing;
}

/** The site's live Available and Held plots: what Mark sold out waits for and Reopen reads (AC-12, AC-14). */
export async function plotCountsOf(tx: Transaction, scope: Scope): Promise<{ available: number; held: number }> {
  const [counts] = await tx.$queryRaw<{ available: number; held: number }[]>`
    SELECT count(*) FILTER (WHERE status = 'available')::int AS available,
      count(*) FILTER (WHERE status = 'held')::int AS held
    FROM plot
    WHERE tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid AND deleted_at IS NULL`;
  return counts ?? { available: 0, held: 0 };
}

export type ChangeStatusInput = { move: SiteMove; expectedStatus: SiteStatus; note?: string | undefined };

export type ChangeStatusResult =
  | { outcome: "changed"; status: SiteStatus; statusChangedAt: Date }
  /** Another admin moved the site first; nothing changed. */
  | { outcome: "status_changed"; status: SiteStatus }
  | { outcome: "not_allowed" }
  | { outcome: "reason_required" }
  | { outcome: "not_ready"; missing: LaunchMissing[] }
  | { outcome: "plots_unsold"; available: number; held: number };

/**
 * `sites.changeStatus` (AC-10 to AC-12, AC-14, AC-15): one admin move in one audited transaction labelled
 * `site.change_status` with the note as its reason. Under the site row lock it checks, in order, that the site is
 * still where the admin saw it, that the move starts there, and that a reason was given where one is needed; then
 * the move's guard, in new statements that see everything committed while the lock waited. One conditional UPDATE
 * moves the site, and `site.status_changed` reaches open screens after commit (AC-17).
 */
export async function changeStatus(ctx: SitesContext, input: ChangeStatusInput): Promise<ChangeStatusResult> {
  const { tenantId, siteId, userId } = ctx.access;
  const note = input.note?.trim() || undefined;
  let from: SiteStatus | undefined;
  let to: SiteStatus | undefined;

  const result = await ctx.db.$transaction(async (tx): Promise<ChangeStatusResult> => {
    await setAuditContext(tx, { ...auditContextOf(ctx.access, ctx.requestId), ...(note ? { reason: note } : {}) });
    const site = await lockSiteForChange(tx, ctx.access);
    from = site.status;
    if (site.status !== input.expectedStatus) return { outcome: "status_changed", status: site.status };
    if (MOVE_FROM[input.move] !== site.status) return { outcome: "not_allowed" };
    if (!hasRequiredReason(input.move, note)) return { outcome: "reason_required" };

    let available = 0;
    if (input.move === "launch") {
      const missing = await launchMissingOf(tx);
      if (missing.length > 0) return { outcome: "not_ready", missing };
    } else if (input.move === "mark_sold_out" || input.move === "reopen") {
      const plots = await plotCountsOf(tx, ctx.access);
      if (input.move === "mark_sold_out" && plots.available + plots.held > 0) {
        return { outcome: "plots_unsold", ...plots };
      }
      available = plots.available;
    }

    to = moveTarget(input.move, available);
    const [moved] = await tx.$queryRaw<{ status: SiteStatus; statusChangedAt: Date }[]>`
      UPDATE site
      SET status = ${to}::"SiteStatus", status_changed_at = now(), updated_at = now(), updated_by = ${userId}
      WHERE id = ${siteId}::uuid AND tenant_id = ${tenantId}::uuid AND status = ${site.status}::"SiteStatus"
      RETURNING status::text AS status, status_changed_at AS "statusChangedAt"`;
    // The row is locked and its status was just read.
    if (!moved) throw new Error("sites.changeStatus: the locked site changed under its lock");
    return { outcome: "changed", status: moved.status, statusChangedAt: moved.statusChangedAt };
  });

  if (result.outcome === "changed") {
    await ctx.live.publishAfterCommit(siteId, [
      { type: "site.status_changed", siteId, status: result.status, at: new Date().toISOString() },
    ]);
  }
  logSites(ctx, {
    action: "change_status",
    siteId,
    move: input.move,
    ...(from ? { from } : {}),
    ...(result.outcome === "changed" && to ? { to } : {}),
    outcome: result.outcome,
    ...(result.outcome === "not_ready" ? { missing: result.missing } : {}),
    ...(result.outcome === "plots_unsold" ? { available: result.available, held: result.held } : {}),
  });
  return result;
}
