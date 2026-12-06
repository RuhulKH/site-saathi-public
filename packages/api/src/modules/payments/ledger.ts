import type { BookingStatus, Transaction } from "@site-saathi/db";

import type { SiteAccess } from "../../access/resolver";
import { jsonText, priceSnapshotSchema } from "../prices/schema";
import { paidStatusOf, withAllocations, type AllocatableRow, type Allocation } from "./allocate";
import type { CalendarDate } from "./dates";
import type { InstallmentKind } from "./rules";
import { plotPriceOf, type ScheduleRow } from "./schedule";
import { customPlanSnapshotSchema, sitePlanSnapshotSchema } from "./schema";

// The statements the booking, collection, and plan change transactions share (spec 0011, "Transactions and
// lock order"): after the site row and any customer, plot, and hold locks come the booking row (FOR UPDATE),
// its installments (FOR UPDATE, ascending id), the plan template (FOR SHARE), then number_sequence. Raw SQL
// is not filtered by the scoped client, so every statement binds tenant_id and site_id from ctx.access.

type Scope = Pick<SiteAccess, "tenantId" | "siteId">;

/** A live (not superseded) installment as the transactions read it. */
export type LedgerRow = AllocatableRow & {
  bookingPlanId: string;
  kind: InstallmentKind;
  label: string | null;
  number: number | null;
  milestoneId: string | null;
};

const ROW_COLUMNS = `id, seq, booking_plan_id AS "bookingPlanId", kind::text AS kind, label, number,
  milestone_id AS "milestoneId", due_date::text AS "dueDate", amount_paise AS "amountPaise", paid_paise AS "paidPaise"`;

/** Today in Asia/Kolkata from the transaction's Postgres clock, read once per transaction (spec 0011). */
export async function todayOf(tx: Transaction): Promise<CalendarDate> {
  const [row] = await tx.$queryRaw<
    { today: string }[]
  >`SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text AS today`;
  if (!row) throw new Error("todayOf: now() returned no row");
  return row.today;
}

export type LockedBooking = {
  id: string;
  number: string;
  status: BookingStatus;
  customerId: string;
  totalPaise: bigint;
  priceSnapshot: unknown;
};

/** Locks a booking of the site FOR UPDATE: its collections and plan changes run one after another (AC-7). */
export async function lockBooking(tx: Transaction, scope: Scope, bookingId: string): Promise<LockedBooking | null> {
  const [row] = await tx.$queryRaw<LockedBooking[]>`
    SELECT id, number, status, customer_id AS "customerId", total_paise AS "totalPaise", price_snapshot AS "priceSnapshot"
    FROM booking
    WHERE id = ${bookingId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid
    FOR UPDATE`;
  return row ?? null;
}

/** A booking's plan history row. */
export type PlanRecord = {
  id: string;
  seq: number;
  source: "site_plan" | "custom_booking";
  planSnapshot: unknown;
  planDiscountPaise: bigint;
  startsOn: CalendarDate;
};

/** The booking's current plan, or null for a booking from before #12 (AC-10). */
export async function currentPlanOf(tx: Transaction, scope: Scope, bookingId: string): Promise<PlanRecord | null> {
  const [row] = await tx.$queryRaw<PlanRecord[]>`
    SELECT id, seq, source::text AS source, plan_snapshot AS "planSnapshot", plan_discount_paise AS "planDiscountPaise",
      starts_on::text AS "startsOn"
    FROM booking_plan
    WHERE booking_id = ${bookingId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid
      AND status = 'current'`;
  return row ?? null;
}

/** Locks the booking's live installments FOR UPDATE in ascending id, after the booking row. */
export function lockLiveRows(tx: Transaction, scope: Scope, bookingId: string): Promise<LedgerRow[]> {
  return tx.$queryRawUnsafe<LedgerRow[]>(
    `SELECT ${ROW_COLUMNS} FROM installment
     WHERE booking_id = $1::uuid AND tenant_id = $2::uuid AND site_id = $3::uuid AND status <> 'superseded'
     ORDER BY id
     FOR UPDATE`,
    bookingId,
    scope.tenantId,
    scope.siteId,
  );
}

/** Inserts a plan's rows for a booking, numbered from `firstSeq`, and returns them as live rows. */
export function insertRows(
  tx: Transaction,
  scope: Scope,
  {
    bookingId,
    bookingPlanId,
    firstSeq,
    rows,
  }: { bookingId: string; bookingPlanId: string; firstSeq: number; rows: readonly ScheduleRow[] },
): Promise<LedgerRow[]> {
  if (rows.length === 0) return Promise.resolve([]);
  const records = rows.map((row, index) => ({
    seq: firstSeq + index,
    kind: row.kind,
    label: row.label ?? null,
    number: row.number ?? null,
    due_date: row.dueDate,
    milestone_id: row.milestoneId ?? null,
    days_to_pay: row.daysToPay ?? null,
    amount_paise: row.amountPaise,
  }));
  return tx.$queryRawUnsafe<LedgerRow[]>(
    `INSERT INTO installment (tenant_id, site_id, booking_id, booking_plan_id, seq, kind, label, number, due_date,
       milestone_id, days_to_pay, amount_paise)
     SELECT $1::uuid, $2::uuid, $3::uuid, $4::uuid, r.seq, r.kind::"InstallmentKind", r.label, r.number, r.due_date,
       r.milestone_id, r.days_to_pay, r.amount_paise
     FROM jsonb_to_recordset($5::jsonb) AS r(seq int, kind text, label text, number int, due_date date, milestone_id uuid,
       days_to_pay int, amount_paise bigint)
     ORDER BY r.seq
     RETURNING ${ROW_COLUMNS}`,
    scope.tenantId,
    scope.siteId,
    bookingId,
    bookingPlanId,
    jsonText(records),
  );
}

/** One payment's allocations, for `writePaymentsAllocations`. */
export type PaymentAllocations = { paymentId: string; allocations: readonly Allocation[] };

/**
 * Writes a payment's allocations and moves each touched row's paid amount and status with one conditional
 * update (`paid_paise` must still be what was read; the rows are locked, so a miss is a bug). Returns the
 * rows as they are now. The deferred triggers recheck the sums at commit.
 */
export function writeAllocations<R extends LedgerRow>(
  tx: Transaction,
  scope: Scope,
  {
    paymentId,
    bookingId,
    rows,
    allocations,
    by,
  }: {
    paymentId: string;
    bookingId: string;
    rows: readonly R[];
    allocations: readonly Allocation[];
    by: string;
  },
): Promise<R[]> {
  return writePaymentsAllocations(tx, scope, { bookingId, rows, payments: [{ paymentId, allocations }], by });
}

/**
 * Writes several payments' allocations to one booking in one insert, then moves each touched row once by their
 * combined amount (spec 0016, AC-10: the tokens a booking applies ahead of its cash), with the same conditional
 * update as `writeAllocations`. Returns the rows as they are now.
 */
export async function writePaymentsAllocations<R extends LedgerRow>(
  tx: Transaction,
  scope: Scope,
  {
    bookingId,
    rows,
    payments,
    by,
  }: {
    bookingId: string;
    rows: readonly R[];
    payments: readonly PaymentAllocations[];
    by: string;
  },
): Promise<R[]> {
  const records = payments.flatMap(({ paymentId, allocations }) =>
    allocations.map((allocation) => ({
      payment_id: paymentId,
      installment_id: allocation.installmentId,
      amount_paise: allocation.amountPaise,
    })),
  );
  if (records.length === 0) return [...rows];
  await tx.$executeRawUnsafe(
    `INSERT INTO payment_allocation (tenant_id, site_id, payment_id, booking_id, installment_id, kind, amount_paise)
     SELECT $1::uuid, $2::uuid, r.payment_id, $3::uuid, r.installment_id, 'installment', r.amount_paise
     FROM jsonb_to_recordset($4::jsonb) AS r(payment_id uuid, installment_id uuid, amount_paise bigint)`,
    scope.tenantId,
    scope.siteId,
    bookingId,
    jsonText(records),
  );
  const after = withAllocations(
    rows,
    payments.flatMap((payment) => payment.allocations),
  );
  const before = new Map(rows.map((row) => [row.id, row.paidPaise]));
  const moved = after.filter((row) => row.paidPaise !== before.get(row.id));
  const updated = await tx.$queryRawUnsafe<{ id: string }[]>(
    `UPDATE installment i
     SET paid_paise = r.new_paid, status = r.status::"InstallmentStatus", updated_at = now(), updated_by = $4
     FROM jsonb_to_recordset($5::jsonb) AS r(id uuid, old_paid bigint, new_paid bigint, status text)
     WHERE i.id = r.id AND i.booking_id = $3::uuid AND i.tenant_id = $1::uuid AND i.site_id = $2::uuid
       AND i.paid_paise = r.old_paid
     RETURNING i.id`,
    scope.tenantId,
    scope.siteId,
    bookingId,
    by,
    jsonText(
      moved.map((row) => ({
        id: row.id,
        old_paid: before.get(row.id),
        new_paid: row.paidPaise,
        status: paidStatusOf(row.amountPaise, row.paidPaise),
      })),
    ),
  );
  if (updated.length !== moved.length) throw new Error("writeAllocations: a locked installment changed under its lock");
  return after;
}

/** Moves an active booking to completed once its balance is zero (spec 0003's transition). */
export async function completeBooking(tx: Transaction, scope: Scope, bookingId: string, by: string): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    UPDATE booking SET status = 'completed', updated_at = now(), updated_by = ${by}
    WHERE id = ${bookingId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid
      AND status = 'active'
    RETURNING id`;
  if (rows.length === 0) throw new Error("completeBooking: the locked booking is not active");
}

/**
 * The plot price a full payment discount is a percent of, from a booking's frozen `price_snapshot` (Value sourcing:
 * the base and premium lines); null for a booking from before #11, which has no snapshot.
 */
export function plotPriceOfSnapshot(priceSnapshot: unknown): bigint | null {
  return priceSnapshot === null ? null : plotPriceOf(priceSnapshotSchema.parse(priceSnapshot).lines);
}

/** What naming a row needs from the plan that made it: the monthly count, and its stages' frozen names. */
export type PlanNames = { count: number | null; stages: ReadonlyMap<string, string>; name: string | null };

/** Reads a plan history row's frozen copy for naming its rows (Value sourcing: row names, stage names). */
export function planNamesOf(record: Pick<PlanRecord, "source" | "planSnapshot">): PlanNames {
  if (record.source === "custom_booking") {
    customPlanSnapshotSchema.parse(record.planSnapshot);
    return { count: null, stages: new Map(), name: null };
  }
  const snapshot = sitePlanSnapshotSchema.parse(record.planSnapshot);
  return {
    count: snapshot.type === "down_payment_emi" ? snapshot.rules.count : null,
    stages: new Map(snapshot.stages.map((stage) => [stage.id, stage.name])),
    name: snapshot.name,
  };
}
