import type { Booking, Hold, Transaction } from "@site-saathi/db";

import { forbidden, withIds } from "../../access/errors";
import { findInScopeOrThrow } from "../../access/find";
import { modeFor } from "../../access/policy";
import type { SiteAccess } from "../../access/resolver";
import { findOrCreateCustomer } from "../../lib/customers";
import { hasLiveAllocation } from "../allocations/steps";
import { nextNumber } from "../../lib/numbering";
import { allocate, withAllocations } from "../payments/allocate";
import { indiaDateOf, type CalendarDate } from "../payments/dates";
import { insertRows, planNamesOf, writePaymentsAllocations } from "../payments/ledger";
import { stagesOf } from "../payments/plan-rules";
import { lockPlan, reachedDatesOf, snapshotOf, stagesById, type SitePlan } from "../payments/plans";
import { receiptSummaryOf } from "../payments/receipt-summary";
import { planSchedule, plotPriceOf, type ScheduleFailure } from "../payments/schedule";
import { storedJson } from "../payments/schema";
import { closeOpenRequests } from "../plots/set-aside";
import { isRequestable } from "../plots/set-aside-rules";
import { priceForBooking, pricingPlotOf, type Quote } from "../prices/lists";
import { publishRequestsChanged } from "../requests/context";
import { jsonText, type PriceSnapshot } from "../prices/schema";
import { logBooking, publishChanges, type BookingContext } from "./context";
import { BookingError } from "./errors";
import { bookingScope, financialYear, formatBookingNumber, formatReceiptNumber, receiptScope } from "./numbers";
import { isClientRefRace, priorPayment, type PriorPayment } from "./client-ref";
import { readReceipt, type ReceiptData } from "./receipts";
import { salePriceOf, type SalePrice } from "./sale-price";
import type { CreateBookingInput } from "./schema";
import {
  activeHoldsOf,
  directSourcesOf,
  fillCustomerBlanks,
  labelSetAsideTake,
  lockCustomer,
  lockHolds,
  lockPlots,
  lockSite,
  lostPlotOutcome,
  movePlot,
  releaseHoldRow,
  releaseTargetOf,
  type ActiveHold,
  type LostPlot,
  type PlotWrite,
} from "./steps";
import { lockTokensOf, sameTokens, unappliedTokensOf, type UnappliedToken } from "./tokens";
import { commitOnlySuccess, type Committed } from "./transaction";

/** `bookings.create`: the booking and its receipt, or why not (spec 0005, API surface). */
export type BookResult =
  | {
      outcome: "booked";
      /** The same `clientRef` sent again: the first booking, written nothing new (AC-7). */
      replayed: boolean;
      booking: { id: string; number: string };
      payment: { id: string; receiptNumber: string };
      receipt: ReceiptData;
      /** Spec 0011: `completed` when the booking amount paid the whole payable (AC-4). */
      bookingStatus: Booking["status"];
    }
  | { outcome: "hold_not_active"; plotNumber: string }
  | LostPlot
  | { outcome: "buyer_has_hold"; holdId: string; heldPlotNumber: string }
  // Spec 0010, AC-14: the price refusals, in the order they are checked.
  | { outcome: "no_price_list"; plotNumber: string }
  | { outcome: "not_priced"; plotNumber: string; reason: "rate_not_positive" | "total_too_large" }
  | { outcome: "price_changed"; plotNumber: string; quote: Quote }
  | { outcome: "discount_too_large"; listPricePaise: bigint }
  | { outcome: "amount_above_total"; totalPaise: bigint }
  // Spec 0011, AC-4: the plan refusals, in the order they are checked, all before any number is taken.
  | { outcome: "plan_not_available" }
  | { outcome: "plan_changed"; plan: SitePlan }
  | { outcome: "plan_not_applicable"; reason: ScheduleFailure }
  | { outcome: "amount_above_payable"; payablePaise: bigint }
  // Spec 0015, AC-11: the broker staff named has no live allocation on the plot, or the hold already credits another.
  | { outcome: "broker_not_on_plot" }
  | { outcome: "broker_locked"; brokerId: string }
  // Spec 0016, AC-10: the tokens that would apply are not the ones the counter showed; here are the current ones.
  | { outcome: "tokens_changed"; tokens: Omit<UnappliedToken, "plotNumber">[] };

/** What the transaction decides; the receipt is read after commit. */
type Decided =
  | {
      outcome: "booked";
      replayed: boolean;
      bookingId: string;
      bookingNumber: string;
      paymentId: string;
      receiptNumber: string;
      bookingStatus: Booking["status"];
    }
  | Exclude<BookResult, { outcome: "booked" }>;

/**
 * A replay of this site's earlier booking, or `client_ref_reused` naming nothing about another site's. A
 * `clientRef` that paid an installment (spec 0011) is reused too: it made no booking.
 */
function replayOf(access: SiteAccess, prior: PriorPayment): Decided {
  if (
    prior.siteId !== access.siteId ||
    prior.purpose !== "booking_amount" ||
    !prior.bookingId ||
    !prior.bookingNumber ||
    !prior.receiptNumber ||
    !prior.bookingStatus
  ) {
    throw new BookingError("client_ref_reused");
  }
  return {
    outcome: "booked",
    replayed: true,
    bookingId: prior.bookingId,
    bookingNumber: prior.bookingNumber,
    paymentId: prior.id,
    receiptNumber: prior.receiptNumber,
    bookingStatus: prior.bookingStatus,
  };
}

/** An invariant the locks guarantee broke: roll back and log it loudly. */
function brokenInvariant(ctx: BookingContext, name: string, ids: Record<string, string>): never {
  const error = new Error(`bookings.create: ${name}`);
  ctx.log?.error(error, { booking: { brokenInvariant: name, ...ids } });
  throw error;
}

/**
 * `bookings.create` (AC-5 to AC-8): staff book a hold, or an Available plot directly (Book now), with
 * the booking cash, in one short audited transaction that also takes the gap free booking and receipt
 * numbers. The server prices the locked plot (spec 0010, AC-14) and freezes the breakup into the
 * booking; the price the counter showed must still be the price. Only a new booking commits; a replay,
 * a refusal, or a lost race leaves nothing behind (spec 0005, "Book").
 */
export async function createBooking(ctx: BookingContext, input: CreateBookingInput): Promise<BookResult> {
  const { access } = ctx;
  const by = access.userId;
  // Spec 0010, AC-14: only `booking.discount` holders give a discount, refused before any lock. The
  // counter hiding the fields is convenience only.
  if (input.discount && !access.isSuperAdmin && modeFor(access.roles, "booking.discount").mode !== "all") {
    throw withIds(forbidden("no_permission"), {
      userId: by,
      tenantId: access.tenantId,
      siteId: access.siteId,
      action: "booking.discount",
    });
  }
  // Step 1. In mode `own` the ownership rules apply: a broker gets FORBIDDEN `not_owner` (AC-15).
  let sourceHold: Hold | null = null;
  let plotId: string;
  if (input.source.kind === "hold") {
    sourceHold = await findInScopeOrThrow(ctx, "hold", input.source.holdId);
    plotId = sourceHold.plotId;
  } else {
    plotId = input.source.plotId;
  }
  const plot = await findInScopeOrThrow(ctx, "plot", plotId, { includeDeleted: true });
  /** Which list priced it, for the wide event, also on a refusal. Set inside the transaction. */
  let priced = null as { priceListId: string; source: "hold" | "in_force" } | null;
  /** Spec 0011: the plan it was booked on, for the wide event. Ids, the type, and a count only. */
  let planned = null as { paymentPlanId: string; planType: string; rowsCreated: number } | null;
  /** Spec 0014: open requests a builder admin's Book now on a set aside plot closed, for the after commit event. */
  let closedRequests = 0;

  const book = async (tx: Transaction, rollback: (result: Decided) => never): Promise<Committed<Decided>> => {
    const site = await lockSite(tx, access, { gate: true });

    let customerId: string;
    if (sourceHold) {
      customerId = sourceHold.customerId;
      await lockCustomer(tx, access, customerId);
    } else if (input.source.kind === "direct") {
      const { buyer } = input.source;
      const { customer } = await findOrCreateCustomer(tx, {
        tenantId: access.tenantId,
        mobile: buyer.mobile,
        name: buyer.name,
        by,
      });
      await fillCustomerBlanks(tx, access, { customerId: customer.id, address: buyer.address, email: buyer.email, by });
      customerId = customer.id;
    } else {
      throw new Error("bookings.create: a hold source without its hold");
    }

    // Step 2. After the customer lock, so a concurrent duplicate waits for the first commit, then finds it.
    const prior = await priorPayment(tx, access, input.clientRef);
    if (prior) rollback(replayOf(access, prior));

    // Step 3. Which hold this booking converts, and a desk swap's other hold.
    const active = await activeHoldsOf(tx, access, customerId);
    let convert: ActiveHold | null;
    let swap: ActiveHold | null = null;
    if (sourceHold) {
      convert = active.find((hold) => hold.id === sourceHold.id) ?? null;
      if (!convert) rollback({ outcome: "hold_not_active", plotNumber: plot.number });
    } else {
      convert = active.find((hold) => hold.plotId === plot.id) ?? null;
      const other = convert ? undefined : active[0];
      if (other) {
        if (!input.releaseOtherHold)
          rollback({ outcome: "buyer_has_hold", holdId: other.id, heldPlotNumber: other.plotNumber });
        swap = other;
      }
    }

    // Step 4. Plots in ascending id, then holds, then the conditional writes.
    await lockPlots(tx, access, swap ? [plot.id, swap.plotId] : [plot.id]);
    // Spec 0015, AC-11, AC-12: the broker this booking credits, decided once. A converted hold's broker stays, even
    // after their allocation ended; staff name one only where the hold names none, and only one live on the plot now
    // (read after the plot lock and before the hold locks, the lock order).
    if (convert?.brokerId && input.brokerId && input.brokerId !== convert.brokerId)
      rollback({ outcome: "broker_locked", brokerId: convert.brokerId });
    const brokerId = convert?.brokerId ?? input.brokerId ?? null;
    if (
      brokerId &&
      brokerId !== convert?.brokerId &&
      !(await hasLiveAllocation(tx, access, { plotId: plot.id, brokerId }))
    )
      rollback({ outcome: "broker_not_on_plot" });
    await lockHolds(
      tx,
      access,
      [convert, swap].flatMap((hold) => (hold ? [hold.id] : [])),
    );
    // Spec 0014, AC-15: a builder admin's Book now may take a Reserved or Owner share plot; staff get not_available.
    const from = convert ? ("held" as const) : directSourcesOf(access);
    if (!convert && from.length > 1) await labelSetAsideTake(tx, access, { plotId: plot.id, requestId: ctx.requestId });
    const target = await movePlot(tx, access, { plotId: plot.id, from, to: "booked", by });
    if (!target)
      rollback(
        convert
          ? { outcome: "hold_not_active", plotNumber: plot.number }
          : await lostPlotOutcome(tx, access, plot.id, plot.number),
      );
    const changed: PlotWrite[] = [target];
    if (swap) {
      const released = await releaseHoldRow(tx, access, {
        holdId: swap.id,
        reason: "buyer_changed_mind",
        note: null,
        by,
      });
      // Spec 0016, AC-3: the other hold passed its deadline since step 3 read it; only its expiry may end it now.
      if (!released) rollback({ outcome: "hold_not_active", plotNumber: swap.plotNumber });
      // Spec 0014, AC-16: a hold from a set aside plot sends it back there, never through Available.
      const freed = await movePlot(tx, access, {
        plotId: swap.plotId,
        from: "held",
        to: releaseTargetOf(released),
        by,
      });
      if (!freed) brokenInvariant(ctx, "held_plot_has_active_hold", { holdId: swap.id, plotId: swap.plotId });
      changed.push(freed);
    }

    // Spec 0014, AC-15: Book now on a set aside plot closes its open requests as another_approved, in this booking.
    closedRequests =
      !convert && isRequestable(target.fromStatus)
        ? (await closeOpenRequests(tx, access, { plotIds: [plot.id], reason: "another_approved", by })).length
        : 0;

    // Step 4b (spec 0016, AC-10). The buyer's tokens on the site, locked in id order after the hold and request rows,
    // then read in a statement of their own: every one neither applied nor refunded whose hold has ended, or is the
    // hold this booking converts or releases. They must be the ones the counter showed.
    await lockTokensOf(tx, access, customerId);
    const tokens = await unappliedTokensOf(tx, access, {
      customerId,
      holdIds: [convert, swap].flatMap((hold) => (hold ? [hold.id] : [])),
    });
    if (!sameTokens(tokens, input.expectedTokenPaymentIds))
      rollback({
        outcome: "tokens_changed",
        tokens: tokens.map(({ paymentId, receiptNumber, amountPaise }) => ({ paymentId, receiptNumber, amountPaise })),
      });
    const tokenPaise = tokens.reduce((sum, token) => sum + token.amountPaise, 0n);

    // Step 5 (spec 0010, AC-12, AC-14). The plot is ours now: one pricing instant, the hold's list or else
    // the list in force then, and the locked row's area, flags, facing, and tags. Refused in this order.
    const pricingPlot = await pricingPlotOf(tx, access, plot.id);
    if (!pricingPlot) throw new Error("bookings.create: the locked plot row is missing");
    const pricing = await priceForBooking(tx, pricingPlot, convert?.priceListId ?? null);
    if (pricing.outcome === "no_price_list") rollback({ outcome: "no_price_list", plotNumber: plot.number });
    if (pricing.outcome === "not_priced")
      rollback({ outcome: "not_priced", plotNumber: plot.number, reason: pricing.reason });
    const { quote } = pricing;
    priced = { priceListId: quote.priceListId, source: pricing.source };
    if (quote.listPricePaise !== input.expectedListPricePaise)
      rollback({ outcome: "price_changed", plotNumber: plot.number, quote });
    const discountPaise = input.discount?.amountPaise ?? 0n;
    if (discountPaise >= quote.listPricePaise)
      rollback({ outcome: "discount_too_large", listPricePaise: quote.listPricePaise });
    const totalPaise = quote.listPricePaise - discountPaise;
    // Spec 0016, AC-10: the cash now and the tokens it applies together.
    if (input.amountPaise + tokenPaise > totalPaise) rollback({ outcome: "amount_above_total", totalPaise });

    // Step 5b (spec 0011, AC-4). The plan, read FOR SHARE within the site and live, at the version the counter
    // showed. Only its discount, payable, and applicability are used here; amounts never depend on the date,
    // so the pricing instant's date stands in until the booking's own date is read after the numbers.
    const plan = await lockPlan(tx, access, input.plan.planId);
    if (!plan) rollback({ outcome: "plan_not_available" });
    if (plan.version !== input.plan.expectedVersion) rollback({ outcome: "plan_changed", plan });
    const stages = await stagesById(tx, access, stagesOf(plan));
    const scheduleFrom = (startsOn: CalendarDate) =>
      planSchedule({
        plan,
        stages: reachedDatesOf(stages),
        startsOn,
        plotPricePaise: plotPriceOf(quote.lines),
        totalPaise,
      });
    const terms = scheduleFrom(indiaDateOf(pricing.pricedAt));
    if (!terms.ok) rollback({ outcome: "plan_not_applicable", reason: terms.reason });
    if (input.amountPaise + tokenPaise > terms.payablePaise)
      rollback({ outcome: "amount_above_payable", payablePaise: terms.payablePaise });

    const snapshot: PriceSnapshot = {
      v: 1,
      priceListId: quote.priceListId,
      version: quote.version,
      pricedAt: pricing.pricedAt,
      areaSqft: pricingPlot.areaSqft,
      lines: quote.lines,
      listPricePaise: quote.listPricePaise,
      discountPaise,
      totalPaise,
    };

    // Step 6. Numbers only now that every check passed, so a losing request never takes one.
    const fy = financialYear(site.now);
    const bookingNumber = formatBookingNumber(
      site.code,
      await nextNumber(tx, { tenantId: access.tenantId, scope: bookingScope(access.siteId) }),
    );
    const receiptNumber = formatReceiptNumber(
      site.code,
      fy,
      await nextNumber(tx, { tenantId: access.tenantId, scope: receiptScope(access.siteId, fy) }),
    );
    // One clock read after both numbers, so receipt times rise with receipt numbers even when bookings queue. Its
    // date in Asia/Kolkata is the day the schedule counts from (spec 0011, Value sourcing).
    const [clock] = await tx.$queryRaw<{ at: Date; startsOn: string }[]>`
      SELECT at, (at AT TIME ZONE 'Asia/Kolkata')::date::text AS "startsOn"
      FROM (SELECT date_trunc('milliseconds', clock_timestamp()) AS at) AS reading`;
    if (!clock) throw new Error("bookings.create: clock_timestamp() returned no row");
    const schedule = scheduleFrom(clock.startsOn);
    if (!schedule.ok) throw new Error("bookings.create: a plan that applied at the pricing instant no longer applies");
    const bookingStatus: Booking["status"] =
      input.amountPaise + tokenPaise === schedule.payablePaise ? "completed" : "active";

    // Step 7. The booking with its frozen price and plan, its schedule, its one booking amount payment applied
    // oldest first with the receipt's frozen schedule block, and the hold's conversion (spec 0011, AC-4). A hold's
    // broker (a broker's approved request) is credited on the booking, and so is the land owner of a plot sold from
    // Owner share, through a hold that returns it there or the admin's direct booking (spec 0014, AC-17). A Held plot
    // is never retagged, so the plot's owner now is the owner the hold came from.
    const ownerCredited = convert?.restoreStatus === "owner_share" || target.fromStatus === "owner_share";
    const [booking] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO booking (tenant_id, site_id, plot_id, customer_id, number, status, price_list_id, list_price_paise,
        discount_paise, discount_reason, total_paise, price_snapshot, broker_id, site_owner_id, booked_by, booked_at)
      VALUES (${access.tenantId}::uuid, ${access.siteId}::uuid, ${plot.id}::uuid, ${customerId}::uuid, ${bookingNumber},
        ${bookingStatus}::"BookingStatus", ${quote.priceListId}::uuid, ${quote.listPricePaise}, ${discountPaise},
        ${input.discount?.reason ?? null}, ${totalPaise}, ${jsonText(snapshot)}::jsonb, ${brokerId},
        CASE WHEN ${ownerCredited}::boolean THEN (SELECT site_owner_id FROM plot WHERE id = ${plot.id}::uuid) END, ${by},
        ${clock.at})
      RETURNING id`;
    if (!booking) throw new Error("bookings.create: the booking insert returned no row");
    const planSnapshot = snapshotOf(plan, stages);
    const [bookingPlan] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO booking_plan (tenant_id, site_id, booking_id, seq, source, payment_plan_id, plan_snapshot,
        plan_discount_paise, starts_on, assigned_by, assigned_at)
      VALUES (${access.tenantId}::uuid, ${access.siteId}::uuid, ${booking.id}::uuid, 1, 'site_plan', ${plan.id}::uuid,
        ${storedJson(planSnapshot)}::jsonb, ${schedule.discountPaise}, ${clock.startsOn}::date, ${by}, ${clock.at})
      RETURNING id`;
    if (!bookingPlan) throw new Error("bookings.create: the booking plan insert returned no row");
    const rows = await insertRows(tx, access, {
      bookingId: booking.id,
      bookingPlanId: bookingPlan.id,
      firstSeq: 1,
      rows: schedule.rows,
    });
    // Spec 0016, AC-10: each token fills the schedule oldest first, in id order, then the cash fills what is left.
    let rowsSoFar = rows;
    const tokenAllocations = tokens.map((token) => {
      const filled = allocate(rowsSoFar, token.amountPaise);
      if (!filled.ok) throw new Error("bookings.create: a token is above the schedule it was checked against");
      rowsSoFar = withAllocations(rowsSoFar, filled.allocations);
      return { paymentId: token.paymentId, allocations: filled.allocations };
    });
    const applied = allocate(rowsSoFar, input.amountPaise);
    if (!applied.ok)
      throw new Error("bookings.create: the booking amount is above the schedule it was checked against");
    const names = planNamesOf({ source: "site_plan", planSnapshot });
    const receiptSummary = receiptSummaryOf({
      allocations: applied.allocations,
      rowsAfter: withAllocations(rowsSoFar, applied.allocations),
      payablePaise: schedule.payablePaise,
      namesOf: () => names,
      tokens,
    });
    const [payment] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO payment (tenant_id, site_id, customer_id, booking_id, direction, purpose, mode, status, amount_paise,
        received_by, received_at, receipt_number, client_ref, note, receipt_summary)
      VALUES (${access.tenantId}::uuid, ${access.siteId}::uuid, ${customerId}::uuid, ${booking.id}::uuid, 'incoming',
        'booking_amount', 'cash', 'cleared', ${input.amountPaise}, ${by}, ${clock.at}, ${receiptNumber},
        ${input.clientRef}::uuid, ${input.note ?? null}, ${storedJson(receiptSummary)}::jsonb)
      RETURNING id`;
    if (!payment) throw new Error("bookings.create: the payment insert returned no row");
    await writePaymentsAllocations(tx, access, {
      bookingId: booking.id,
      rows,
      payments: [...tokenAllocations, { paymentId: payment.id, allocations: applied.allocations }],
      by,
    });
    planned = { paymentPlanId: plan.id, planType: plan.type, rowsCreated: rows.length };
    if (convert) {
      // Spec 0016, AC-3: a hold whose deadline passed while this booking waited is not converted.
      const converted = await tx.$queryRaw<{ id: string }[]>`
        UPDATE hold
        SET status = 'converted', booking_id = ${booking.id}::uuid, ended_at = now(), ended_by = ${by},
          updated_at = now(), updated_by = ${by}
        WHERE id = ${convert.id}::uuid AND tenant_id = ${access.tenantId}::uuid AND status = 'active'
          AND expires_at > clock_timestamp()
        RETURNING id`;
      if (converted.length === 0) rollback({ outcome: "hold_not_active", plotNumber: plot.number });
    }

    return {
      result: {
        outcome: "booked",
        replayed: false,
        bookingId: booking.id,
        bookingNumber,
        paymentId: payment.id,
        receiptNumber,
        bookingStatus,
      },
      changed,
    };
  };

  let committed: Committed<Decided>;
  try {
    committed = await commitOnlySuccess<Decided>(ctx.db, book);
  } catch (error) {
    // Step 8. A duplicate that slipped past the lock lost on the unique index: answer it as the replay it is.
    if (!isClientRefRace(error)) throw error;
    const prior = await ctx.db.$transaction((tx) => priorPayment(tx, access, input.clientRef));
    if (!prior) throw error;
    committed = { result: replayOf(access, prior), changed: [] };
  }

  await publishChanges(ctx, committed.changed);
  if (committed.result.outcome === "booked" && !committed.result.replayed && closedRequests > 0)
    await publishRequestsChanged(ctx);
  const { result } = committed;
  logBooking(ctx, {
    action: "bookings.create",
    outcome: result.outcome,
    plotId: plot.id,
    holdId: sourceHold?.id,
    ...(priced ? { priceListId: priced.priceListId, priceSource: priced.source } : {}),
    discounted: input.discount !== undefined,
    ...(planned && result.outcome === "booked" && !result.replayed ? planned : {}),
    ...(result.outcome === "plan_not_applicable" ? { planReason: result.reason } : {}),
    ...(result.outcome === "booked"
      ? { bookingId: result.bookingId, paymentId: result.paymentId, replayed: result.replayed }
      : {}),
  });
  if (result.outcome !== "booked") return result;

  return {
    outcome: "booked",
    replayed: result.replayed,
    booking: { id: result.bookingId, number: result.bookingNumber },
    payment: { id: result.paymentId, receiptNumber: result.receiptNumber },
    bookingStatus: result.bookingStatus,
    // The first print of a new booking is the original; a replay's is a duplicate (AC-11).
    receipt: await readReceipt(ctx, result.paymentId, result.replayed ? "duplicate" : "original"),
  };
}

export type BookingRow = SalePrice & {
  id: string;
  number: string;
  status: Booking["status"];
  bookedAt: Date;
  plot: { id: string; number: string };
  customer: { id: string; name: string; mobile: string };
  /** The booking's booking amount payment; null only for a booking from before #7. */
  bookingAmount: { paymentId: string; amountPaise: bigint; receiptNumber: string | null } | null;
};

/**
 * `bookings.list` (AC-12): the site's bookings in every status, newest first, through the scoped
 * client, so each role sees only the rows `booking.view` allows. `plotId` is the plot panel's lookup
 * of a booked plot's receipt and sale price (spec 0010, AC-11): each row carries its frozen price, and
 * its discount reason only for mode `all`.
 */
export async function listBookings(
  ctx: BookingContext,
  input: { plotId?: string; cursor?: { bookedAt: Date; id: string }; limit: number },
): Promise<{ bookings: BookingRow[]; nextCursor: { bookedAt: Date; id: string } | null }> {
  const { cursor } = input;
  const rows = await ctx.db.booking.findMany({
    where: {
      ...(input.plotId ? { plotId: input.plotId } : {}),
      ...(cursor
        ? { OR: [{ bookedAt: { lt: cursor.bookedAt } }, { bookedAt: cursor.bookedAt, id: { lt: cursor.id } }] }
        : {}),
    },
    select: {
      id: true,
      number: true,
      status: true,
      bookedAt: true,
      listPricePaise: true,
      discountPaise: true,
      totalPaise: true,
      priceSnapshot: true,
      discountReason: true,
      plot: { select: { id: true, number: true } },
      customer: { select: { id: true, name: true, mobile: true } },
      payments: {
        where: { purpose: "booking_amount", direction: "incoming", reversesPaymentId: null },
        select: { id: true, amountPaise: true, receiptNumber: true },
        orderBy: { receivedAt: "asc" },
        take: 1,
      },
    },
    orderBy: [{ bookedAt: "desc" }, { id: "desc" }],
    take: input.limit + 1,
  });
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  const showReason = ctx.access.mode === "all";
  return {
    bookings: page.map(
      ({ payments, listPricePaise, discountPaise, totalPaise, priceSnapshot, discountReason, ...row }) => {
        const payment = payments[0];
        return {
          ...row,
          ...salePriceOf({ listPricePaise, discountPaise, totalPaise, priceSnapshot, discountReason }, { showReason }),
          bookingAmount: payment
            ? { paymentId: payment.id, amountPaise: payment.amountPaise, receiptNumber: payment.receiptNumber }
            : null,
        };
      },
    ),
    nextCursor: rows.length > input.limit && last ? { bookedAt: last.bookedAt, id: last.id } : null,
  };
}
