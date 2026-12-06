import type { PlotStatus, Request, SiteStatus, Transaction } from "@site-saathi/db";

import { forbidden, withIds } from "../../access/errors";
import { findInScopeOrThrow } from "../../access/find";
import { enqueueHoldExpiry, publishChanges, type BookingContext, type HoldDeadline } from "../bookings/context";
import { MAX_ACTIVE_HOLDS_PER_CUSTOMER, OPEN_SITE_STATUSES } from "../bookings/rules";
import { activeHoldsOf, insertHold, lockCustomer, lockPlots, lockSite, movePlot } from "../bookings/steps";
import { commitOnlySuccess, type Committed } from "../bookings/transaction";
import { closeOpenRequests } from "../plots/set-aside";
import { REQUESTABLE_STATUSES } from "../plots/set-aside-rules";
import { logRequest, publishRequestsChanged } from "./context";
import { isOwnRequest, type RequestStatus } from "./rules";
import type { DecideRequestInput } from "./schema";

/** `requests.decide`: the decision, or why the request stays as it was (AC-10 to AC-14). */
export type DecideResult =
  | { outcome: "approved"; holdId: string; plotNumber: string }
  | { outcome: "rejected" }
  | { outcome: "own_request" }
  | { outcome: "site_not_open" }
  | { outcome: "not_open"; status: RequestStatus }
  | { outcome: "hold_limit"; heldPlotNumber: string }
  | { outcome: "plot_changed"; plotNumber: string; status: PlotStatus };

type Scope = BookingContext["access"];
type Rollback = (result: DecideResult) => never;
/** A reserved plot request always names its plot and buyer (`request_reserved_plot_shape`). */
type PlotRequest = Request & { plotId: string; customerId: string };

/**
 * A land owner decides only while their live `site_owner` row on the site has the switch on and the request is
 * routed to any owner or to that row (AC-8). Read again after the site lock, which waits for an in flight owners
 * save, so a switch turned off or an owner removed mid call never slips through: FORBIDDEN `not_owner`.
 */
async function confirmGrant(tx: Transaction, scope: Scope, request: PlotRequest): Promise<void> {
  if (scope.isSuperAdmin || scope.roles.includes("builder_admin")) return;
  const [owner] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM site_owner
    WHERE site_id = ${scope.siteId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND user_id = ${scope.userId}
      AND can_approve_reserved AND deleted_at IS NULL`;
  if (owner && (request.siteOwnerId === null || request.siteOwnerId === owner.id)) return;
  throw withIds(forbidden("not_owner"), {
    userId: scope.userId,
    tenantId: scope.tenantId,
    siteId: scope.siteId,
    action: scope.action,
  });
}

/** The request's status now, read FOR UPDATE: the last lock an approval takes before its writes. */
async function lockRequestStatus(tx: Transaction, scope: Scope, requestId: string): Promise<RequestStatus> {
  const [locked] = await tx.$queryRaw<{ status: RequestStatus }[]>`
    SELECT status FROM request
    WHERE id = ${requestId}::uuid AND site_id = ${scope.siteId}::uuid AND tenant_id = ${scope.tenantId}::uuid
    FOR UPDATE`;
  if (!locked) throw new Error("requests.decide: the request the scoped read found is gone");
  return locked.status;
}

/**
 * Approve (AC-10, AC-11): the plot moves from Reserved or Owner share to Held for the request's buyer, through the
 * same conditional write and hold the counter uses. The hold records the status the plot left, so a release sends it
 * back (AC-16), is held by the approver, and credits the request's broker; its price list is the one in force now
 * (`hold_price_list_fill`). Every other open request on the plot closes as `another_approved`.
 */
async function approve(
  tx: Transaction,
  rollback: Rollback,
  scope: Scope,
  { request, note }: { request: PlotRequest; note: string | null },
): Promise<Committed<DecideResult> & { closedOthers: number; deadline: HoldDeadline }> {
  const by = scope.userId;
  const { plotId, customerId } = request;
  const site = await lockSite(tx, scope, { gate: false });
  await confirmGrant(tx, scope, request);
  if (!(OPEN_SITE_STATUSES as readonly SiteStatus[]).includes(site.status)) rollback({ outcome: "site_not_open" });
  // Only the lock matters: an open request keeps its buyer from being soft deleted.
  await lockCustomer(tx, scope, customerId);
  await lockPlots(tx, scope, [plotId]);
  const status = await lockRequestStatus(tx, scope, request.id);
  if (status !== "open") rollback({ outcome: "not_open", status });

  const held = await activeHoldsOf(tx, scope, customerId);
  const first = held[0];
  if (first && held.length >= MAX_ACTIVE_HOLDS_PER_CUSTOMER)
    rollback({ outcome: "hold_limit", heldPlotNumber: first.plotNumber });

  const write = await movePlot(tx, scope, { plotId, from: REQUESTABLE_STATUSES, to: "held", by });
  if (!write) {
    const [plot] = await tx.$queryRaw<{ number: string; status: PlotStatus }[]>`
      SELECT number, status FROM plot
      WHERE id = ${plotId}::uuid AND site_id = ${scope.siteId}::uuid AND tenant_id = ${scope.tenantId}::uuid`;
    if (!plot) throw new Error("requests.decide: the request's plot is gone");
    return rollback({ outcome: "plot_changed", plotNumber: plot.number, status: plot.status });
  }
  const hold = await insertHold(tx, scope, {
    plotId,
    customerId,
    by,
    // Spec 0016, AC-1: an approved request's hold runs on the site's hold length like any other.
    expiresInMinutes: site.holdMinutes,
    restoreStatus: write.fromStatus,
    brokerId: request.brokerId,
  });
  const approved = await tx.$executeRaw`
    UPDATE request
    SET status = 'approved', hold_id = ${hold.id}::uuid, decided_by = ${by}, decided_at = now(),
      decision_note = ${note}, updated_at = now(), updated_by = ${by}
    WHERE id = ${request.id}::uuid AND tenant_id = ${scope.tenantId}::uuid AND status = 'open'`;
  if (approved !== 1) throw new Error("requests.decide: the locked open request did not take the approval");
  const closed = await closeOpenRequests(tx, scope, { plotIds: [plotId], reason: "another_approved", by });
  return {
    result: { outcome: "approved", holdId: hold.id, plotNumber: write.number },
    changed: [write],
    closedOthers: closed.length,
    deadline: { holdId: hold.id, expiresAt: hold.expiresAt, now: hold.now },
  };
}

/**
 * Reject (AC-12): one conditional update with the reason, on a site in any status. The site row is still taken FOR
 * SHARE, so it waits for an in flight owners save before the grant is read again.
 */
async function reject(
  tx: Transaction,
  rollback: Rollback,
  scope: Scope,
  { request, note }: { request: PlotRequest; note: string },
): Promise<Committed<DecideResult>> {
  const by = scope.userId;
  await lockSite(tx, scope, { gate: false });
  await confirmGrant(tx, scope, request);
  const [rejected] = await tx.$queryRaw<{ id: string }[]>`
    UPDATE request
    SET status = 'rejected', decision_note = ${note}, decided_by = ${by}, decided_at = now(), updated_at = now(),
      updated_by = ${by}
    WHERE id = ${request.id}::uuid AND site_id = ${scope.siteId}::uuid AND tenant_id = ${scope.tenantId}::uuid
      AND status = 'open'
    RETURNING id`;
  if (!rejected) rollback({ outcome: "not_open", status: await lockRequestStatus(tx, scope, request.id) });
  return { result: { outcome: "rejected" }, changed: [] };
}

/**
 * `requests.decide` (AC-10 to AC-14): a builder admin, or a land owner the rules allow, approves a request into an
 * ordinary hold or rejects it with a reason, in one audited transaction (`reserved_booking.decide`). The request is
 * found through the scoped client, so a caller the decide rules leave out is FORBIDDEN before anything is read, and
 * nobody decides a request they sent or one for their own buyer row (`own_request`). Only a decision commits.
 */
export async function decideRequest(ctx: BookingContext, input: DecideRequestInput): Promise<DecideResult> {
  const { access } = ctx;
  const found = await findInScopeOrThrow(ctx, "request", input.requestId);
  const { plotId, customerId } = found;
  if (!plotId || !customerId) throw new Error("requests.decide: a reserved plot request without its plot or buyer");
  const request: PlotRequest = { ...found, plotId, customerId };
  const buyer = await ctx.db.request.findUnique({
    where: { id: request.id },
    select: { customer: { select: { userId: true } } },
  });

  let result: DecideResult;
  let closedOthers: number | undefined;
  /** Spec 0016: an approval's hold deadline, for its expiry job after commit. */
  let deadline = null as HoldDeadline | null;
  if (
    isOwnRequest({
      userId: access.userId,
      request: { requestedBy: request.requestedBy, buyerUserId: buyer?.customer?.userId ?? null },
    })
  ) {
    result = { outcome: "own_request" };
  } else {
    const committed = await commitOnlySuccess<DecideResult>(ctx.db, async (tx, rollback) => {
      if (input.decision === "reject") return reject(tx, rollback, access, { request, note: input.note ?? "" });
      const approved = await approve(tx, rollback, access, { request, note: input.note ?? null });
      closedOthers = approved.closedOthers;
      deadline = approved.deadline;
      return approved;
    });
    result = committed.result;
    await publishChanges(ctx, committed.changed);
    if (result.outcome === "approved" && deadline) await enqueueHoldExpiry(ctx, deadline);
    if (result.outcome === "approved" || result.outcome === "rejected") await publishRequestsChanged(ctx);
  }

  logRequest(ctx, {
    action: "requests.decide",
    decision: input.decision,
    outcome: result.outcome,
    requestId: request.id,
    plotId,
    holdId: result.outcome === "approved" ? result.holdId : undefined,
    closedOthers,
  });
  return result;
}
