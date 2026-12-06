import type { Transaction } from "@site-saathi/db";

import { findInScopeOrThrow } from "../../access/find";
import type { SiteAccess } from "../../access/resolver";
import { nextNumber } from "../../lib/numbering";
import { storedJson, type TokenSummary } from "../payments/schema";
import { isClientRefRace, priorPayment, type PriorPayment } from "./client-ref";
import { enqueueHoldExpiry, logBooking, publishHoldsChanged, type BookingContext, type HoldDeadline } from "./context";
import { BookingError } from "./errors";
import { financialYear, formatReceiptNumber, receiptScope } from "./numbers";
import { readReceipt, type ReceiptData } from "./receipts";
import { activeHoldsOf, holdEndedSql, lockCustomer, lockPlots, lockSite } from "./steps";
import { commitOnlySuccess } from "./transaction";

// Spec 0016: a token is a real cash payment toward a hold, with its own receipt. It stretches the hold to the site's
// token length, and the buyer's booking on the site applies it ahead of the cash (AC-4, AC-5, AC-10).

type Scope = Pick<SiteAccess, "tenantId" | "siteId">;

/** A token a booking would apply: its payment, receipt, amount, and the plot it held. */
export type UnappliedToken = { paymentId: string; receiptNumber: string; amountPaise: bigint; plotNumber: string };

/**
 * Locks every token the buyer paid on the site, in ascending id, so a refund and a booking that both want one run one
 * after the other (AC-16). The caller reads which apply in a statement of its own after this, so it sees a refund or
 * an application that committed while it waited.
 */
export async function lockTokensOf(tx: Transaction, scope: Scope, customerId: string): Promise<void> {
  await tx.$queryRaw`
    SELECT id FROM payment
    WHERE tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid AND customer_id = ${customerId}::uuid
      AND purpose = 'token' AND hold_id IS NOT NULL
    ORDER BY id
    FOR UPDATE`;
}

/**
 * The buyer's tokens on the site that a booking applies now (AC-10), oldest first: neither applied nor refunded, and
 * either their hold has ended (`holdEndedSql`, a Refund due token) or it is one this booking converts or releases.
 */
export function unappliedTokensOf(
  tx: Transaction,
  scope: Scope,
  { customerId, holdIds }: { customerId: string; holdIds: readonly string[] },
): Promise<UnappliedToken[]> {
  return tx.$queryRaw<UnappliedToken[]>`
    SELECT p.id AS "paymentId", p.receipt_number AS "receiptNumber", p.amount_paise AS "amountPaise",
      pl.number AS "plotNumber"
    FROM payment p
    JOIN hold h ON h.id = p.hold_id
    JOIN plot pl ON pl.id = h.plot_id
    WHERE p.tenant_id = ${scope.tenantId}::uuid AND p.site_id = ${scope.siteId}::uuid
      AND p.customer_id = ${customerId}::uuid AND p.purpose = 'token'
      AND NOT EXISTS (SELECT 1 FROM payment r WHERE r.refunds_payment_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM payment_allocation a WHERE a.payment_id = p.id)
      AND (${holdEndedSql} OR h.id = ANY(${[...holdIds]}::uuid[]))
    ORDER BY p.id`;
}

/** The tokens a booking would apply, as the counter lists them before Book (AC-10). */
export type QuoteTokens = { totalPaise: bigint; items: UnappliedToken[] };

const NO_TOKENS: QuoteTokens = { totalPaise: 0n, items: [] };

/**
 * `prices.quote.tokens` (AC-10): the tokens booking now would apply, read like the booking's own but without its locks.
 * Booking a hold converts that hold; Book now for the buyer with this mobile converts or releases their active holds on
 * the site. A mobile with no customer in the builder yet has none.
 */
export async function quoteTokensOf(
  tx: Transaction,
  scope: Scope,
  buyer: { holdId: string; customerId: string } | { mobile: string | undefined },
): Promise<QuoteTokens> {
  let customerId: string;
  let holdIds: string[];
  if ("holdId" in buyer) {
    customerId = buyer.customerId;
    holdIds = [buyer.holdId];
  } else {
    if (!buyer.mobile) return NO_TOKENS;
    const [customer] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM customer
      WHERE tenant_id = ${scope.tenantId}::uuid AND mobile = ${buyer.mobile} AND deleted_at IS NULL`;
    if (!customer) return NO_TOKENS;
    customerId = customer.id;
    holdIds = (await activeHoldsOf(tx, scope, customerId)).map((hold) => hold.id);
  }
  const items = await unappliedTokensOf(tx, scope, { customerId, holdIds });
  return { totalPaise: items.reduce((sum, token) => sum + token.amountPaise, 0n), items };
}

/** True when the tokens a booking would apply are exactly the ones the counter showed, by id (AC-10). */
export function sameTokens(tokens: readonly UnappliedToken[], expectedIds: readonly string[]): boolean {
  const expected = new Set(expectedIds);
  return expected.size === tokens.length && tokens.every((token) => expected.has(token.paymentId));
}

/** The next number of the site's receipt series and Postgres's clock right after it, as the token's receipt time. */
export async function receiptNumberNow(
  tx: Transaction,
  scope: Scope,
  { code, now }: { code: string; now: Date },
): Promise<{ receiptNumber: string; receivedAt: Date }> {
  const fy = financialYear(now);
  const receiptNumber = formatReceiptNumber(
    code,
    fy,
    await nextNumber(tx, { tenantId: scope.tenantId, scope: receiptScope(scope.siteId, fy) }),
  );
  const [clock] = await tx.$queryRaw<{ at: Date }[]>`SELECT date_trunc('milliseconds', clock_timestamp()) AS at`;
  if (!clock) throw new Error("tokens: clock_timestamp() returned no row");
  return { receiptNumber, receivedAt: clock.at };
}

/**
 * Inserts a token: an incoming cash payment of the site's token amount for the hold's buyer, linked to the hold, with
 * its receipt number and the frozen receipt block (AC-4). The triggers stamp and audit it.
 */
export async function insertTokenPayment(
  tx: Transaction,
  scope: Scope,
  token: {
    holdId: string;
    customerId: string;
    amountPaise: bigint;
    by: string;
    receiptNumber: string;
    receivedAt: Date;
    clientRef: string;
    summary: TokenSummary;
  },
): Promise<{ id: string }> {
  const [payment] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO payment (tenant_id, site_id, customer_id, hold_id, direction, purpose, mode, status, amount_paise,
      received_by, received_at, receipt_number, client_ref, receipt_summary)
    VALUES (${scope.tenantId}::uuid, ${scope.siteId}::uuid, ${token.customerId}::uuid, ${token.holdId}::uuid, 'incoming',
      'token', 'cash', 'cleared', ${token.amountPaise}, ${token.by}, ${token.receivedAt}, ${token.receiptNumber},
      ${token.clientRef}::uuid, ${storedJson(token.summary)}::jsonb)
    RETURNING id`;
  if (!payment) throw new Error("insertTokenPayment: the insert returned no row");
  return payment;
}

/**
 * A replay of this site's earlier token for the same `clientRef`, or `client_ref_reused` naming nothing else (AC-4).
 * Take token passes the hold it names, so a token taken on another hold never answers for this one; Hold with token
 * passes none, since its first call made the hold.
 */
export function tokenReplayOf(
  access: Scope,
  prior: PriorPayment,
  holdId?: string,
): { paymentId: string; holdId: string } {
  if (prior.siteId !== access.siteId || prior.purpose !== "token" || !prior.holdId || !prior.receiptNumber)
    throw new BookingError("client_ref_reused");
  if (holdId !== undefined && prior.holdId !== holdId) throw new BookingError("client_ref_reused");
  return { paymentId: prior.id, holdId: prior.holdId };
}

/** `holds.recordToken`: the token and its receipt, or why none was taken (spec 0016, API surface). */
export type TokenResult =
  | {
      outcome: "token_recorded";
      /** The same `clientRef` sent again: the first token, nothing new written. */
      replayed: boolean;
      payment: { id: string; receiptNumber: string };
      expiresAt: Date;
      receipt: ReceiptData;
    }
  | { outcome: "hold_not_active"; plotNumber: string }
  | { outcome: "token_exists"; receiptNumber: string }
  | { outcome: "tokens_off" };

type TokenDecided =
  | { outcome: "taken"; paymentId: string; receiptNumber: string; deadline: HoldDeadline }
  | { outcome: "replay"; paymentId: string }
  | Exclude<TokenResult, { outcome: "token_recorded" }>;

/**
 * `holds.recordToken` (AC-4): staff take the site's fixed token in cash on an active hold that has none. One
 * transaction writes the token payment with its receipt, records the amount on the hold, and moves the deadline to the
 * later of where it is and now plus the site's token length. A hold past its deadline is `hold_not_active`. After
 * commit the hold's new expiry job and `holds.changed` go out.
 */
export async function recordToken(
  ctx: BookingContext,
  input: { holdId: string; clientRef: string },
): Promise<TokenResult> {
  const { access } = ctx;
  const by = access.userId;
  const hold = await findInScopeOrThrow(ctx, "hold", input.holdId);
  const plot = await findInScopeOrThrow(ctx, "plot", hold.plotId, { includeDeleted: true });

  const decide = () =>
    commitOnlySuccess<TokenDecided>(ctx.db, async (tx, rollback) => {
      const site = await lockSite(tx, access, { gate: true });
      await lockCustomer(tx, access, hold.customerId);
      const prior = await priorPayment(tx, access, input.clientRef);
      if (prior) rollback({ outcome: "replay", ...tokenReplayOf(access, prior, hold.id) });
      await lockPlots(tx, access, [hold.plotId]);

      const [locked] = await tx.$queryRaw<{ active: boolean; tokenPaise: bigint; newExpiry: Date; now: Date }[]>`
        SELECT status = 'active' AND expires_at > clock_timestamp() AS active, token_paise AS "tokenPaise",
          greatest(expires_at, date_trunc('milliseconds', clock_timestamp())
            + make_interval(mins => ${site.tokenHoldMinutes}::int)) AS "newExpiry",
          date_trunc('milliseconds', clock_timestamp()) AS now
        FROM hold
        WHERE id = ${hold.id}::uuid AND tenant_id = ${access.tenantId}::uuid AND site_id = ${access.siteId}::uuid
        FOR UPDATE`;
      if (!locked) throw new Error("holds.recordToken: the hold the scoped read found is gone");
      if (!locked.active) return rollback({ outcome: "hold_not_active", plotNumber: plot.number });
      if (locked.tokenPaise > 0n) {
        const [existing] = await tx.$queryRaw<{ receiptNumber: string }[]>`
          SELECT receipt_number AS "receiptNumber" FROM payment WHERE hold_id = ${hold.id}::uuid`;
        if (!existing) throw new Error("holds.recordToken: a hold with a token amount has no token payment");
        return rollback({ outcome: "token_exists", receiptNumber: existing.receiptNumber });
      }
      if (site.tokenPaise === null) return rollback({ outcome: "tokens_off" });

      const { receiptNumber, receivedAt } = await receiptNumberNow(tx, access, site);
      const payment = await insertTokenPayment(tx, access, {
        holdId: hold.id,
        customerId: hold.customerId,
        amountPaise: site.tokenPaise,
        by,
        receiptNumber,
        receivedAt,
        clientRef: input.clientRef,
        summary: { kind: "token", plotNumber: plot.number, holdUntil: locked.newExpiry },
      });
      const updated = await tx.$executeRaw`
        UPDATE hold SET token_paise = ${site.tokenPaise}, expires_at = ${locked.newExpiry}, updated_at = now(),
          updated_by = ${by}
        WHERE id = ${hold.id}::uuid AND tenant_id = ${access.tenantId}::uuid AND status = 'active'`;
      if (updated !== 1) throw new Error("holds.recordToken: the locked active hold did not take the token");
      return {
        result: {
          outcome: "taken",
          paymentId: payment.id,
          receiptNumber,
          deadline: { holdId: hold.id, expiresAt: locked.newExpiry, now: locked.now },
        },
        changed: [],
      };
    });

  let decided: TokenDecided;
  try {
    decided = (await decide()).result;
  } catch (error) {
    // A duplicate that slipped past the customer lock lost on the unique index: answer it as the replay it is.
    if (!isClientRefRace(error)) throw error;
    const prior = await ctx.db.$transaction((tx) => priorPayment(tx, access, input.clientRef));
    if (!prior) throw error;
    decided = { outcome: "replay", ...tokenReplayOf(access, prior, hold.id) };
  }

  if (decided.outcome !== "taken" && decided.outcome !== "replay") {
    logBooking(ctx, { action: "holds.recordToken", outcome: decided.outcome, plotId: hold.plotId, holdId: hold.id });
    return decided;
  }

  if (decided.outcome === "taken") {
    await enqueueHoldExpiry(ctx, decided.deadline);
    await publishHoldsChanged(ctx);
  }
  const receipt = await readReceipt(ctx, decided.paymentId, decided.outcome === "taken" ? "original" : "duplicate");
  logBooking(ctx, {
    action: "holds.recordToken",
    outcome: "token_recorded",
    plotId: hold.plotId,
    holdId: hold.id,
    paymentId: decided.paymentId,
    replayed: decided.outcome === "replay",
    amountPaise: Number(receipt.amountPaise),
  });
  // A replay answers with the hold's deadline as it is now, which a later extension may have moved.
  const expiresAt =
    decided.outcome === "taken"
      ? decided.deadline.expiresAt
      : (await ctx.db.hold.findUnique({ where: { id: hold.id }, select: { expiresAt: true } }))?.expiresAt;
  if (!expiresAt) throw new Error("holds.recordToken: the token's hold has no deadline");
  return {
    outcome: "token_recorded",
    replayed: decided.outcome === "replay",
    payment: { id: decided.paymentId, receiptNumber: receipt.receiptNumber },
    expiresAt,
    receipt,
  };
}
