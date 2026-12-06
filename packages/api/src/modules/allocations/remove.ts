import type { BookingContext } from "../bookings/context";
import { lockSite } from "../bookings/steps";
import { commitOnlySuccess } from "../bookings/transaction";
import { refuseWhenClosed } from "../sites/closed";
import { byBroker, planRemoval, type BrokerPlots, type RemovalPlan } from "./rules";
import type { RemoveInput } from "./schema";
import { endExpiredOn, endRows, lockLiveRows, lockPickedPlots, publishAllocationsChanged } from "./steps";

/** `allocations.remove`: the plots each broker lost, and the picked plots that had no such allocation (AC-4). */
export type RemoveResult = { outcome: "removed"; removed: BrokerPlots[]; skipped: RemovalPlan["skipped"] };

/**
 * `allocations.remove` (AC-4, AC-15, AC-16): a builder admin ends one broker's live allocations on the picked plots,
 * or every broker's, as `removed`, in one audited transaction (`plot.assign_broker`). The plots return to the pool, or
 * stay with their remaining sharing brokers. No membership check: a departed broker's rows were ended with their
 * membership. Refused on a Closed site.
 */
export async function remove(ctx: BookingContext, input: RemoveInput): Promise<RemoveResult> {
  const { access } = ctx;

  let rowsChanged = 0;
  const { result } = await commitOnlySuccess<RemoveResult>(ctx.db, async (tx) => {
    const site = await lockSite(tx, access, { gate: false });
    refuseWhenClosed(site.status);
    const plots = await lockPickedPlots(tx, access, input.plotIds);
    const locked = plots.map((plot) => plot.id);
    const expired = await endExpiredOn(tx, access, locked);
    const live = await lockLiveRows(tx, access, locked);
    const plan = planRemoval(input.plotIds, plots, live, input.brokerId);
    await endRows(tx, access, { rowIds: plan.ending.map((row) => row.rowId), reason: "removed", by: access.userId });
    rowsChanged = expired + plan.ending.length;
    return { result: { outcome: "removed", removed: byBroker(plan.ending), skipped: plan.skipped }, changed: [] };
  });

  if (rowsChanged > 0) await publishAllocationsChanged(ctx);
  ctx.log?.set({
    allocations: {
      action: "allocations.remove",
      brokerId: input.brokerId,
      outcome: result.outcome,
      removed: result.removed.reduce((sum, group) => sum + group.plotNumbers.length, 0),
      skipped: result.skipped.length,
    },
  });
  return result;
}
