// Price lists and payment plans for `*.pg.test.ts` (specs 0010 and 0011). `booking_priced` refuses a booking
// without its price, so every test that inserts a booking directly gives the site a published list first and
// builds the row's price columns with these. `booking_has_plan` and `booking_schedule_consistent` check every
// new booking at commit, so the same test gives it a plan (giveTestPlan) in the booking's transaction, and
// applies each incoming payment on it (allocateTestPayment) in the payment's.

import type { Database } from "../index";

/** A pg pool or client, or anything else with node-postgres' `query`. */
type PgQueryable = { query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }> };

/** A pg connection, or a Prisma client or transaction. */
type Sql = PgQueryable | Pick<Database, "$queryRawUnsafe">;

/** A pg pool: transactions need one connection of it. */
type PgPool = { connect(): Promise<PgQueryable & { release(): void }> };

/** ₹1,000 per sq.ft: the base rate a test list publishes with unless told otherwise. */
export const TEST_BASE_RATE_PAISE = 100_000n;

/** Who test lists are published by. */
export const TEST_PUBLISHER = "test:prices";

export type TestPriceListOptions = {
  /** When it takes effect; default an hour ago, so it is in force. */
  effectiveFrom?: Date;
  /** When it was published; default the earlier of `effectiveFrom` and now. */
  publishedAt?: Date;
  baseRatePaisePerSqft?: bigint;
  /** Stored as given: JSON numbers, as the schemas in `@site-saathi/api/modules/prices/schema` read them. */
  premiums?: unknown[];
  charges?: unknown[];
};

async function rowsOf<T>(sql: Sql, text: string, values: unknown[]): Promise<T[]> {
  if ("$queryRawUnsafe" in sql) return sql.$queryRawUnsafe<T[]>(text, ...values);
  return (await sql.query(text, values)).rows as T[];
}

/**
 * Gives a site a published price list straight by SQL, with chosen publish and start times (spec 0010,
 * time in tests): `price_list_flow` checks transitions, not when a publish happens, so past, in force,
 * and upcoming versions need no waiting. Inserted as a draft with the next version, then published.
 * The connection needs an audit context, as every write to an audited table does.
 */
export async function publishTestPriceList(
  sql: Sql,
  site: { tenantId: string; siteId: string },
  options: TestPriceListOptions = {},
): Promise<{ id: string; version: number }> {
  const effectiveFrom = options.effectiveFrom ?? new Date(Date.now() - 3_600_000);
  const publishedAt = options.publishedAt ?? new Date(Math.min(effectiveFrom.getTime(), Date.now()));
  const [draft] = await rowsOf<{ id: string; version: number }>(
    sql,
    `INSERT INTO price_list (tenant_id, site_id, version, base_rate_paise_per_sqft, premiums, charges)
     VALUES ($1::uuid, $2::uuid, (SELECT coalesce(max(version), 0) + 1 FROM price_list WHERE site_id = $2::uuid),
       $3::bigint, $4::jsonb, $5::jsonb)
     RETURNING id, version`,
    [
      site.tenantId,
      site.siteId,
      String(options.baseRatePaisePerSqft ?? TEST_BASE_RATE_PAISE),
      JSON.stringify(options.premiums ?? []),
      JSON.stringify(options.charges ?? []),
    ],
  );
  if (!draft) throw new Error("the test price list was not inserted");
  await rowsOf(
    sql,
    `UPDATE price_list SET status = 'published', effective_from = $2::timestamptz, published_at = $3::timestamptz,
       published_by = $4
     WHERE id = $1::uuid RETURNING id`,
    [draft.id, effectiveFrom.toISOString(), publishedAt.toISOString(), TEST_PUBLISHER],
  );
  return { id: draft.id, version: Number(draft.version) };
}

/** A one line breakup whose base line is the whole list price: enough for rows a test inserts itself. */
function snapshotOf(priceListId: string, listPricePaise: bigint, discountPaise: bigint) {
  const list = Number(listPricePaise);
  return {
    v: 1,
    priceListId,
    version: 1,
    pricedAt: new Date(0).toISOString(),
    areaSqft: "1.00",
    lines: [{ group: "base", basis: "per_sqft", ratePaisePerSqft: list, amountPaise: list }],
    listPricePaise: list,
    discountPaise: Number(discountPaise),
    totalPaise: list - Number(discountPaise),
  };
}

/**
 * A booking's price fields for a Prisma `booking.create`: the list, a list price of `totalPaise` plus
 * the discount, and a snapshot that agrees. A discount needs its own `discountReason`.
 */
export function testBookingPrice(priceListId: string, totalPaise: bigint, discountPaise = 0n) {
  const listPricePaise = totalPaise + discountPaise;
  return {
    priceListId,
    listPricePaise,
    discountPaise,
    priceSnapshot: snapshotOf(priceListId, listPricePaise, discountPaise),
  };
}

/** The same as raw SQL columns, for tests that insert with `INSERT INTO booking (...)`. */
export function testBookingPriceColumns(priceListId: string, totalPaise: bigint, discountPaise = 0n) {
  const listPricePaise = totalPaise + discountPaise;
  return {
    price_list_id: priceListId,
    list_price_paise: String(listPricePaise),
    discount_paise: String(discountPaise),
    price_snapshot: JSON.stringify(snapshotOf(priceListId, listPricePaise, discountPaise)),
  };
}

/** Who test plans are assigned by. */
export const TEST_ASSIGNER = "test:plans";

/** The label of the one row a test plan makes. */
export const TEST_ROW_LABEL = "Balance";

/**
 * Gives a new booking its current plan (spec 0011): Custom for this booking with one row for the whole payable
 * (the total, no plan discount), due on `dueDate` (default today in Asia/Kolkata), so no template is needed.
 * A `completed` booking must be fully paid, so `paidInFull` also records one cash payment for the whole row.
 * Call it in the booking's own transaction; the deferred checks see it all at commit.
 */
export async function giveTestPlan(
  sql: Sql,
  booking: {
    tenantId: string;
    siteId: string;
    bookingId: string;
    totalPaise: bigint;
    dueDate?: string;
    paidInFull?: boolean;
  },
): Promise<{ bookingPlanId: string; installmentId: string }> {
  const [plan] = await rowsOf<{ id: string; due: string }>(
    sql,
    `INSERT INTO booking_plan (tenant_id, site_id, booking_id, seq, source, plan_snapshot, starts_on, assigned_by,
       assigned_at)
     SELECT $1::uuid, $2::uuid, $3::uuid, 1, 'custom_booking',
       jsonb_build_object('rows', jsonb_build_array(jsonb_build_object('label', $4::text, 'dueDate', due::text,
         'amountPaise', $5::text))),
       today, $6, now()
     FROM (SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date AS today) AS clock,
       LATERAL (SELECT coalesce($7::date, today) AS due) AS chosen
     RETURNING id, (plan_snapshot -> 'rows' -> 0 ->> 'dueDate') AS due`,
    [
      booking.tenantId,
      booking.siteId,
      booking.bookingId,
      TEST_ROW_LABEL,
      String(booking.totalPaise),
      TEST_ASSIGNER,
      booking.dueDate ?? null,
    ],
  );
  if (!plan) throw new Error("the test plan was not inserted");
  const [row] = await rowsOf<{ id: string }>(
    sql,
    `INSERT INTO installment (tenant_id, site_id, booking_id, booking_plan_id, seq, kind, label, due_date, amount_paise)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 1, 'custom', $5, $6::date, $7::bigint)
     RETURNING id`,
    [
      booking.tenantId,
      booking.siteId,
      booking.bookingId,
      plan.id,
      TEST_ROW_LABEL,
      plan.due,
      String(booking.totalPaise),
    ],
  );
  if (!row) throw new Error("the test installment was not inserted");
  if (booking.paidInFull) {
    const [payment] = await rowsOf<{ id: string }>(
      sql,
      `INSERT INTO payment (tenant_id, site_id, customer_id, booking_id, direction, purpose, amount_paise, received_by,
         receipt_number, client_ref)
       SELECT tenant_id, site_id, customer_id, id, 'incoming', 'installment', $2::bigint, $3, 'T-' || gen_random_uuid(),
         gen_random_uuid()
       FROM booking WHERE id = $1::uuid
       RETURNING id`,
      [booking.bookingId, String(booking.totalPaise), TEST_ASSIGNER],
    );
    if (!payment) throw new Error("the test payment was not inserted");
    await allocateTestPayment(sql, payment.id);
  }
  return { bookingPlanId: plan.id, installmentId: row.id };
}

/**
 * Applies an incoming payment to its booking's live rows oldest first, as `payments.collect` does, and completes
 * the booking when nothing is left (spec 0011, AC-6). Call it in the payment's own transaction. Outgoing
 * payments, reversals, payments with no booking, and bookings with no plan need nothing.
 */
export async function allocateTestPayment(sql: Sql, paymentId: string): Promise<void> {
  const [payment] = await rowsOf<{
    tenantId: string;
    siteId: string;
    bookingId: string | null;
    amount: string;
    applies: boolean;
  }>(
    sql,
    `SELECT tenant_id AS "tenantId", site_id AS "siteId", booking_id AS "bookingId", amount_paise::text AS amount,
       (direction = 'incoming' AND reverses_payment_id IS NULL) AS applies
     FROM payment WHERE id = $1::uuid`,
    [paymentId],
  );
  if (!payment?.bookingId || !payment.applies) return;
  const rows = await rowsOf<{ id: string; open: string }>(
    sql,
    `SELECT id, (amount_paise - paid_paise)::text AS open FROM installment
     WHERE booking_id = $1::uuid AND status <> 'superseded'
     ORDER BY due_date NULLS LAST, seq
     FOR UPDATE`,
    [payment.bookingId],
  );
  if (rows.length === 0) return;
  let left = BigInt(payment.amount);
  for (const row of rows) {
    const applied = BigInt(row.open) < left ? BigInt(row.open) : left;
    if (applied <= 0n) continue;
    await rowsOf(
      sql,
      `INSERT INTO payment_allocation (tenant_id, site_id, payment_id, booking_id, installment_id, kind, amount_paise)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'installment', $6::bigint) RETURNING id`,
      [payment.tenantId, payment.siteId, paymentId, payment.bookingId, row.id, String(applied)],
    );
    await rowsOf(
      sql,
      `UPDATE installment SET paid_paise = paid_paise + $2::bigint,
         status = CASE WHEN paid_paise + $2::bigint = amount_paise THEN 'paid' ELSE 'partially_paid' END::"InstallmentStatus"
       WHERE id = $1::uuid RETURNING id`,
      [row.id, String(applied)],
    );
    left -= applied;
  }
  if (left > 0n) throw new Error("the test payment is above its booking's balance");
  await rowsOf(
    sql,
    `UPDATE booking SET status = 'completed' WHERE id = $1::uuid AND status = 'active'
       AND NOT EXISTS (SELECT 1 FROM installment WHERE booking_id = $1::uuid AND status NOT IN ('paid', 'superseded'))
     RETURNING id`,
    [payment.bookingId],
  );
}

/**
 * Runs `work` in one transaction on a connection of the pool, so the deferred plan checks see its writes whole
 * at commit. Rolls back and rethrows on any error.
 */
export async function inTestTransaction<T>(pool: PgPool, work: (client: PgQueryable) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
