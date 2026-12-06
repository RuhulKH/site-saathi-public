import { findInScopeOrThrow } from "../../access/find";
import { enqueueHoldExpiry, logBooking, publishHoldsChanged, type BookingContext, type HoldDeadline } from "./context";
import { lockSite } from "./steps";
import { commitOnlySuccess } from "./transaction";

/** `holds.extend`: the new deadline, or why it did not move (spec 0016, API surface). */
export type ExtendResult =
  | { outcome: "extended"; expiresAt: Date }
  | { outcome: "hold_not_active"; plotNumber: string }
  /** The deadline asked for is not after the current one, which comes back. */
  | { outcome: "not_later"; expiresAt: Date }
  /** Past now plus the site's token length, the latest a deadline may move to. */
  | { outcome: "too_far"; latest: Date };

/**
 * `holds.extend` (spec 0016, AC-6): a builder admin moves an active hold's deadline later, with a note. One
 * transaction takes the site row, then the hold FOR UPDATE: a hold past its deadline is `hold_not_active` (only expiry
 * ends it); the new deadline must be after the current one and at most now plus the site's token length. It updates
 * the hold and writes a \`hold_extension\` row, both audited under \`hold.extend\`. After commit the hold's new expiry job
 * and \`holds.changed\` go out; the job of the old deadline finds it moved and moves itself.
 */
export async function extendHold(
  ctx: BookingContext,
  input: { holdId: string; expiresAt: Date; note: string },
): Promise<ExtendResult> {
  const { access } = ctx;
  const hold = await findInScopeOrThrow(ctx, "hold", input.holdId);
  const plot = await findInScopeOrThrow(ctx, "plot", hold.plotId, { includeDeleted: true });
  /** The moved deadline, for its expiry job after commit. Set inside the transaction. */
  let deadline = null as HoldDeadline | null;

  const { result } = await commitOnlySuccess<ExtendResult>(ctx.db, async (tx, rollback) => {
    const site = await lockSite(tx, access, { gate: false });
    const [locked] = await tx.$queryRaw<{ active: boolean; expiresAt: Date | null; latest: Date; now: Date }[]>`
      SELECT status = 'active' AND expires_at > clock_timestamp() AS active, expires_at AS "expiresAt",
        date_trunc('milliseconds', clock_timestamp()) + make_interval(mins => ${site.tokenHoldMinutes}::int) AS latest,
        date_trunc('milliseconds', clock_timestamp()) AS now
      FROM hold
      WHERE id = ${hold.id}::uuid AND tenant_id = ${access.tenantId}::uuid AND site_id = ${access.siteId}::uuid
      FOR UPDATE`;
    if (!locked?.active || !locked.expiresAt) return rollback({ outcome: "hold_not_active", plotNumber: plot.number });
    if (input.expiresAt <= locked.expiresAt) return rollback({ outcome: "not_later", expiresAt: locked.expiresAt });
    if (input.expiresAt > locked.latest) return rollback({ outcome: "too_far", latest: locked.latest });

    const moved = await tx.$executeRaw`
      UPDATE hold SET expires_at = ${input.expiresAt}, updated_at = now(), updated_by = ${access.userId}
      WHERE id = ${hold.id}::uuid AND tenant_id = ${access.tenantId}::uuid AND status = 'active'`;
    if (moved !== 1) throw new Error("holds.extend: the locked active hold did not move");
    await tx.$executeRaw`
      INSERT INTO hold_extension (tenant_id, site_id, hold_id, from_expires_at, to_expires_at, note)
      VALUES (${access.tenantId}::uuid, ${access.siteId}::uuid, ${hold.id}::uuid, ${locked.expiresAt},
        ${input.expiresAt}, ${input.note})`;
    deadline = { holdId: hold.id, expiresAt: input.expiresAt, now: locked.now };
    return { result: { outcome: "extended", expiresAt: input.expiresAt }, changed: [] };
  });

  if (result.outcome === "extended" && deadline) {
    await enqueueHoldExpiry(ctx, deadline);
    await publishHoldsChanged(ctx);
  }
  logBooking(ctx, { action: "holds.extend", outcome: result.outcome, plotId: hold.plotId, holdId: hold.id });
  return result;
}
