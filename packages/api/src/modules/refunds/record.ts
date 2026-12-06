import type { Transaction } from "@site-saathi/db";

import { findInScopeOrThrow } from "../../access/find";
import type { SiteAccess } from "../../access/resolver";
import { nextNumber } from "../../lib/numbering";
import { isClientRefRace, priorPayment, type PriorPayment } from "../bookings/client-ref";
import { logBooking, publishHoldsChanged, type BookingContext } from "../bookings/context";
import { BookingError } from "../bookings/errors";
import { financialYear, formatRefundNumber, refundScope } from "../bookings/numbers";
import { readReceipt, type ReceiptData } from "../bookings/receipts";
import { holdEndedSql, lockCustomer, lockSite } from "../bookings/steps";
import { commitOnlySuccess } from "../bookings/transaction";
import { storedJson, type RefundSummary } from "../payments/schema";

// Spec 0016, AC-7, AC-9: a token whose hold ended without a booking is paid back in cash, with its own receipt from
// the site's refund series. Only the whole token, once, and never one a booking applied.

type Scope = Pick<SiteAccess, "tenantId" | "siteId">;

/** Why a token cannot be refunded now (AC-9). */
export type NotRefundDueReason = "hold_active" | "applied" | "refunded";

/** A token as a refund reads it, after its row is locked. */
export type TokenState = {
  id: string;
  customerId: string;
  amountPaise: bigint;
  receiptNumber: string;
  plotNumber: string;
  /** Its hold has ended, or passed its deadline (`holdEndedSql`). */
  ended: boolean;
  applied: boolean;
  refunded: boolean;
};

/**
 * Locks the token's payment row FOR UPDATE, then reads its state in a statement of its own, so a booking that applied
 * it or a refund that paid it back while this waited is seen (AC-16). Null when the payment is not a token of the site.
 */
export async function lockTokenState(tx: Transaction, scope: Scope, tokenId: string): Promise<TokenState | null> {
  await tx.$queryRaw`
    SELECT id FROM payment
    WHERE id = ${tokenId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid
    FOR UPDATE`;
  const [state] = await tx.$queryRaw<TokenState[]>`
    SELECT p.id, p.customer_id AS "customerId", p.amount_paise AS "amountPaise", p.receipt_number AS "receiptNumber",
      pl.number AS "plotNumber", ${holdEndedSql} AS ended,
      EXISTS (SELECT 1 FROM payment_allocation a WHERE a.payment_id = p.id) AS applied,
      EXISTS (SELECT 1 FROM payment r WHERE r.refunds_payment_id = p.id) AS refunded
    FROM payment p
    JOIN hold h ON h.id = p.hold_id
    JOIN plot pl ON pl.id = h.plot_id
    WHERE p.id = ${tokenId}::uuid AND p.tenant_id = ${scope.tenantId}::uuid AND p.site_id = ${scope.siteId}::uuid
      AND p.purpose = 'token'`;
  return state ?? null;
}

/** Why a locked token is not due a refund, or null when it is. */
export function notRefundDueOf(state: Pick<TokenState, "ended" | "applied" | "refunded">): NotRefundDueReason | null {
  if (state.refunded) return "refunded";
  if (state.applied) return "applied";
  return state.ended ? null : "hold_active";
}

/**
 * Refund steps 3 and 4 (spec 0016, "Transactions and locks"): the next number of the site's refund series, Postgres's
 * clock, and an outgoing cash refund of the token's whole amount for its buyer, with the frozen receipt block. The
 * caller holds the token's row lock. The database refuses a second refund, a larger one, and one of an applied token.
 */
export async function writeRefund(
  tx: Transaction,
  scope: Scope,
  {
    token,
    code,
    now,
    by,
    clientRef,
  }: {
    token: Pick<TokenState, "id" | "customerId" | "amountPaise" | "receiptNumber" | "plotNumber">;
    code: string;
    now: Date;
    by: string;
    clientRef: string;
  },
): Promise<{ paymentId: string; receiptNumber: string }> {
  const fy = financialYear(now);
  const receiptNumber = formatRefundNumber(
    code,
    fy,
    await nextNumber(tx, { tenantId: scope.tenantId, scope: refundScope(scope.siteId, fy) }),
  );
  const summary: RefundSummary = {
    kind: "refund",
    plotNumber: token.plotNumber,
    tokenReceiptNumber: token.receiptNumber,
  };
  const [payment] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO payment (tenant_id, site_id, customer_id, refunds_payment_id, direction, purpose, mode, status,
      amount_paise, received_by, received_at, receipt_number, client_ref, receipt_summary)
    VALUES (${scope.tenantId}::uuid, ${scope.siteId}::uuid, ${token.customerId}::uuid, ${token.id}::uuid, 'outgoing',
      'refund', 'cash', 'cleared', ${token.amountPaise}, ${by}, date_trunc('milliseconds', clock_timestamp()),
      ${receiptNumber}, ${clientRef}::uuid, ${storedJson(summary)}::jsonb)
    RETURNING id`;
  if (!payment) throw new Error("writeRefund: the insert returned no row");
  return { paymentId: payment.id, receiptNumber };
}

/** A replay of this site's refund of the same token for the same `clientRef`, or `client_ref_reused`. */
function refundReplayOf(access: Scope, prior: PriorPayment, tokenId: string): string {
  if (prior.siteId !== access.siteId || prior.purpose !== "refund" || prior.refundsPaymentId !== tokenId)
    throw new BookingError("client_ref_reused");
  return prior.id;
}

/** `refunds.record`: the refund and its receipt, or why the token is not due one (spec 0016, API surface). */
export type RefundResult =
  | { outcome: "refunded"; replayed: boolean; payment: { id: string; receiptNumber: string }; receipt: ReceiptData }
  | { outcome: "not_refund_due"; reason: NotRefundDueReason };

type RefundDecided =
  | { outcome: "written"; paymentId: string; amountPaise: bigint }
  | { outcome: "replay"; paymentId: string }
  | Extract<RefundResult, { outcome: "not_refund_due" }>;

/**
 * `refunds.record` (AC-9): staff pay back a Refund due token in cash. One transaction on a site in any status takes
 * the site, buyer, and token locks, checks the token is due (its hold ended, even if its expiry has not committed yet,
 * and it was neither applied nor refunded), and writes the refund with its number. The same `clientRef` again returns
 * the first refund. After commit, \`holds.changed\` tells open Refunds due lists.
 */
export async function recordRefund(
  ctx: BookingContext,
  input: { tokenPaymentId: string; clientRef: string },
): Promise<RefundResult> {
  const { access } = ctx;
  const token = await findInScopeOrThrow(ctx, "payment", input.tokenPaymentId);
  if (token.purpose !== "token" || !token.holdId) throw new BookingError("not_a_token");

  const decide = () =>
    commitOnlySuccess<RefundDecided>(ctx.db, async (tx, rollback) => {
      const site = await lockSite(tx, access, { gate: false });
      await lockCustomer(tx, access, token.customerId);
      const prior = await priorPayment(tx, access, input.clientRef);
      if (prior) return rollback({ outcome: "replay", paymentId: refundReplayOf(access, prior, token.id) });
      const state = await lockTokenState(tx, access, token.id);
      if (!state) throw new Error("refunds.record: the token the scoped read found is gone");
      const reason = notRefundDueOf(state);
      if (reason) return rollback({ outcome: "not_refund_due", reason });
      const refund = await writeRefund(tx, access, {
        token: state,
        code: site.code,
        now: site.now,
        by: access.userId,
        clientRef: input.clientRef,
      });
      return {
        result: { outcome: "written", paymentId: refund.paymentId, amountPaise: state.amountPaise },
        changed: [],
      };
    });

  let decided: RefundDecided;
  try {
    decided = (await decide()).result;
  } catch (error) {
    // A duplicate that slipped past the buyer's lock lost on the unique index: answer it as the replay it is.
    if (!isClientRefRace(error)) throw error;
    const prior = await ctx.db.$transaction((tx) => priorPayment(tx, access, input.clientRef));
    if (!prior) throw error;
    decided = { outcome: "replay", paymentId: refundReplayOf(access, prior, token.id) };
  }

  if (decided.outcome === "not_refund_due") {
    logBooking(ctx, { action: "refunds.record", outcome: decided.outcome, paymentId: token.id });
    return decided;
  }
  if (decided.outcome === "written") await publishHoldsChanged(ctx);
  const receipt = await readReceipt(ctx, decided.paymentId, decided.outcome === "written" ? "original" : "duplicate");
  logBooking(ctx, {
    action: "refunds.record",
    outcome: "refunded",
    holdId: token.holdId,
    paymentId: decided.paymentId,
    replayed: decided.outcome === "replay",
    amountPaise: Number(receipt.amountPaise),
  });
  return {
    outcome: "refunded",
    replayed: decided.outcome === "replay",
    payment: { id: decided.paymentId, receiptNumber: receipt.receiptNumber },
    receipt,
  };
}
