import type { Plot, PlotStatus, Transaction } from "@site-saathi/db";

import { customerOfCaller } from "../../access/customers";
import { forbidden, withIds } from "../../access/errors";
import { findInScopeOrThrow } from "../../access/find";
import { modeFor } from "../../access/policy";
import type { SiteAccess } from "../../access/resolver";
import { userNames } from "../../access/users";
import { findOrCreateCustomer } from "../../lib/customers";
import { hasLiveAllocation } from "../allocations/steps";
import { PREVIEW_MINUTES } from "../launches/rules";
import { closeOpenRequests } from "../plots/set-aside";
import { isRequestable } from "../plots/set-aside-rules";
import { instantOf } from "../prices/lists";
import { lockTokenState, notRefundDueOf, writeRefund } from "../refunds/record";
import { brokerCreditOf, publishRequestsChanged } from "../requests/context";
import { isClientRefRace, priorPayment } from "./client-ref";
import {
  enforceHoldRateLimit,
  enqueueHoldExpiry,
  logBooking,
  publishChanges,
  publishHoldsChanged,
  type BookingContext,
  type HoldDeadline,
} from "./context";
import { BookingError } from "./errors";
import { MAX_ACTIVE_HOLDS_PER_CUSTOMER, type StaffReleaseReason } from "./rules";
import type { BuyerInput, HoldCursor, HoldSort } from "./schema";
import {
  activeHoldsOf,
  directSourcesOf,
  fillCustomerBlanks,
  insertHold,
  labelSetAsideTake,
  lockCustomer,
  lockPlots,
  lockSite,
  lostPlotOutcome,
  movePlot,
  releaseHoldRow,
  releaseTargetOf,
  type LostPlot,
} from "./steps";
import { readReceipt, type ReceiptData } from "./receipts";
import { insertTokenPayment, receiptNumberNow, tokenReplayOf } from "./tokens";
import { commitOnlySuccess, type Committed } from "./transaction";

/**
 * `holds.claim` and `holds.createForBuyer`: the plot is held for the buyer, or why not. A new hold carries its deadline
 * (spec 0016, AC-1).
 */
export type HoldResult =
  | { outcome: "held"; hold: { id: string; plotId: string; plotNumber: string; expiresAt: Date } }
  | LostPlot
  | { outcome: "hold_limit"; heldPlotNumber: string };

/** `holds.claim`: a hold's result, or (spec 0018, AC-16) a customer's claim before the launch opens selection. */
export type ClaimResult = HoldResult | { outcome: "launch_not_open"; startsAt: Date };

/**
 * `holds.createForBuyer` also answers `broker_not_on_plot`: the broker staff named has no live allocation on the plot
 * (spec 0015, AC-11). Spec 0016, AC-5: Hold with token's `held` carries the token and its receipt (`replayed` when the
 * same `clientRef` came again and nothing new was written), and a site that takes no tokens answers `tokens_off`.
 */
export type BuyerHoldResult =
  | (Extract<HoldResult, { outcome: "held" }> & {
      token?: { paymentId: string; receiptNumber: string };
      receipt?: ReceiptData;
      replayed?: boolean;
    })
  | Exclude<HoldResult, { outcome: "held" }>
  | { outcome: "broker_not_on_plot" }
  | { outcome: "tokens_off" }
  /** Spec 0016, AC-12: a broker's own hold when as many active holds already credit them on the site. */
  | { outcome: "broker_hold_cap"; cap: number };

/** What Hold for a buyer's transaction decides; a token replay is read back after it. */
type BuyerDecided =
  | HoldResult
  | { outcome: "broker_not_on_plot" | "tokens_off" }
  | { outcome: "broker_hold_cap"; cap: number }
  | { outcome: "token_replay"; paymentId: string; holdId: string };

/**
 * `holds.release`: released, with the refund Refund now wrote (spec 0016, AC-7), or why not: no longer active (with
 * the plot number, like booking, Take token, and Extend, AC-3), or a token hold its buyer or broker may not release
 * (`token_paid`, release at the counter).
 */
export type ReleaseResult =
  | { outcome: "released"; refund?: { paymentId: string; receiptNumber: string; receipt: ReceiptData } }
  | { outcome: "hold_not_active"; plotNumber: string }
  | { outcome: "token_paid" };

type ReleaseDecided =
  | { outcome: "released"; tokenPaise: bigint; refund: { paymentId: string } | null }
  | Exclude<ReleaseResult, { outcome: "released" }>;

/**
 * The plot the call names, on the call's site, soft deleted or not (a removed plot answers
 * `not_available`, not NOT_FOUND). In mode `own` the ownership rules apply: a broker's `allocated_plot` matches
 * only a plot with a live allocation for them (spec 0015), so any other plot is FORBIDDEN `not_owner` (AC-9).
 */
function plotOfCall(ctx: BookingContext, plotId: string): Promise<Plot> {
  return findInScopeOrThrow(ctx, "plot", plotId, { includeDeleted: true });
}

/**
 * Claim steps 3 to 5, shared with the staff hold, after the site and customer locks: the hold cap,
 * the conditional write `available → held`, and the hold row. With `direct`, a builder admin's hold for a buyer may
 * also take a Reserved or Owner share plot (spec 0014, AC-15): the hold records the status to return it to, the
 * plot's open requests close as `another_approved`, and the writes are audited as `booking.book_reserved`.
 * `brokerId` is the broker the hold credits (spec 0015), copied into its booking. The hold ends `expiresInMinutes`
 * from now (spec 0016, AC-1); the deadline comes back for the job the caller enqueues after commit.
 */
async function holdForCustomer(
  tx: Transaction,
  rollback: (result: HoldResult) => never,
  access: SiteAccess,
  {
    plot,
    customerId,
    expiresInMinutes,
    direct,
    brokerId = null,
    tokenPaise = 0n,
  }: {
    plot: Plot;
    customerId: string;
    expiresInMinutes: number;
    direct?: { requestId: string };
    brokerId?: string | null;
    /** Spec 0016, AC-5: the token the hold starts with. */
    tokenPaise?: bigint;
  },
): Promise<Committed<HoldResult> & { closedRequests: number; deadline: HoldDeadline }> {
  const held = await activeHoldsOf(tx, access, customerId);
  const first = held[0];
  if (first && held.length >= MAX_ACTIVE_HOLDS_PER_CUSTOMER)
    rollback({ outcome: "hold_limit", heldPlotNumber: first.plotNumber });

  const from = direct ? directSourcesOf(access) : ["available" as const];
  if (direct && from.length > 1) await labelSetAsideTake(tx, access, { plotId: plot.id, requestId: direct.requestId });
  const write = await movePlot(tx, access, { plotId: plot.id, from, to: "held", by: access.userId });
  if (!write) rollback(await lostPlotOutcome(tx, access, plot.id, plot.number));

  const fromSetAside = isRequestable(write.fromStatus);
  const hold = await insertHold(tx, access, {
    plotId: plot.id,
    customerId,
    by: access.userId,
    expiresInMinutes,
    restoreStatus: fromSetAside ? write.fromStatus : null,
    brokerId,
    tokenPaise,
  });
  const closed = fromSetAside
    ? await closeOpenRequests(tx, access, { plotIds: [plot.id], reason: "another_approved", by: access.userId })
    : [];
  return {
    result: {
      outcome: "held",
      hold: { id: hold.id, plotId: write.id, plotNumber: write.number, expiresAt: hold.expiresAt },
    },
    changed: [write],
    closedRequests: closed.length,
    deadline: { holdId: hold.id, expiresAt: hold.expiresAt, now: hold.now },
  };
}

/**
 * `holds.claim` (AC-1 to AC-3): the caller holds an Available plot for their own customer row.
 * Postgres decides a race with one conditional update; only `held` commits.
 */
export async function claimHold(ctx: BookingContext, input: { plotId: string }): Promise<ClaimResult> {
  await enforceHoldRateLimit(ctx);
  const plot = await plotOfCall(ctx, input.plotId);
  const customer = await customerOfCaller(ctx.resolver, ctx.access);
  if (!customer) throw new BookingError("no_customer_profile");
  /** Spec 0016: the new hold's deadline, for its expiry job after commit. Set inside the transaction. */
  let deadline = null as HoldDeadline | null;

  // Spec 0018, AC-16: a customer (not staff, admins, or brokers) waits for the launch to open selection.
  const customerMode = ctx.access.mode !== "all" && ctx.access.roles.includes("customer");
  const { result, changed } = await commitOnlySuccess<ClaimResult>(ctx.db, async (tx, rollback) => {
    const site = await lockSite(tx, ctx.access, { gate: true });
    if (customerMode) {
      const [ahead] = await tx.$queryRaw<{ startsAt: Date }[]>`
        SELECT starts_at AS "startsAt" FROM launch
        WHERE tenant_id = ${ctx.access.tenantId}::uuid AND site_id = ${ctx.access.siteId}::uuid
          AND status = 'published'
          AND starts_at + make_interval(mins => ${PREVIEW_MINUTES}::int) > clock_timestamp()`;
      if (ahead) return rollback({ outcome: "launch_not_open", startsAt: ahead.startsAt });
    }
    // Soft deleted since the read above.
    if (!(await lockCustomer(tx, ctx.access, customer.id))) throw new BookingError("no_customer_profile");
    const held = await holdForCustomer(tx, rollback, ctx.access, {
      plot,
      customerId: customer.id,
      expiresInMinutes: site.holdMinutes,
    });
    deadline = held.deadline;
    return held;
  });

  await publishChanges(ctx, changed);
  if (result.outcome === "held" && deadline) await enqueueHoldExpiry(ctx, deadline);
  logBooking(ctx, {
    action: "holds.claim",
    outcome: result.outcome,
    plotId: plot.id,
    holdId: result.outcome === "held" ? result.hold.id : undefined,
  });
  return result;
}

/**
 * `holds.createForBuyer` (AC-4): staff hold an Available plot for a walk in buyer found by mobile.
 * A known mobile keeps its saved name; a typed address or email fills only blanks. Anything but
 * `held` rolls back the customer row too. A builder admin may also hold a Reserved or Owner share plot (spec 0014,
 * AC-15); for staff such a plot is `not_available`, and they send a request instead.
 *
 * Spec 0015: a broker holds only their own live allocated Available plot, credited to them (AC-8, AC-9). They share
 * the customers' per minute hold limit; the scoped read applies `allocated_plot`, and the transaction checks the live
 * row again under the plot lock, so an allocation ended a moment ago refuses the hold with FORBIDDEN `not_owner` (a
 * denial row, nothing written). Staff may credit one of the plot's live brokers (`brokerId`, AC-11).
 *
 * Spec 0016, AC-5: with `token` (Hold with token, staff and builder admins only), the hold starts on the site's token
 * length and the same transaction writes the token payment of the site's amount with its receipt. The same
 * `clientRef` again returns the first hold, token, and receipt as `replayed`.
 */
export async function holdForBuyer(
  ctx: BookingContext,
  input: { plotId: string; buyer: BuyerInput; brokerId?: string; token?: { clientRef: string } },
): Promise<BuyerHoldResult> {
  await enforceHoldRateLimit(ctx);
  const { access } = ctx;
  const { token } = input;
  // Spec 0016, AC-5: taking cash is `payment.record`'s, refused before any read or lock; brokers never take tokens.
  if (token && !access.isSuperAdmin && modeFor(access.roles, "payment.record").mode !== "all") {
    throw withIds(forbidden("no_permission"), {
      userId: access.userId,
      tenantId: access.tenantId,
      siteId: access.siteId,
      action: "payment.record",
    });
  }
  const plot = await plotOfCall(ctx, input.plotId);
  const brokerCaller = brokerCreditOf(access);
  // A broker caller is always credited themselves; a brokerId they send is ignored.
  const brokerId = brokerCaller ?? input.brokerId ?? null;
  // Spec 0014: open requests a builder admin's hold on a set aside plot closed, for the after commit event.
  let closedRequests = 0;
  /** Spec 0016: the new hold's deadline, for its expiry job after commit. Set inside the transaction. */
  let deadline = null as HoldDeadline | null;
  /** Spec 0016, AC-5: the token Hold with token wrote. Set inside the transaction. */
  let taken = null as { paymentId: string; receiptNumber: string; amountPaise: bigint } | null;

  const decide = () =>
    commitOnlySuccess<BuyerDecided>(ctx.db, async (tx, rollback) => {
      const site = await lockSite(tx, access, { gate: true });
      if (token && site.tokenPaise === null) return rollback({ outcome: "tokens_off" });
      // Spec 0016, AC-12: a broker's own hold counts every active, unexpired hold credited to them on the site. Their
      // member row is locked first, so two of their holds at once run one after the other. Staff crediting a broker
      // are not capped.
      if (brokerCaller && (await brokerHoldsOf(tx, access, brokerCaller)) >= site.brokerHoldCap)
        return rollback({ outcome: "broker_hold_cap", cap: site.brokerHoldCap });
      const { customer } = await findOrCreateCustomer(tx, {
        tenantId: access.tenantId,
        mobile: input.buyer.mobile,
        name: input.buyer.name,
        by: access.userId,
      });
      if (token) {
        // After the customer lock, so a duplicate waits for the first commit, then finds it.
        const prior = await priorPayment(tx, access, token.clientRef);
        if (prior) return rollback({ outcome: "token_replay", ...tokenReplayOf(access, prior) });
      }
      await fillCustomerBlanks(tx, access, {
        customerId: customer.id,
        address: input.buyer.address,
        email: input.buyer.email,
        by: access.userId,
      });
      if (brokerId) {
        // The plot lock comes before the allocation rows (spec 0015, "Transactions and locks"), so Allocate and Remove
        // on this plot run wholly before or after the hold (AC-16).
        await lockPlots(tx, access, [plot.id]);
        if (!(await hasLiveAllocation(tx, access, { plotId: plot.id, brokerId }))) {
          if (!brokerCaller) return rollback({ outcome: "broker_not_on_plot" });
          throw withIds(forbidden("not_owner"), {
            userId: access.userId,
            tenantId: access.tenantId,
            siteId: access.siteId,
            action: access.action,
          });
        }
      }
      const tokenPaise = token ? site.tokenPaise : null;
      const held = await holdForCustomer(tx, rollback, access, {
        plot,
        customerId: customer.id,
        expiresInMinutes: tokenPaise === null ? site.holdMinutes : site.tokenHoldMinutes,
        direct: { requestId: ctx.requestId },
        brokerId,
        tokenPaise: tokenPaise ?? 0n,
      });
      closedRequests = held.closedRequests;
      deadline = held.deadline;
      if (token && tokenPaise !== null && held.result.outcome === "held") {
        const { receiptNumber, receivedAt } = await receiptNumberNow(tx, access, site);
        const payment = await insertTokenPayment(tx, access, {
          holdId: held.result.hold.id,
          customerId: customer.id,
          amountPaise: tokenPaise,
          by: access.userId,
          receiptNumber,
          receivedAt,
          clientRef: token.clientRef,
          summary: { kind: "token", plotNumber: held.result.hold.plotNumber, holdUntil: held.result.hold.expiresAt },
        });
        taken = { paymentId: payment.id, receiptNumber, amountPaise: tokenPaise };
      }
      return held;
    });

  let committed: Committed<BuyerDecided>;
  try {
    committed = await decide();
  } catch (error) {
    // A duplicate Hold with token that slipped past the customer lock lost on the unique index: the first one's replay.
    if (!token || !isClientRefRace(error)) throw error;
    const prior = await ctx.db.$transaction((tx) => priorPayment(tx, access, token.clientRef));
    if (!prior) throw error;
    committed = { result: { outcome: "token_replay", ...tokenReplayOf(access, prior) }, changed: [] };
  }
  const { result, changed } = committed;
  const wrote = result.outcome === "held";

  await publishChanges(ctx, changed);
  if (wrote && closedRequests > 0) await publishRequestsChanged(ctx);
  if (wrote && deadline) await enqueueHoldExpiry(ctx, deadline);
  if (wrote && taken) await publishHoldsChanged(ctx);
  logBooking(ctx, {
    action: "holds.createForBuyer",
    outcome: result.outcome === "token_replay" ? "held" : result.outcome,
    plotId: plot.id,
    holdId: result.outcome === "held" ? result.hold.id : result.outcome === "token_replay" ? result.holdId : undefined,
    ...(wrote && taken ? { paymentId: taken.paymentId, replayed: false, amountPaise: Number(taken.amountPaise) } : {}),
    ...(result.outcome === "token_replay" ? { paymentId: result.paymentId, replayed: true } : {}),
  });

  if (result.outcome === "token_replay") return tokenHoldReplay(ctx, result);
  if (result.outcome !== "held" || !taken) return result;
  const receipt = await readReceipt(ctx, taken.paymentId, "original");
  return {
    ...result,
    token: { paymentId: taken.paymentId, receiptNumber: taken.receiptNumber },
    receipt,
    replayed: false,
  };
}

/** The first Hold with token for a `clientRef` sent again: its hold as it is now, its token, and a duplicate receipt. */
async function tokenHoldReplay(
  ctx: BookingContext,
  replay: { paymentId: string; holdId: string },
): Promise<BuyerHoldResult> {
  const hold = await ctx.db.hold.findUnique({
    where: { id: replay.holdId },
    select: { id: true, plotId: true, expiresAt: true, plot: { select: { number: true } } },
  });
  if (!hold?.expiresAt) throw new Error("holds.createForBuyer: a replayed token's hold has no deadline");
  const receipt = await readReceipt(ctx, replay.paymentId, "duplicate");
  return {
    outcome: "held",
    hold: { id: hold.id, plotId: hold.plotId, plotNumber: hold.plot.number, expiresAt: hold.expiresAt },
    token: { paymentId: replay.paymentId, receiptNumber: receipt.receiptNumber },
    receipt,
    replayed: true,
  };
}

/**
 * Spec 0016, AC-12: locks the broker's `site_member` row (`FOR NO KEY UPDATE`, after the site row), then counts the
 * active holds credited to them on the site whose deadline is still ahead.
 */
async function brokerHoldsOf(tx: Transaction, access: SiteAccess, brokerId: string): Promise<number> {
  await tx.$queryRaw`
    SELECT 1 FROM site_member
    WHERE tenant_id = ${access.tenantId}::uuid AND site_id = ${access.siteId}::uuid AND user_id = ${brokerId}
      AND role = 'broker' AND deleted_at IS NULL
    FOR NO KEY UPDATE`;
  const [row] = await tx.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS count FROM hold
    WHERE site_id = ${access.siteId}::uuid AND tenant_id = ${access.tenantId}::uuid AND broker_id = ${brokerId}
      AND status = 'active' AND expires_at > clock_timestamp()`;
  return row?.count ?? 0;
}

/**
 * True when the caller releases a hold as its buyer (rule `customer_self`), not as staff or as its broker (spec 0015,
 * AC-8). Only then is the release recorded as `released_by_customer`.
 */
async function releasesAsBuyer(ctx: BookingContext, customerId: string): Promise<boolean> {
  if (ctx.access.mode !== "own" || !ctx.access.ownRules.includes("customer_self")) return false;
  const buyer = await ctx.db.customer.findFirst({
    where: { id: customerId, userId: ctx.access.userId },
    select: { id: true },
  });
  return buyer !== null;
}

/**
 * `holds.release` (AC-9): staff end any active hold with a reason from the list; a customer ends only
 * their own, recorded as `released_by_customer`. A broker ends a hold credited to them with a staff reason, recorded
 * as chosen (spec 0015, AC-8). The plot returns to Available, or to the set aside status the
 * hold came from with its reason, note, and owner as they were (spec 0014, AC-16). A hold that is no longer active
 * answers `hold_not_active` with its plot number and changes nothing.
 *
 * Spec 0016, AC-7: a hold with a token is staff's and builder admins' to release; its buyer or broker get `token_paid`.
 * Staff choose Refund now (`refundNow`), which pays the token back in the same transaction, or leave it Refund due.
 * A hold past its deadline is `hold_not_active`: only its expiry ends it (AC-3).
 */
export async function releaseHold(
  ctx: BookingContext,
  input: { holdId: string; reason?: StaffReleaseReason; note?: string; refundNow?: { clientRef: string } },
): Promise<ReleaseResult> {
  await enforceHoldRateLimit(ctx);
  const { access } = ctx;
  if (input.refundNow && access.mode === "own") throw new BookingError("refund_not_allowed");
  // The own filter applies in mode `own`: someone else's hold is FORBIDDEN `not_owner`.
  const hold = await findInScopeOrThrow(ctx, "hold", input.holdId);
  const byBuyer = await releasesAsBuyer(ctx, hold.customerId);
  const reason = byBuyer ? "released_by_customer" : input.reason;
  if (!reason) throw new BookingError("release_reason_required");
  const note = byBuyer ? null : (input.note ?? null);

  const { result, changed } = await commitOnlySuccess<ReleaseDecided>(ctx.db, async (tx, rollback) => {
    // Releases skip the site gate (AC-14).
    const site = await lockSite(tx, access, { gate: false });
    // Only the lock matters here, not whether the row is live: an active hold blocks the customer's
    // soft delete, and a hold that already ended answers hold_not_active below.
    await lockCustomer(tx, access, hold.customerId);
    await lockPlots(tx, access, [hold.plotId]);
    const released = await releaseHoldRow(tx, access, { holdId: hold.id, reason, note, by: access.userId });
    if (!released) {
      // AC-3 names the plot. Read under the plot lock taken above, not through the scoped client: a buyer or broker
      // in mode `own` may hold a plot they can no longer read (an allocation that ended).
      const [plot] = await tx.$queryRaw<{ number: string }[]>`
        SELECT number FROM plot
        WHERE id = ${hold.plotId}::uuid AND tenant_id = ${access.tenantId}::uuid AND site_id = ${access.siteId}::uuid`;
      if (!plot) throw new Error("holds.release: the plot of the hold is missing");
      return rollback({ outcome: "hold_not_active", plotNumber: plot.number });
    }
    const hasToken = released.tokenPaise > 0n;
    if (hasToken && access.mode === "own") return rollback({ outcome: "token_paid" });
    if (input.refundNow && !hasToken) throw new BookingError("refund_not_allowed");

    const write = await movePlot(tx, access, {
      plotId: hold.plotId,
      from: "held",
      to: releaseTargetOf(released),
      by: access.userId,
    });
    if (!write) {
      // An active hold on a plot that is not held: the invariant broke. Roll back and say so loudly.
      const error = new Error("holds.release: the plot of an active hold is not held");
      ctx.log?.error(error, {
        booking: { brokenInvariant: "held_plot_has_active_hold", holdId: hold.id, plotId: hold.plotId },
      });
      throw error;
    }

    let refund: { paymentId: string } | null = null;
    if (input.refundNow) {
      // The token row comes after the hold in the lock order; the hold is released now, so the token is due.
      const [token] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM payment WHERE hold_id = ${hold.id}::uuid AND tenant_id = ${access.tenantId}::uuid`;
      const state = token ? await lockTokenState(tx, access, token.id) : null;
      if (!state || notRefundDueOf(state) !== null)
        throw new Error("holds.release: the token of the hold just released is not due a refund");
      refund = await writeRefund(tx, access, {
        token: state,
        code: site.code,
        now: site.now,
        by: access.userId,
        clientRef: input.refundNow.clientRef,
      });
    }
    return { result: { outcome: "released", tokenPaise: released.tokenPaise, refund }, changed: [write] };
  });

  await publishChanges(ctx, changed);
  const tokenPaise = result.outcome === "released" ? result.tokenPaise : 0n;
  if (tokenPaise > 0n) await publishHoldsChanged(ctx);
  logBooking(ctx, {
    action: "holds.release",
    outcome: result.outcome,
    plotId: hold.plotId,
    holdId: hold.id,
    ...(result.outcome === "released" && result.refund
      ? { paymentId: result.refund.paymentId, amountPaise: Number(tokenPaise) }
      : {}),
  });
  if (result.outcome !== "released") return result;
  if (!result.refund) return { outcome: "released" };
  const receipt = await readReceipt(ctx, result.refund.paymentId, "original");
  return {
    outcome: "released",
    refund: { paymentId: result.refund.paymentId, receiptNumber: receipt.receiptNumber, receipt },
  };
}

export type ActiveHoldRow = {
  id: string;
  createdAt: Date;
  /** Spec 0016: when it ends on its own. Past it, the hold shows as ending until its expiry's live event arrives. */
  expiresAt: Date;
  plot: { id: string; number: string };
  customer: { id: string; name: string; mobile: string };
  heldBy: { id: string; name: string | null };
  /** The buyer claimed it themselves (held_by is their own login). */
  heldByCustomer: boolean;
  /** Spec 0014: the set aside status the plot returns to on release (the counter marks it), else null. */
  restoreStatus: PlotStatus | null;
  /** Spec 0015: the broker the hold credits, which its booking keeps (the counter shows it read only), else null. */
  broker: { id: string; name: string | null } | null;
  /** Spec 0016, AC-4: the token taken on it, with its receipt, else null. */
  token: { paymentId: string; amountPaise: bigint; receiptNumber: string | null } | null;
  /** Spec 0016, AC-6: an admin's extensions, oldest first, only when the hold was asked for by id. */
  extensions?: HoldExtensionRow[];
};

/** One Extend of a hold: the deadline before and after, the note, who, and when. */
export type HoldExtensionRow = {
  fromExpiresAt: Date;
  toExpiresAt: Date;
  note: string;
  by: { id: string | null; name: string | null };
  at: Date;
};

/** Every active hold has a deadline (`hold_active_has_expiry`); one without means the database guard is gone. */
function deadlineOf(row: { id: string; expiresAt: Date | null }): Date {
  if (!row.expiresAt) throw new Error(`holds.listActive: active hold ${row.id} has no deadline`);
  return row.expiresAt;
}

/**
 * `holds.listActive` (AC-12, AC-18): active holds on the site, newest first, through the scoped
 * client, so each role sees only the rows `hold.view` allows (a customer, their own). Each row carries its deadline,
 * and the page Postgres's clock, so every countdown runs on the server's time (spec 0016, AC-13).
 */
export async function listActiveHolds(
  ctx: BookingContext,
  input: { plotId?: string; holdId?: string; q?: string; sort: HoldSort; cursor?: HoldCursor; limit: number },
): Promise<{ holds: ActiveHoldRow[]; nextCursor: HoldCursor | null; now: Date }> {
  const q = input.q?.trim();
  const digits = q?.replace(/\D/g, "");
  const { cursor } = input;
  // Spec 0016, AC-13: Ending soonest orders by deadline, then id, and pages after the last row's pair.
  const ending = input.sort === "ending";
  const after = !cursor
    ? []
    : "expiresAt" in cursor
      ? [{ OR: [{ expiresAt: { gt: cursor.expiresAt } }, { expiresAt: cursor.expiresAt, id: { gt: cursor.id } }] }]
      : [{ OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] }];

  const { rows, now } = await ctx.db.$transaction(async (tx) => ({
    now: await instantOf(tx),
    rows: await tx.hold.findMany({
      where: {
        status: "active",
        ...(input.plotId ? { plotId: input.plotId } : {}),
        ...(input.holdId ? { id: input.holdId } : {}),
        AND: [
          ...(q
            ? [
                {
                  OR: [
                    { plot: { is: { number: { startsWith: q, mode: "insensitive" as const } } } },
                    { customer: { is: { name: { contains: q, mode: "insensitive" as const } } } },
                    ...(digits ? [{ customer: { is: { mobile: { startsWith: digits } } } }] : []),
                  ],
                },
              ]
            : []),
          ...after,
        ],
      },
      select: {
        id: true,
        createdAt: true,
        expiresAt: true,
        heldBy: true,
        restoreStatus: true,
        brokerId: true,
        plot: { select: { id: true, number: true } },
        customer: { select: { id: true, name: true, mobile: true, userId: true } },
        tokens: { select: { id: true, amountPaise: true, receiptNumber: true }, take: 1 },
      },
      orderBy: ending ? [{ expiresAt: "asc" }, { id: "asc" }] : [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    }),
  }));
  const page = rows.slice(0, input.limit);
  // Spec 0016, AC-6: the hold view lists every extension, read only for one hold asked for by id.
  const extensions =
    input.holdId && page.length > 0
      ? await ctx.db.holdExtension.findMany({
          where: { holdId: input.holdId },
          select: { fromExpiresAt: true, toExpiresAt: true, note: true, createdBy: true, createdAt: true },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        })
      : null;
  const names = await userNames(ctx.resolver, [
    ...page.map((row) => row.heldBy),
    ...page.flatMap((row) => (row.brokerId ? [row.brokerId] : [])),
    ...(extensions ?? []).flatMap((row) => (row.createdBy ? [row.createdBy] : [])),
  ]);
  const last = page.at(-1);

  return {
    holds: page.map((row) => ({
      id: row.id,
      createdAt: row.createdAt,
      expiresAt: deadlineOf(row),
      plot: row.plot,
      customer: { id: row.customer.id, name: row.customer.name, mobile: row.customer.mobile },
      heldBy: { id: row.heldBy, name: names.get(row.heldBy) ?? null },
      heldByCustomer: row.customer.userId === row.heldBy,
      restoreStatus: row.restoreStatus,
      broker: row.brokerId ? { id: row.brokerId, name: names.get(row.brokerId) ?? null } : null,
      token: row.tokens[0]
        ? {
            paymentId: row.tokens[0].id,
            amountPaise: row.tokens[0].amountPaise,
            receiptNumber: row.tokens[0].receiptNumber,
          }
        : null,
      ...(extensions
        ? {
            extensions: extensions.map((row) => ({
              fromExpiresAt: row.fromExpiresAt,
              toExpiresAt: row.toExpiresAt,
              note: row.note,
              by: { id: row.createdBy, name: row.createdBy ? (names.get(row.createdBy) ?? null) : null },
              at: row.createdAt,
            })),
          }
        : {}),
    })),
    nextCursor:
      rows.length > input.limit && last
        ? ending
          ? { expiresAt: deadlineOf(last), id: last.id }
          : { createdAt: last.createdAt, id: last.id }
        : null,
    now,
  };
}
