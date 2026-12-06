import { forbidden, withIds } from "../../access/errors";
import { findInScopeOrThrow } from "../../access/find";
import type { BookingContext } from "../bookings/context";
import { lockSite } from "../bookings/steps";
import { commitOnlySuccess } from "../bookings/transaction";
import { logRequest, publishRequestsChanged } from "./context";
import type { RequestStatus } from "./rules";

/** `requests.withdraw`: withdrawn, or the request was no longer open (AC-13). */
export type WithdrawResult = { outcome: "withdrawn" } | { outcome: "not_open"; status: RequestStatus };

/**
 * `requests.withdraw` (AC-13): whoever sent a request, or the customer it is for, withdraws it while it is open, on a
 * site in any status. Staff see every request but withdraw only their own, so the sender or buyer is checked here
 * (FORBIDDEN `not_owner` otherwise). One conditional update; a request decided meanwhile answers `not_open`.
 */
export async function withdrawRequest(ctx: BookingContext, input: { requestId: string }): Promise<WithdrawResult> {
  const { access } = ctx;
  const by = access.userId;
  const request = await findInScopeOrThrow(ctx, "request", input.requestId);
  const buyer = await ctx.db.request.findUnique({
    where: { id: request.id },
    select: { customer: { select: { userId: true } } },
  });
  if (request.requestedBy !== by && buyer?.customer?.userId !== by) {
    throw withIds(forbidden("not_owner"), {
      userId: by,
      tenantId: access.tenantId,
      siteId: access.siteId,
      action: access.action,
    });
  }

  const { result } = await commitOnlySuccess<WithdrawResult>(ctx.db, async (tx, rollback) => {
    // No site gate (AC-13); the share lock keeps the order every request path takes: site, then request.
    await lockSite(tx, access, { gate: false });
    const [withdrawn] = await tx.$queryRaw<{ id: string }[]>`
      UPDATE request
      SET status = 'withdrawn', decided_by = ${by}, decided_at = now(), updated_at = now(), updated_by = ${by}
      WHERE id = ${request.id}::uuid AND site_id = ${access.siteId}::uuid AND tenant_id = ${access.tenantId}::uuid
        AND status = 'open'
      RETURNING id`;
    if (!withdrawn) {
      const [now] = await tx.$queryRaw<{ status: RequestStatus }[]>`
        SELECT status FROM request WHERE id = ${request.id}::uuid AND tenant_id = ${access.tenantId}::uuid`;
      return rollback({ outcome: "not_open", status: now?.status ?? "open" });
    }
    return { result: { outcome: "withdrawn" }, changed: [] };
  });

  if (result.outcome === "withdrawn") await publishRequestsChanged(ctx);
  logRequest(ctx, {
    action: "requests.withdraw",
    outcome: result.outcome,
    requestId: request.id,
    plotId: request.plotId ?? undefined,
  });
  return result;
}
