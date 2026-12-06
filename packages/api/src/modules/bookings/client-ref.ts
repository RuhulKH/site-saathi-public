import type { Booking, Transaction } from "@site-saathi/db";

import type { SiteAccess } from "../../access/resolver";

// Every cash entry carries a `clientRef` the counter makes once (spec 0005, AC-7), so a resent entry finds the payment
// it already made. Bookings and tokens (spec 0016) share these.

export type PriorPayment = {
  id: string;
  siteId: string;
  bookingId: string | null;
  /** Spec 0016: the hold a token was taken for, and the token a refund paid back. */
  holdId: string | null;
  refundsPaymentId: string | null;
  receiptNumber: string | null;
  bookingNumber: string | null;
  bookingStatus: Booking["status"] | null;
  purpose: string;
};

/**
 * The payment this `clientRef` already made in the tenant, on any site: raw SQL, so the scoped
 * client's site filter does not hide another site's row (AC-7).
 */
export async function priorPayment(
  tx: Transaction,
  access: Pick<SiteAccess, "tenantId">,
  clientRef: string,
): Promise<PriorPayment | null> {
  const [row] = await tx.$queryRaw<PriorPayment[]>`
    SELECT p.id, p.site_id AS "siteId", p.booking_id AS "bookingId", p.hold_id AS "holdId",
      p.refunds_payment_id AS "refundsPaymentId", p.receipt_number AS "receiptNumber",
      b.number AS "bookingNumber", b.status AS "bookingStatus", p.purpose::text AS purpose
    FROM payment p LEFT JOIN booking b ON b.id = p.booking_id
    WHERE p.tenant_id = ${access.tenantId}::uuid AND p.client_ref = ${clientRef}::uuid`;
  return row ?? null;
}

/**
 * A unique violation on `payment.client_ref`: two requests with one `clientRef` that the customer (or, for a
 * collection, the booking) lock did not order.
 * It reads the Prisma driver adapter's error shape, which an upgrade may change; the test "gives one booking, one
 * payment, and one customer row to parallel duplicates for a new mobile" (bookings.pg.test.ts) fails if it does.
 */
export function isClientRefRace(error: unknown): boolean {
  const cause = (
    error as { meta?: { driverAdapterError?: { cause?: { originalCode?: string; constraint?: { index?: string } } } } }
  )?.meta?.driverAdapterError?.cause;
  return cause?.originalCode === "23505" && cause.constraint?.index === "payment_tenant_id_client_ref_key";
}
