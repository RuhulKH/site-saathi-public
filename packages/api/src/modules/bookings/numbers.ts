// Booking and receipt numbers (spec 0005). Each comes from nextNumber (spec 0003) in the booking's own
// transaction, so a rollback hands it back and the sequence stays gap free.

const INDIA_DATE = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", year: "numeric", month: "numeric" });

/**
 * The Indian financial year of an instant, from its calendar date in Asia/Kolkata: April or later
 * starts that year, January to March belongs to the year before. `2026-27`. Pass the Postgres clock,
 * never the server's.
 */
export function financialYear(at: Date): string {
  const parts = Object.fromEntries(INDIA_DATE.formatToParts(at).map((part) => [part.type, part.value]));
  const year = Number(parts.year);
  const start = Number(parts.month) >= 4 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** The sequence scope of a site's booking numbers. */
export function bookingScope(siteId: string) {
  return `booking:${siteId}`;
}

/** The sequence scope of a site's receipts in one financial year; each year restarts at 1. */
export function receiptScope(siteId: string, fy: string) {
  return `receipt:${siteId}:${fy}`;
}

/** Spec 0016, AC-9: the sequence scope of a site's refunds in one financial year, apart from its receipts. */
export function refundScope(siteId: string, fy: string) {
  return `refund:${siteId}:${fy}`;
}

/** `AP-B-0012`: four digits at least, growing past 9999. */
export function formatBookingNumber(code: string, n: bigint) {
  return `${code}-B-${n.toString().padStart(4, "0")}`;
}

/** `AP/2026-27/00045`: five digits at least. */
export function formatReceiptNumber(code: string, fy: string, n: bigint) {
  return `${code}/${fy}/${n.toString().padStart(5, "0")}`;
}

/** Spec 0016, AC-9: `AP/RF/2026-27/00001`, five digits at least, gap free per site and financial year. */
export function formatRefundNumber(code: string, fy: string, n: bigint) {
  return `${code}/RF/${fy}/${n.toString().padStart(5, "0")}`;
}
