import type { Booking, Transaction } from "@site-saathi/db";

import { findInScopeOrThrow } from "../../access/find";
import type { SiteAccess } from "../../access/resolver";
import { nextNumber } from "../../lib/numbering";
import { isClientRefRace } from "../bookings/client-ref";
import type { BookingContext } from "../bookings/context";
import { BookingError } from "../bookings/errors";
import { financialYear, formatReceiptNumber, receiptScope } from "../bookings/numbers";
import { readReceipt, type ReceiptData } from "../bookings/receipts";
import { lockSite } from "../bookings/steps";
import { commitOnlySuccess, type Committed } from "../bookings/transaction";
import { allocate, balanceOf, withAllocations } from "./allocate";
import {
  completeBooking,
  currentPlanOf,
  lockBooking,
  lockLiveRows,
  planNamesOf,
  writeAllocations,
  type PlanNames,
} from "./ledger";
import { receiptSummaryOf } from "./receipt-summary";
import { storedJson, type CollectInput } from "./schema";

/** `payments.collect` (AC-5): the payment and its receipt, or why not. */
export type CollectResult =
  | {
      outcome: "collected";
      /** The same `clientRef` sent again for this booking: the first payment, written nothing new. */
      replayed: boolean;
      payment: { id: string; receiptNumber: string };
      receipt: ReceiptData;
      bookingStatus: Booking["status"];
    }
  | { outcome: "booking_not_active"; status: Booking["status"] }
  | { outcome: "no_plan" }
  | { outcome: "amount_above_balance"; balancePaise: bigint };

type Decided =
  | {
      outcome: "collected";
      replayed: boolean;
      paymentId: string;
      receiptNumber: string;
      bookingStatus: Booking["status"];
      rowsSettled: number;
    }
  | Exclude<CollectResult, { outcome: "collected" }>;

type PriorPayment = {
  id: string;
  bookingId: string | null;
  receiptNumber: string | null;
  purpose: string;
  bookingStatus: Booking["status"] | null;
};

/** The payment this `clientRef` already made anywhere in the tenant: raw SQL, so no site filter hides it. */
async function priorPayment(tx: Transaction, access: SiteAccess, clientRef: string): Promise<PriorPayment | null> {
  const [row] = await tx.$queryRaw<PriorPayment[]>`
    SELECT p.id, p.booking_id AS "bookingId", p.receipt_number AS "receiptNumber", p.purpose::text AS purpose,
      b.status AS "bookingStatus"
    FROM payment p LEFT JOIN booking b ON b.id = p.booking_id
    WHERE p.tenant_id = ${access.tenantId}::uuid AND p.client_ref = ${clientRef}::uuid`;
  return row ?? null;
}

/** The first collection with this `clientRef` on this booking, or `client_ref_reused` for anything else. */
function replayOf(bookingId: string, prior: PriorPayment): Decided {
  if (prior.bookingId !== bookingId || prior.purpose !== "installment" || !prior.receiptNumber || !prior.bookingStatus)
    throw new BookingError("client_ref_reused");
  return {
    outcome: "collected",
    replayed: true,
    paymentId: prior.id,
    receiptNumber: prior.receiptNumber,
    bookingStatus: prior.bookingStatus,
    rowsSettled: 0,
  };
}

/**
 * `payments.collect` (AC-5 to AC-7): staff take cash toward an active booking that has a plan. One audited
 * transaction locks the booking, applies the money oldest first, takes the next gap free receipt number, and
 * writes the payment with its frozen receipt block, its allocations, and the rows' new paid amounts; the
 * booking completes in the same transaction when its balance reaches zero. A replay, a refusal, or a lost
 * race leaves nothing behind.
 */
export async function collectPayment(ctx: BookingContext, input: CollectInput): Promise<CollectResult> {
  const { access } = ctx;
  const by = access.userId;
  // Ids from input are read in scope first: another site's or builder's booking is FORBIDDEN or NOT_FOUND.
  const scoped = await findInScopeOrThrow(ctx, "booking", input.bookingId);

  const collect = async (tx: Transaction, rollback: (result: Decided) => never): Promise<Committed<Decided>> => {
    const site = await lockSite(tx, access, { gate: false });
    const booking = await lockBooking(tx, access, scoped.id);
    if (!booking) throw new Error("payments.collect: the booking read in scope is missing");

    // After the booking lock, so a duplicate waits for the first commit, then finds it.
    const prior = await priorPayment(tx, access, input.clientRef);
    if (prior) rollback(replayOf(booking.id, prior));

    if (booking.status !== "active") rollback({ outcome: "booking_not_active", status: booking.status });
    const plan = await currentPlanOf(tx, access, booking.id);
    if (!plan) rollback({ outcome: "no_plan" });

    const rows = await lockLiveRows(tx, access, booking.id);
    const applied = allocate(rows, input.amountPaise);
    if (!applied.ok) rollback({ outcome: "amount_above_balance", balancePaise: applied.balancePaise });

    const fy = financialYear(site.now);
    const receiptNumber = formatReceiptNumber(
      site.code,
      fy,
      await nextNumber(tx, { tenantId: access.tenantId, scope: receiptScope(access.siteId, fy) }),
    );
    const [clock] = await tx.$queryRaw<{ at: Date }[]>`SELECT date_trunc('milliseconds', clock_timestamp()) AS at`;
    if (!clock) throw new Error("payments.collect: clock_timestamp() returned no row");

    // Rows from an earlier plan keep that plan's names (Value sourcing: row names).
    const names = new Map<string, PlanNames>([[plan.id, planNamesOf(plan)]]);
    const earlier = rows.filter((row) => !names.has(row.bookingPlanId)).map((row) => row.bookingPlanId);
    if (earlier.length > 0) {
      const records = await tx.$queryRaw<
        { id: string; source: "site_plan" | "custom_booking"; planSnapshot: unknown }[]
      >`
        SELECT id, source::text AS source, plan_snapshot AS "planSnapshot" FROM booking_plan
        WHERE id = ANY(${[...new Set(earlier)]}::uuid[]) AND booking_id = ${booking.id}::uuid`;
      for (const record of records) names.set(record.id, planNamesOf(record));
    }
    const namesOf = (bookingPlanId: string): PlanNames => {
      const found = names.get(bookingPlanId);
      if (!found) throw new Error("payments.collect: a live row names a plan of another booking");
      return found;
    };

    const rowsAfter = withAllocations(rows, applied.allocations);
    const receiptSummary = receiptSummaryOf({
      allocations: applied.allocations,
      rowsAfter,
      payablePaise: booking.totalPaise - plan.planDiscountPaise,
      namesOf,
    });
    const [payment] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO payment (tenant_id, site_id, customer_id, booking_id, direction, purpose, mode, status, amount_paise,
        received_by, received_at, receipt_number, client_ref, note, receipt_summary)
      VALUES (${access.tenantId}::uuid, ${access.siteId}::uuid, ${booking.customerId}::uuid, ${booking.id}::uuid,
        'incoming', 'installment', 'cash', 'cleared', ${input.amountPaise}, ${by}, ${clock.at}, ${receiptNumber},
        ${input.clientRef}::uuid, ${input.note ?? null}, ${storedJson(receiptSummary)}::jsonb)
      RETURNING id`;
    if (!payment) throw new Error("payments.collect: the payment insert returned no row");
    await writeAllocations(tx, access, {
      paymentId: payment.id,
      bookingId: booking.id,
      rows,
      allocations: applied.allocations,
      by,
    });

    const completed = balanceOf(rowsAfter) === 0n;
    if (completed) await completeBooking(tx, access, booking.id, by);
    return {
      result: {
        outcome: "collected",
        replayed: false,
        paymentId: payment.id,
        receiptNumber,
        bookingStatus: completed ? "completed" : "active",
        rowsSettled: applied.allocations.length,
      },
      changed: [],
    };
  };

  let committed: Committed<Decided>;
  try {
    committed = await commitOnlySuccess<Decided>(ctx.db, collect);
  } catch (error) {
    // A duplicate that slipped past the lock lost on the unique index: answer it as the replay it is.
    if (!isClientRefRace(error)) throw error;
    const prior = await ctx.db.$transaction((tx) => priorPayment(tx, access, input.clientRef));
    if (!prior) throw error;
    committed = { result: replayOf(scoped.id, prior), changed: [] };
  }

  const { result } = committed;
  ctx.log?.set({
    payments: {
      action: "payments.collect",
      outcome: result.outcome,
      bookingId: scoped.id,
      ...(result.outcome === "collected"
        ? {
            paymentId: result.paymentId,
            replayed: result.replayed,
            rowsSettled: result.rowsSettled,
            completed: result.bookingStatus === "completed",
          }
        : {}),
    },
  });
  if (result.outcome !== "collected") return result;
  return {
    outcome: "collected",
    replayed: result.replayed,
    payment: { id: result.paymentId, receiptNumber: result.receiptNumber },
    // A new collection's print is the original; a replay's is a duplicate.
    receipt: await readReceipt(ctx, result.paymentId, result.replayed ? "duplicate" : "original"),
    bookingStatus: result.bookingStatus,
  };
}
