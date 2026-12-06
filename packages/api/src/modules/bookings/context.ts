import type { Database } from "@site-saathi/db";

import type { RequestLog } from "../../access/log";
import type { AccessResolver, SiteAccess } from "../../access/resolver";
import type { HoldsChangedEvent } from "../../lib/events";
import type { JobProducer } from "../../lib/jobs";
import type { SiteLive } from "../../lib/live";
import { BookingError } from "./errors";
import { HOLD_EXPIRE_JOB, holdExpireJobId, type HoldExpireData } from "./jobs";
import { HOLD_ACTIONS_PER_MINUTE } from "./rules";
import { plotEvent, type PlotWrite } from "./steps";

/** What the hold and booking services take from a site procedure's context. */
export type BookingContext = {
  db: Database;
  access: SiteAccess;
  resolver: AccessResolver;
  live: SiteLive;
  log: RequestLog | null;
  requestId: string;
  /** Spec 0016: each new hold or moved deadline enqueues its `holds.expire` job after commit. */
  jobs: JobProducer;
};

/** The call's fields on the request's wide event: ids and outcome codes only, never names or mobiles. */
export type BookingLogFields = {
  action: string;
  outcome?: string;
  plotId?: string;
  holdId?: string;
  bookingId?: string;
  paymentId?: string;
  replayed?: boolean;
  /** Spec 0010: the list it priced with, whose list that was, and whether a discount was asked. Never the reason. */
  priceListId?: string;
  priceSource?: "hold" | "in_force";
  discounted?: boolean;
  /** Spec 0011: the plan it was booked on, the rows it wrote, and why a plan did not apply. */
  paymentPlanId?: string;
  planType?: string;
  rowsCreated?: number;
  planReason?: string;
  /** Spec 0016: a token's or refund's amount in whole paise, as a number (a wide event carries no bigint). */
  amountPaise?: number;
};

export function logBooking(ctx: Pick<BookingContext, "log">, fields: BookingLogFields) {
  ctx.log?.set({ booking: fields });
}

/** After commit, and only for rows the conditional writes returned: drop the snapshot, then one event per plot. */
export async function publishChanges(ctx: Pick<BookingContext, "access" | "live">, changed: readonly PlotWrite[]) {
  if (changed.length === 0) return;
  await ctx.live.publishAfterCommit(
    ctx.access.siteId,
    changed.map((write) => plotEvent(ctx.access.siteId, write)),
  );
}

/** `holds.changed` for the site (spec 0016, AC-15): the site id only. */
export function holdsChangedEvent(siteId: string): HoldsChangedEvent {
  return { type: "holds.changed", siteId, at: new Date().toISOString() };
}

/** After commit, a token, extension, refund, release, or expiry tells every open hold screen to refetch (AC-15). */
export async function publishHoldsChanged(ctx: Pick<BookingContext, "access" | "live">) {
  await ctx.live.publishAfterCommit(ctx.access.siteId, [holdsChangedEvent(ctx.access.siteId)]);
}

/** A hold's deadline as the transaction that set it read it, both from Postgres. */
export type HoldDeadline = { holdId: string; expiresAt: Date; now: Date };

/**
 * After commit: the hold's `holds.expire` job, due at its deadline (spec 0016, AC-2). The delay is the deadline less
 * Postgres's clock when it was set, so the server's own clock never shifts it. A failed enqueue logs a warning and
 * never fails the call: the minute sweep arms the job again, or ends the hold itself.
 */
export async function enqueueHoldExpiry(ctx: Pick<BookingContext, "access" | "jobs" | "log">, deadline: HoldDeadline) {
  const data: HoldExpireData = { tenantId: ctx.access.tenantId, siteId: ctx.access.siteId, holdId: deadline.holdId };
  await ctx.jobs
    .add("holds", HOLD_EXPIRE_JOB, data, holdExpireJobId(deadline.holdId, deadline.expiresAt), {
      delayMs: deadline.expiresAt.getTime() - deadline.now.getTime(),
    })
    .catch((error: unknown) =>
      ctx.log?.warn("hold expiry job not enqueued", {
        booking: { holdId: deadline.holdId, error: error instanceof Error ? error.message : String(error) },
      }),
    );
}

/** Claims and releases in mode `own` (customers) count against a per minute limit; staff never do (AC-16). */
export async function enforceHoldRateLimit(ctx: Pick<BookingContext, "access" | "live">) {
  if (ctx.access.mode !== "own") return;
  const allowed = await ctx.live.countHoldAction(ctx.access.userId, HOLD_ACTIONS_PER_MINUTE);
  if (!allowed) throw new BookingError("rate_limited");
}
