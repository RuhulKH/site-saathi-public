import type { PlotStatus, Transaction } from "@site-saathi/db";

import { userNames } from "../../access/users";
import type { RequestsChangedEvent } from "../../lib/events";
import { publishChanges, type BookingContext } from "../bookings/context";
import { lockSite, type PlotWrite } from "../bookings/steps";
import { commitOnlySuccess } from "../bookings/transaction";
import { refuseWhenClosed } from "../sites/closed";
import type { SetAsideInput } from "./schema";
import {
  eligibleFrom,
  fieldsOf,
  planSetAside,
  type PlannedPlot,
  type ReservedReason,
  type SetAsidePlan,
} from "./set-aside-rules";

/** `plots.setAside`: what was saved and skipped, or the owner it names is not listed on the site (AC-1 to AC-4). */
export type SetAsideResult =
  | {
      outcome: "saved";
      /** In the order the plots were given. */
      changed: { plotId: string; number: string; status: PlotStatus }[];
      skipped: SetAsidePlan["skipped"];
      /** Open requests the save closed as `plot_changed`. */
      closedRequests: number;
    }
  | { outcome: "owner_not_listed" };

type Scope = BookingContext["access"];

/** The site's live owner row, read FOR SHARE so it cannot be removed under the save (AC-1). */
async function ownerIsListed(tx: Transaction, scope: Scope, siteOwnerId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM site_owner
    WHERE id = ${siteOwnerId}::uuid AND site_id = ${scope.siteId}::uuid AND tenant_id = ${scope.tenantId}::uuid
      AND deleted_at IS NULL
    FOR SHARE`;
  return rows.length > 0;
}

/** The picked live plots of the site, locked in ascending id, with their set aside fields. */
function lockPickedPlots(tx: Transaction, scope: Scope, plotIds: readonly string[]): Promise<PlannedPlot[]> {
  return tx.$queryRaw<PlannedPlot[]>`
    SELECT id, number, status::text AS status, reserved_reason::text AS reason, site_owner_id AS "siteOwnerId",
      reserved_note AS note
    FROM plot
    WHERE id = ANY(${[...plotIds]}::uuid[]) AND site_id = ${scope.siteId}::uuid AND tenant_id = ${scope.tenantId}::uuid
      AND deleted_at IS NULL
    ORDER BY id
    FOR UPDATE`;
}

/**
 * Closes the open requests on these plots as Rejected with `close_reason` (no decider: the system closed them). The
 * caller holds the plots' locks, so a request sent meanwhile either waits and is refused or is closed here (AC-20).
 */
export async function closeOpenRequests(
  tx: Transaction,
  scope: Scope,
  { plotIds, reason, by }: { plotIds: readonly string[]; reason: "plot_changed" | "another_approved"; by: string },
): Promise<string[]> {
  if (plotIds.length === 0) return [];
  const rows = await tx.$queryRaw<{ id: string }[]>`
    UPDATE request
    SET status = 'rejected', close_reason = ${reason}::"RequestCloseReason", decided_at = now(), updated_at = now(),
      updated_by = ${by}
    WHERE plot_id = ANY(${[...plotIds]}::uuid[]) AND site_id = ${scope.siteId}::uuid AND tenant_id = ${scope.tenantId}::uuid
      AND status = 'open'
    RETURNING id`;
  return rows.map((row) => row.id);
}

/** The live event that refreshes Requests, the nav count, and the plot panel (AC-21). */
export function requestsChangedEvent(siteId: string): RequestsChangedEvent {
  return { type: "requests.changed", siteId, at: new Date().toISOString() };
}

/**
 * `plots.setAside` (AC-1 to AC-4, AC-19): a builder admin sets plots aside as Reserved, Owner share, or Not for sale,
 * changes them in one step, or makes them Available, one plot or up to 2000 at once, in one audited transaction
 * (`plot.reserve`). Every eligible plot changes in one conditional write; the rest come back as skipped with why.
 * Open requests on a plot whose status or owner changes close as `plot_changed`, whatever count the confirm showed.
 */
export async function setAside(ctx: BookingContext, input: SetAsideInput): Promise<SetAsideResult> {
  const { access } = ctx;
  const by = access.userId;
  const next = fieldsOf(input.target);

  const { result, changed } = await commitOnlySuccess<SetAsideResult>(ctx.db, async (tx, rollback) => {
    // FOR SHARE also waits for an in flight owners save (FOR NO KEY UPDATE), so a removed owner is never tagged.
    const site = await lockSite(tx, access, { gate: false });
    refuseWhenClosed(site.status);
    if (input.target.status === "owner_share" && !(await ownerIsListed(tx, access, input.target.siteOwnerId)))
      return rollback({ outcome: "owner_not_listed" });

    const plots = await lockPickedPlots(tx, access, input.plotIds);
    const plan = planSetAside(input.plotIds, plots, input.target);
    const ids = plan.changes.map((change) => change.plotId);
    let writes: PlotWrite[] = [];
    if (ids.length > 0) {
      writes = await tx.$queryRaw<PlotWrite[]>`
        UPDATE plot
        SET status = ${next.status}::"PlotStatus", reserved_reason = ${next.reason}::"ReservedReason",
          reserved_note = ${next.note}, site_owner_id = ${next.siteOwnerId}::uuid,
          status_version = status_version + 1, status_changed_at = now(), updated_at = now(), updated_by = ${by}
        WHERE id = ANY(${ids}::uuid[]) AND site_id = ${access.siteId}::uuid AND tenant_id = ${access.tenantId}::uuid
          AND deleted_at IS NULL AND status = ANY(${[...eligibleFrom(input.target.status)]}::"PlotStatus"[])
        RETURNING id, number, status, status_version AS "statusVersion", status_changed_at AS "statusChangedAt"`;
      // The rows are locked, so every planned change lands; anything else is a bug, never an outcome.
      if (writes.length !== ids.length)
        throw new Error("plots.setAside: a locked plot did not take its planned change");
    }
    const closed = await closeOpenRequests(tx, access, {
      plotIds: plan.changes.filter((change) => change.closes).map((change) => change.plotId),
      reason: "plot_changed",
      by,
    });
    const status = input.target.status;
    return {
      result: {
        outcome: "saved",
        changed: plan.changes.map(({ plotId, number }) => ({ plotId, number, status })),
        skipped: plan.skipped,
        closedRequests: closed.length,
      },
      changed: writes,
    };
  });

  await publishChanges(ctx, changed);
  if (result.outcome === "saved" && result.closedRequests > 0)
    await ctx.live.publishAfterCommit(access.siteId, [requestsChangedEvent(access.siteId)]);
  ctx.log?.set({
    plots: {
      action: "plots.setAside",
      target: input.target.status,
      outcome: result.outcome,
      ...(result.outcome === "saved"
        ? { changed: result.changed.length, skipped: result.skipped.length, closedRequests: result.closedRequests }
        : {}),
    },
  });
  return result;
}

/** One plot's set aside details, for the roles that may see them (AC-2, AC-5). */
export type SetAsideDetail = {
  plotId: string;
  status: PlotStatus;
  reason: ReservedReason | null;
  note: string | null;
  owner: { siteOwnerId: string; name: string | null } | null;
  /** Open requests on the plot: the count a confirm says it will close (AC-4). */
  openRequests: number;
};

/**
 * `plots.setAsideDetails` (AC-2, AC-4, AC-5): the reason, note, owner, and open request count of up to 2000 live plots,
 * in the order given, for builder admins, staff, land owners, and accountants (`plot.view_set_aside`). Customers and
 * brokers never receive these. A plot that is gone is left out.
 */
export async function setAsideDetails(
  ctx: Pick<BookingContext, "db" | "resolver">,
  input: { plotIds: readonly string[] },
): Promise<{ plots: SetAsideDetail[] }> {
  const ids = [...input.plotIds];
  const [plots, open] = await Promise.all([
    ctx.db.plot.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        status: true,
        reservedReason: true,
        reservedNote: true,
        siteOwner: { select: { id: true, userId: true } },
      },
    }),
    ctx.db.request.findMany({ where: { plotId: { in: ids }, status: "open" }, select: { plotId: true } }),
  ]);
  const names = await userNames(
    ctx.resolver,
    plots.flatMap((plot) => (plot.siteOwner ? [plot.siteOwner.userId] : [])),
  );
  const openByPlot = new Map<string, number>();
  for (const { plotId } of open) if (plotId) openByPlot.set(plotId, (openByPlot.get(plotId) ?? 0) + 1);
  const byId = new Map(plots.map((plot) => [plot.id, plot]));
  return {
    plots: ids.flatMap((plotId) => {
      const plot = byId.get(plotId);
      if (!plot) return [];
      const { siteOwner } = plot;
      return [
        {
          plotId,
          status: plot.status,
          reason: plot.reservedReason,
          note: plot.reservedNote,
          owner: siteOwner ? { siteOwnerId: siteOwner.id, name: names.get(siteOwner.userId) ?? null } : null,
          openRequests: openByPlot.get(plotId) ?? 0,
        },
      ];
    }),
  };
}
