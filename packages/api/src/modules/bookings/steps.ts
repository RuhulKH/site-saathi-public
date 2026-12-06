import { Prisma, setAuditContext, type PlotStatus, type SiteStatus, type Transaction } from "@site-saathi/db";

import { notFound } from "../../access/errors";
import { modeFor } from "../../access/policy";
import type { SiteAccess } from "../../access/resolver";
import { auditContextOf } from "../../index";
import type { PlotStatusEvent } from "../../lib/events";
import { isRequestable, REQUESTABLE_STATUSES } from "../plots/set-aside-rules";
import { BookingError } from "./errors";
import { OPEN_SITE_STATUSES } from "./rules";

// The statements every hold and booking transaction shares (spec 0005, "Transactions and lock order").
// Locks are taken in one order everywhere: the site row (FOR SHARE), the customer row, plot rows in
// ascending id, hold rows, then number_sequence rows. Raw SQL is not filtered by the scoped client,
// so every statement binds tenant_id and site_id from ctx.access (spec 0004).
//
// Spec 0016: hold deadlines are set and compared on Postgres's clock at the moment of the statement
// (`clock_timestamp()`, stored to the millisecond like every booking clock), never `now()`, the transaction's start:
// a booking that waited on a lock past a hold's deadline must find it passed (AC-3).

type Scope = Pick<SiteAccess, "tenantId" | "siteId">;

export type LockedSite = {
  status: SiteStatus;
  code: string;
  /** The transaction's Postgres now(): the financial year of its receipt numbers. */
  now: Date;
  /** Spec 0016: the site's hold rules, read under the site lock, so a save lands wholly before or after a hold. */
  holdMinutes: number;
  tokenHoldMinutes: number;
  /** Null: the site takes no tokens. */
  tokenPaise: bigint | null;
  brokerHoldCap: number;
};

/**
 * Locks the site row FOR SHARE (it also keeps #15 from changing the code mid booking) and reads its
 * status and code. With `gate`, a site that is not `pre_launch` or `launched` is `site_not_open` (AC-14).
 */
export async function lockSite(tx: Transaction, scope: Scope, { gate }: { gate: boolean }): Promise<LockedSite> {
  const [site] = await tx.$queryRaw<LockedSite[]>`
    SELECT status, code, now() AS now, hold_minutes AS "holdMinutes", token_hold_minutes AS "tokenHoldMinutes",
      token_paise AS "tokenPaise", broker_hold_cap AS "brokerHoldCap"
    FROM site
    WHERE id = ${scope.siteId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND deleted_at IS NULL
    FOR SHARE`;
  // The resolver saw the site a moment ago; it was soft deleted since.
  if (!site) throw notFound();
  if (gate && !(OPEN_SITE_STATUSES as readonly SiteStatus[]).includes(site.status))
    throw new BookingError("site_not_open");
  return site;
}

/**
 * Locks the site row FOR UPDATE: map and price list publishes serialize with each other, and holds and
 * bookings (FOR SHARE) wait for them, so a booking never sees a half published state (specs 0007, 0010).
 */
export async function lockSiteForUpdate(tx: Transaction, scope: Scope): Promise<{ status: SiteStatus }> {
  const [site] = await tx.$queryRaw<{ status: SiteStatus }[]>`
    SELECT status::text AS status FROM site
    WHERE id = ${scope.siteId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND deleted_at IS NULL
    FOR UPDATE`;
  if (!site) throw notFound();
  return site;
}

/** Locks a live customer row of the tenant. False when there is none. */
export async function lockCustomer(tx: Transaction, scope: Scope, customerId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM customer
    WHERE id = ${customerId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND deleted_at IS NULL
    FOR UPDATE`;
  return rows.length > 0;
}

/**
 * An active hold, with the price list it began under (spec 0010, AC-12): null when none was in force. `restoreStatus`
 * is the set aside status its plot returns to when the hold ends (spec 0014), else null.
 */
export type ActiveHold = {
  id: string;
  plotId: string;
  plotNumber: string;
  priceListId: string | null;
  restoreStatus: PlotStatus | null;
  /** The broker credited for it (spec 0014: a broker's approved request), copied into its booking. */
  brokerId: string | null;
};

/**
 * The customer's active holds on the site, oldest first, each with its plot number. Read after the customer lock. A hold
 * past its deadline is left out even before expiry commits (spec 0016, AC-3): it no longer counts toward the buyer cap,
 * and a booking cannot convert it.
 */
export function activeHoldsOf(tx: Transaction, scope: Scope, customerId: string): Promise<ActiveHold[]> {
  return tx.$queryRaw<ActiveHold[]>`
    SELECT h.id, h.plot_id AS "plotId", p.number AS "plotNumber", h.price_list_id AS "priceListId",
      h.restore_status AS "restoreStatus", h.broker_id AS "brokerId"
    FROM hold h JOIN plot p ON p.id = h.plot_id
    WHERE h.tenant_id = ${scope.tenantId}::uuid AND h.site_id = ${scope.siteId}::uuid
      AND h.customer_id = ${customerId}::uuid AND h.status = 'active' AND h.expires_at > clock_timestamp()
    ORDER BY h.created_at, h.id`;
}

/**
 * A hold has ended (spec 0016, "Transactions and locks"): it is no longer active, or its deadline has passed even if its
 * expiry has not committed yet, so a stopped worker never keeps a token from being refunded or applied. For raw SQL with
 * the hold aliased `h`.
 */
export const holdEndedSql = Prisma.sql`(h.status <> 'active' OR h.expires_at <= clock_timestamp())`;

/** The same rule as a Prisma filter on a hold, with `now` read from Postgres by the caller. */
export function holdEndedWhere(now: Date) {
  return { OR: [{ status: { not: "active" as const } }, { expiresAt: { lte: now } }] };
}

/** Locks plot rows of the site in ascending id, so two transactions never wait on each other in a circle. */
export async function lockPlots(tx: Transaction, scope: Scope, plotIds: readonly string[]): Promise<void> {
  const ids = [...new Set(plotIds)].toSorted();
  await tx.$queryRaw`
    SELECT id FROM plot
    WHERE id = ANY(${ids}::uuid[]) AND tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid
    ORDER BY id
    FOR UPDATE`;
}

/** Locks hold rows of the site in ascending id. */
export async function lockHolds(tx: Transaction, scope: Scope, holdIds: readonly string[]): Promise<void> {
  const ids = [...new Set(holdIds)].toSorted();
  if (ids.length === 0) return;
  await tx.$queryRaw`
    SELECT id FROM hold
    WHERE id = ANY(${ids}::uuid[]) AND tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid
    ORDER BY id
    FOR UPDATE`;
}

/**
 * Where a direct hold or booking may take a plot from (spec 0014, AC-15): a builder admin (or the super admin) also
 * from Reserved or Owner share, skipping the request; everyone else only from Available.
 */
export function directSourcesOf(access: Pick<SiteAccess, "roles" | "isSuperAdmin">): readonly PlotStatus[] {
  return access.isSuperAdmin || modeFor(access.roles, "booking.book_reserved").mode === "all"
    ? ["available", ...REQUESTABLE_STATUSES]
    : ["available"];
}

/**
 * Before a direct write that may take a set aside plot: locks the plot row and, when it is Reserved or Owner share,
 * files the transaction's audit entries under `booking.book_reserved` (spec 0014, AC-21). Returns whether it was.
 */
export async function labelSetAsideTake(
  tx: Transaction,
  access: SiteAccess,
  { plotId, requestId }: { plotId: string; requestId: string },
): Promise<boolean> {
  const [locked] = await tx.$queryRaw<{ status: PlotStatus }[]>`
    SELECT status FROM plot
    WHERE id = ${plotId}::uuid AND site_id = ${access.siteId}::uuid AND tenant_id = ${access.tenantId}::uuid
      AND deleted_at IS NULL
    FOR UPDATE`;
  if (!locked || !isRequestable(locked.status)) return false;
  await setAuditContext(tx, { ...auditContextOf(access, requestId), action: "booking.book_reserved" });
  return true;
}

/** A plot row a conditional status write returned; it feeds the after commit event. */
export type PlotWrite = {
  id: string;
  number: string;
  status: PlotStatus;
  statusVersion: number;
  statusChangedAt: Date;
};

/** A conditional write that won, with the status it moved the plot from (spec 0014). */
export type PlotMove = PlotWrite & { fromStatus: PlotStatus };

/**
 * One conditional status write (spec 0001): from any of `from` to `to` on a live plot of the site, incrementing
 * `status_version` in the same statement, which also returns the status it left (`old.status`, Postgres 18). Every
 * move to Available clears the reason, note, and owner tag in that statement too, so whatever frees a plot satisfies
 * `plot_set_aside_fields` without remembering to (spec 0014). Null when it lost (zero rows): another request got
 * there first.
 */
export async function movePlot(
  tx: Transaction,
  scope: Scope,
  { plotId, from, to, by }: { plotId: string; from: PlotStatus | readonly PlotStatus[]; to: PlotStatus; by: string },
): Promise<PlotMove | null> {
  const fromList: readonly PlotStatus[] = typeof from === "string" ? [from] : from;
  const frees = to === "available";
  const [row] = await tx.$queryRaw<PlotMove[]>`
    UPDATE plot
    SET status = ${to}::"PlotStatus", status_version = status_version + 1, status_changed_at = now(),
      reserved_reason = CASE WHEN ${frees}::boolean THEN NULL ELSE reserved_reason END,
      reserved_note = CASE WHEN ${frees}::boolean THEN NULL ELSE reserved_note END,
      site_owner_id = CASE WHEN ${frees}::boolean THEN NULL ELSE site_owner_id END,
      updated_at = now(), updated_by = ${by}
    WHERE id = ${plotId}::uuid AND site_id = ${scope.siteId}::uuid AND tenant_id = ${scope.tenantId}::uuid
      AND status = ANY(${fromList}::"PlotStatus"[]) AND deleted_at IS NULL
    RETURNING id, number, status, status_version AS "statusVersion", status_changed_at AS "statusChangedAt",
      old.status AS "fromStatus"`;
  return row ?? null;
}

/** Why a conditional write on a plot lost, worded for the caller: contended (`just_taken`) or not for sale. */
export type LostPlot = { outcome: "just_taken" | "not_available"; plotNumber: string };

/**
 * After a zero row write: a live plot that is `held` or `booked` (or `available` again, released since)
 * was just taken; anything else, or no live plot, is `not_available`. Never names who took it.
 */
export async function lostPlotOutcome(
  tx: Transaction,
  scope: Scope,
  plotId: string,
  knownNumber: string,
): Promise<LostPlot> {
  const [plot] = await tx.$queryRaw<{ number: string; status: PlotStatus; deleted: boolean }[]>`
    SELECT number, status, deleted_at IS NOT NULL AS deleted FROM plot
    WHERE id = ${plotId}::uuid AND site_id = ${scope.siteId}::uuid AND tenant_id = ${scope.tenantId}::uuid`;
  const contended =
    plot && !plot.deleted && (plot.status === "held" || plot.status === "booked" || plot.status === "available");
  return { outcome: contended ? "just_taken" : "not_available", plotNumber: plot?.number ?? knownNumber };
}

/** A new hold and its deadline, with the clock reading the deadline counts from (the job's delay, spec 0016). */
export type InsertedHold = { id: string; expiresAt: Date; now: Date };

/**
 * Inserts an active manual hold; the triggers stamp and audit it (spec 0006). A hold on a plot that was set aside
 * records the status to return it to (`restoreStatus`), and one from a broker's request credits that broker (spec 0014).
 * It ends `expiresInMinutes` after Postgres's clock now (spec 0016, AC-1): the site's hold length, or with a token its
 * token length, both read by `lockSite` under the site lock. A hold that starts with a token records its amount
 * (`tokenPaise`), which the token payment written next in the transaction matches (AC-5).
 */
export async function insertHold(
  tx: Transaction,
  scope: Scope,
  {
    plotId,
    customerId,
    by,
    expiresInMinutes,
    restoreStatus = null,
    brokerId = null,
    tokenPaise = 0n,
  }: {
    plotId: string;
    customerId: string;
    by: string;
    expiresInMinutes: number;
    restoreStatus?: PlotStatus | null;
    brokerId?: string | null;
    tokenPaise?: bigint;
  },
): Promise<InsertedHold> {
  const [hold] = await tx.$queryRaw<InsertedHold[]>`
    WITH clock AS (SELECT date_trunc('milliseconds', clock_timestamp()) AS at)
    INSERT INTO hold (tenant_id, site_id, plot_id, customer_id, kind, held_by, restore_status, broker_id, expires_at,
      token_paise)
    SELECT ${scope.tenantId}::uuid, ${scope.siteId}::uuid, ${plotId}::uuid, ${customerId}::uuid, 'manual', ${by},
      ${restoreStatus}::"PlotStatus", ${brokerId}, clock.at + make_interval(mins => ${expiresInMinutes}::int), ${tokenPaise}
    FROM clock
    RETURNING id, expires_at AS "expiresAt", (SELECT at FROM clock) AS now`;
  if (!hold) throw new Error("insertHold: the insert returned no row");
  return hold;
}

/** Where a released hold's plot goes: its set aside status (spec 0014, AC-16), else Available. */
export function releaseTargetOf(released: { restoreStatus: PlotStatus | null }): PlotStatus {
  return released.restoreStatus ?? "available";
}

/** A released hold: where its plot goes back to, and its token (spec 0016), 0 with none. */
export type ReleasedHold = { restoreStatus: PlotStatus | null; tokenPaise: bigint };

/**
 * Ends an active hold as released, returning the status its plot goes back to (spec 0014) and its token, read from the
 * row it locked. Zero rows (it is no longer active, or its deadline passed and only expiry may end it, spec 0016, AC-3)
 * returns null. Staff name a reason; a customer's own release is `released_by_customer`; a desk swap is
 * `buyer_changed_mind`.
 */
export async function releaseHoldRow(
  tx: Transaction,
  scope: Scope,
  { holdId, reason, note, by }: { holdId: string; reason: string; note: string | null; by: string },
): Promise<ReleasedHold | null> {
  const [row] = await tx.$queryRaw<ReleasedHold[]>`
    UPDATE hold
    SET status = 'released', release_reason = ${reason}::"HoldReleaseReason", release_note = ${note},
      ended_at = now(), ended_by = ${by}, updated_at = now(), updated_by = ${by}
    WHERE id = ${holdId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid
      AND status = 'active' AND expires_at > clock_timestamp()
    RETURNING restore_status AS "restoreStatus", token_paise AS "tokenPaise"`;
  return row ?? null;
}

/**
 * Fills a customer's empty address and email from what staff typed; a value already saved is never
 * overwritten (AC-4). Only runs when something would change, so it writes no empty audit entry.
 */
export async function fillCustomerBlanks(
  tx: Transaction,
  scope: Scope,
  { customerId, address, email, by }: { customerId: string; address?: string; email?: string; by: string },
): Promise<void> {
  if (address === undefined && email === undefined) return;
  const typedAddress = address ?? null;
  const typedEmail = email ?? null;
  await tx.$executeRaw`
    UPDATE customer
    SET address = coalesce(address, ${typedAddress}::text), email = coalesce(email, ${typedEmail}::text),
      updated_at = now(), updated_by = ${by}
    WHERE id = ${customerId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND deleted_at IS NULL
      AND ((address IS NULL AND ${typedAddress}::text IS NOT NULL) OR (email IS NULL AND ${typedEmail}::text IS NOT NULL))`;
}

/** The live event for one plot write: ids, status, and version only, never a name (AC-15). */
export function plotEvent(siteId: string, write: PlotWrite): PlotStatusEvent {
  return {
    type: "plot.status",
    siteId,
    plotId: write.id,
    status: write.status,
    statusVersion: write.statusVersion,
    at: write.statusChangedAt.toISOString(),
  };
}
