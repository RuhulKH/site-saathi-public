import type { PlotStatus } from "@site-saathi/db";

import type { BookingContext } from "../bookings/context";
import { lockSite } from "../bookings/steps";
import { commitOnlySuccess } from "../bookings/transaction";
import { refuseWhenClosed } from "../sites/closed";
import { byBroker, isExpiryTooSoon, planAllocation, type BrokerPlots } from "./rules";
import type { AllocateInput } from "./schema";
import {
  brokerIsMember,
  endExpiredOn,
  endRows,
  lockLiveRows,
  lockPickedPlots,
  publishAllocationsChanged,
} from "./steps";

/** A picked plot the save left as it was: not Available or Held (with its status), or gone meanwhile. */
export type AllocationSkipped = {
  plotId: string;
  number: string | null;
  reason: "not_eligible" | "not_found";
  status: PlotStatus | null;
};

/**
 * `allocations.allocate`: what changed, by plot number, or why nothing did (AC-1 to AC-3, AC-6). `replaced` names the
 * brokers who lost plots to an Exclusive save, `madeShared` those whose exclusive plots a Shared save opened to the
 * broker too.
 */
export type AllocateResult =
  | {
      outcome: "saved";
      added: string[];
      updated: string[];
      unchanged: string[];
      expiryCleared: string[];
      skipped: AllocationSkipped[];
      replaced: BrokerPlots[];
      madeShared: BrokerPlots[];
    }
  | { outcome: "broker_not_member" }
  | { outcome: "expiry_too_soon" };

/**
 * `allocations.allocate` (AC-1 to AC-3, AC-6, AC-15, AC-16): a builder admin gives up to 2000 plots to one live broker
 * member, Exclusive or Shared, with an optional expiry, in one audited transaction (`plot.assign_broker`). The plots
 * are locked, so a broker's hold on one of them waits for the save, or the save for the hold. Expired rows end first,
 * then the pure planner decides every write from the locked rows; the deferred `broker_allocation_one_mode` checks the
 * result at commit. Refused on a Closed site.
 */
export async function allocate(ctx: BookingContext, input: AllocateInput): Promise<AllocateResult> {
  const { access } = ctx;
  const by = access.userId;
  const expiresAt = input.expiresAt ?? null;
  const target = { brokerId: input.brokerId, exclusive: input.exclusive, expiresAt };
  // The app server's clock first (AC-6); the transaction checks again against the database's now().
  if (expiresAt && isExpiryTooSoon(expiresAt, new Date())) return logged(ctx, input, { outcome: "expiry_too_soon" });

  let rowsChanged = 0;
  const { result } = await commitOnlySuccess<AllocateResult>(ctx.db, async (tx, rollback) => {
    const site = await lockSite(tx, access, { gate: false });
    refuseWhenClosed(site.status);
    if (!(await brokerIsMember(tx, access, input.brokerId))) return rollback({ outcome: "broker_not_member" });
    const plots = await lockPickedPlots(tx, access, input.plotIds);
    if (expiresAt && isExpiryTooSoon(expiresAt, site.now)) return rollback({ outcome: "expiry_too_soon" });

    const locked = plots.map((plot) => plot.id);
    const expired = await endExpiredOn(tx, access, locked);
    const live = await lockLiveRows(tx, access, locked);
    const plan = planAllocation(input.plotIds, plots, live, target);

    await endRows(tx, access, { rowIds: plan.replaced.map((row) => row.rowId), reason: "replaced", by });
    const madeShared = plan.madeShared.map((row) => row.rowId);
    if (madeShared.length > 0) {
      await tx.$executeRaw`
        UPDATE broker_allocation SET exclusive = false, updated_at = now(), updated_by = ${by}
        WHERE id = ANY(${madeShared}::uuid[]) AND site_id = ${access.siteId}::uuid
          AND tenant_id = ${access.tenantId}::uuid AND ended_at IS NULL`;
    }
    const updated = plan.updated.map((row) => row.rowId);
    if (updated.length > 0) {
      await tx.$executeRaw`
        UPDATE broker_allocation
        SET exclusive = ${input.exclusive}, expires_at = ${expiresAt}::timestamptz, updated_at = now(), updated_by = ${by}
        WHERE id = ANY(${updated}::uuid[]) AND site_id = ${access.siteId}::uuid
          AND tenant_id = ${access.tenantId}::uuid AND ended_at IS NULL`;
    }
    const added = plan.added.map((row) => row.plotId);
    if (added.length > 0) {
      await tx.$executeRaw`
        INSERT INTO broker_allocation (tenant_id, site_id, plot_id, broker_id, exclusive, expires_at, created_by, updated_by)
        SELECT ${access.tenantId}::uuid, ${access.siteId}::uuid, plot_id, ${input.brokerId}, ${input.exclusive},
          ${expiresAt}::timestamptz, ${by}, ${by}
        FROM unnest(${added}::uuid[]) AS plot_id`;
    }
    rowsChanged = expired + added.length + updated.length + plan.replaced.length + madeShared.length;

    const numbers = (rows: readonly { number: string }[]) => rows.map((row) => row.number);
    return {
      result: {
        outcome: "saved",
        added: numbers(plan.added),
        updated: numbers(plan.updated),
        unchanged: numbers(plan.unchanged),
        expiryCleared: numbers(plan.expiryCleared),
        skipped: plan.skipped.map((skip) => ({ ...skip, status: skip.status as PlotStatus | null })),
        replaced: byBroker(plan.replaced),
        madeShared: byBroker(plan.madeShared),
      },
      changed: [],
    };
  });

  if (rowsChanged > 0) await publishAllocationsChanged(ctx);
  return logged(ctx, input, result);
}

/** The save's wide event fields (spec 0015, Observability): ids and counts only, never names. */
function logged(ctx: Pick<BookingContext, "log">, input: AllocateInput, result: AllocateResult): AllocateResult {
  ctx.log?.set({
    allocations: {
      action: "allocations.allocate",
      brokerId: input.brokerId,
      exclusive: input.exclusive,
      hasExpiry: input.expiresAt !== undefined,
      outcome: result.outcome,
      ...(result.outcome === "saved"
        ? {
            added: result.added.length,
            updated: result.updated.length,
            unchanged: result.unchanged.length,
            skipped: result.skipped.length,
            replaced: result.replaced.reduce((sum, group) => sum + group.plotNumbers.length, 0),
            madeShared: result.madeShared.reduce((sum, group) => sum + group.plotNumbers.length, 0),
          }
        : {}),
    },
  });
  return result;
}
