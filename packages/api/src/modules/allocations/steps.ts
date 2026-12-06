import type { Transaction } from "@site-saathi/db";

import type { SiteAccess } from "../../access/resolver";
import type { AllocationsChangedEvent } from "../../lib/events";
import type { BookingContext } from "../bookings/context";
import type { AllocationEndReason, AllocationPlot, LiveAllocation } from "./rules";

// The statements Allocate, Remove, and the broker hold share (spec 0015, "Transactions and locks"). The lock order is
// spec 0005's, extended: site row, site_member row (FOR SHARE), customer row, plot rows (ascending id),
// broker_allocation rows (ascending id), hold rows, request rows, number_sequence last. Every statement that updates
// broker_allocation rows selects them first ORDER BY id FOR UPDATE, so no two writers take them in different orders.
// Raw SQL is not filtered by the scoped client, so every statement binds tenant_id and site_id from ctx.access.

type Scope = Pick<SiteAccess, "tenantId" | "siteId">;

/** The live row condition in a Prisma `where` (spec 0015, "Live"), read against this server's clock. */
export function liveWhere(now: Date) {
  return { endedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
}

/** A live `broker` member of the site, read FOR SHARE so a membership removal waits for the save (AC-1, AC-14). */
export async function brokerIsMember(tx: Transaction, scope: Scope, brokerId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM site_member
    WHERE tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid AND user_id = ${brokerId}
      AND role = 'broker' AND deleted_at IS NULL
    FOR SHARE`;
  return rows.length > 0;
}

/** The picked live plots of the site, locked in ascending id, with their number and status. */
export function lockPickedPlots(tx: Transaction, scope: Scope, plotIds: readonly string[]): Promise<AllocationPlot[]> {
  return tx.$queryRaw<AllocationPlot[]>`
    SELECT id, number, status::text AS status FROM plot
    WHERE id = ANY(${[...plotIds]}::uuid[]) AND site_id = ${scope.siteId}::uuid AND tenant_id = ${scope.tenantId}::uuid
      AND deleted_at IS NULL
    ORDER BY id
    FOR UPDATE`;
}

/**
 * Ends the unended rows on these plots whose expiry has passed, as `expired` by the system (AC-6). Every write path
 * runs it before reading live rows: the deferred `broker_allocation_one_mode` counts unended rows whatever their
 * expiry, so a save that left one would fail at commit. Returns how many it ended.
 */
export async function endExpiredOn(tx: Transaction, scope: Scope, plotIds: readonly string[]): Promise<number> {
  if (plotIds.length === 0) return 0;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    WITH ending AS (
      SELECT id FROM broker_allocation
      WHERE plot_id = ANY(${[...plotIds]}::uuid[]) AND site_id = ${scope.siteId}::uuid
        AND tenant_id = ${scope.tenantId}::uuid AND ended_at IS NULL AND expires_at <= now()
      ORDER BY id
      FOR UPDATE
    )
    UPDATE broker_allocation AS a SET ended_at = now(), end_reason = 'expired', updated_at = now()
    FROM ending WHERE a.id = ending.id
    RETURNING a.id`;
  return rows.length;
}

/** The unended rows on these plots, locked in ascending id. Run after `endExpiredOn`, so every one is live. */
export function lockLiveRows(tx: Transaction, scope: Scope, plotIds: readonly string[]): Promise<LiveAllocation[]> {
  if (plotIds.length === 0) return Promise.resolve([]);
  return tx.$queryRaw<LiveAllocation[]>`
    SELECT id, plot_id AS "plotId", broker_id AS "brokerId", exclusive, expires_at AS "expiresAt"
    FROM broker_allocation
    WHERE plot_id = ANY(${[...plotIds]}::uuid[]) AND site_id = ${scope.siteId}::uuid
      AND tenant_id = ${scope.tenantId}::uuid AND ended_at IS NULL
    ORDER BY id
    FOR UPDATE`;
}

/**
 * Ends locked rows as `reason`, by the caller. The rows are locked, so every one ends; anything else is a bug, never
 * an outcome.
 */
export async function endRows(
  tx: Transaction,
  scope: Scope,
  { rowIds, reason, by }: { rowIds: readonly string[]; reason: AllocationEndReason; by: string },
): Promise<void> {
  if (rowIds.length === 0) return;
  const ended = await tx.$executeRaw`
    UPDATE broker_allocation
    SET ended_at = now(), end_reason = ${reason}::"AllocationEndReason", ended_by = ${by}, updated_at = now(),
      updated_by = ${by}
    WHERE id = ANY(${[...rowIds]}::uuid[]) AND site_id = ${scope.siteId}::uuid AND tenant_id = ${scope.tenantId}::uuid
      AND ended_at IS NULL`;
  if (ended !== rowIds.length) throw new Error("allocations: a locked row did not end");
}

/**
 * Whether the broker has a live row on the plot, against the database's now(), read FOR SHARE (AC-8, AC-11). The
 * caller already holds the plot's lock, so an Allocate or Remove on it waits for the hold or booking, or ran first.
 */
export async function hasLiveAllocation(
  tx: Transaction,
  scope: Scope,
  { plotId, brokerId }: { plotId: string; brokerId: string },
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM broker_allocation
    WHERE plot_id = ${plotId}::uuid AND broker_id = ${brokerId} AND site_id = ${scope.siteId}::uuid
      AND tenant_id = ${scope.tenantId}::uuid AND ended_at IS NULL AND (expires_at IS NULL OR expires_at > now())
    FOR SHARE`;
  return rows.length > 0;
}

/** The live event that refreshes every open screen's allocations (AC-17). */
export function allocationsChangedEvent(siteId: string): AllocationsChangedEvent {
  return { type: "allocations.changed", siteId, at: new Date().toISOString() };
}

/** After commit: Yours marks, panels, the Broker filter, and the counter's Broker field refetch (AC-17). */
export async function publishAllocationsChanged(ctx: Pick<BookingContext, "access" | "live">) {
  await ctx.live.publishAfterCommit(ctx.access.siteId, [allocationsChangedEvent(ctx.access.siteId)]);
}
