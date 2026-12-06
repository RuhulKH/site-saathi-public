import { Prisma, type HoldReleaseReason } from "@site-saathi/db";

import type { BookingContext } from "../bookings/context";
import { holdEndedSql } from "../bookings/steps";
import type { ListDueInput } from "./schema";

/** One Refund due token (spec 0016, AC-8): who to pay back, how much, its receipt, and how its hold ended. */
export type DueRefund = {
  tokenPaymentId: string;
  amountPaise: bigint;
  receiptNumber: string;
  customer: { id: string; name: string; mobile: string };
  plot: { id: string; number: string };
  /** `expired`, also for a hold past its deadline whose expiry has not committed yet, or the staff release reason. */
  endedAs: "expired" | HoldReleaseReason;
  /** When the hold ended; for one past its deadline not yet expired, its deadline. */
  endedAt: Date;
};

type DueRow = {
  tokenPaymentId: string;
  amountPaise: bigint;
  receiptNumber: string;
  customerId: string;
  customerName: string;
  customerMobile: string;
  plotId: string;
  plotNumber: string;
  endedAs: DueRefund["endedAs"];
  endedAt: Date;
};

/** A typed search as a LIKE pattern part, its wildcards taken literally. */
const likeText = (text: string) => text.replace(/[\\%_]/g, (match) => `\\${match}`);

/**
 * `refunds.listDue` (AC-8): the site's tokens to pay back, newest ended first: token payments with no refund and no
 * allocation whose hold has ended, even before its expiry commits (`holdEndedSql`), so a stopped worker never keeps a
 * buyer from their money. Searchable by the buyer's name, mobile, or the plot number. \`total\` counts every one due on
 * the site, whatever the search, for the tab's live count.
 */
export async function listDueRefunds(
  ctx: BookingContext,
  input: ListDueInput,
): Promise<{ refunds: DueRefund[]; nextCursor: { endedAt: Date; id: string } | null; total: number }> {
  const { tenantId, siteId } = ctx.access;
  const q = input.q?.trim() ?? "";
  const digits = q.replace(/\D/g, "");
  const search =
    q === ""
      ? Prisma.empty
      : Prisma.sql`AND (customer_name ILIKE ${`%${likeText(q)}%`} OR plot_number ILIKE ${`${likeText(q)}%`}
          ${digits ? Prisma.sql`OR customer_mobile LIKE ${`${digits}%`}` : Prisma.empty})`;
  const after = input.cursor
    ? Prisma.sql`AND (ended_at, token_payment_id) < (${input.cursor.endedAt}::timestamptz, ${input.cursor.id}::uuid)`
    : Prisma.empty;
  const due = Prisma.sql`
    SELECT p.id AS token_payment_id, p.amount_paise, p.receipt_number, c.id AS customer_id, c.name AS customer_name,
      c.mobile AS customer_mobile, pl.id AS plot_id, pl.number AS plot_number,
      CASE WHEN h.status = 'released' THEN h.release_reason::text ELSE 'expired' END AS ended_as,
      coalesce(h.ended_at, h.expires_at) AS ended_at
    FROM payment p
    JOIN hold h ON h.id = p.hold_id
    JOIN customer c ON c.id = p.customer_id
    JOIN plot pl ON pl.id = h.plot_id
    WHERE p.tenant_id = ${tenantId}::uuid AND p.site_id = ${siteId}::uuid AND p.purpose = 'token'
      AND NOT EXISTS (SELECT 1 FROM payment r WHERE r.refunds_payment_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM payment_allocation a WHERE a.payment_id = p.id)
      AND ${holdEndedSql}`;

  const { rows, total } = await ctx.db.$transaction(async (tx) => {
    const page = await tx.$queryRaw<DueRow[]>`
      SELECT token_payment_id AS "tokenPaymentId", amount_paise AS "amountPaise", receipt_number AS "receiptNumber",
        customer_id AS "customerId", customer_name AS "customerName", customer_mobile AS "customerMobile",
        plot_id AS "plotId", plot_number AS "plotNumber", ended_as AS "endedAs", ended_at AS "endedAt"
      FROM (${due}) AS due
      WHERE true ${search} ${after}
      ORDER BY ended_at DESC, token_payment_id DESC
      LIMIT ${input.limit + 1}`;
    const [count] = await tx.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM (${due}) AS due`;
    return { rows: page, total: count?.total ?? 0 };
  });

  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return {
    refunds: page.map((row) => ({
      tokenPaymentId: row.tokenPaymentId,
      amountPaise: row.amountPaise,
      receiptNumber: row.receiptNumber,
      customer: { id: row.customerId, name: row.customerName, mobile: row.customerMobile },
      plot: { id: row.plotId, number: row.plotNumber },
      endedAs: row.endedAs,
      endedAt: row.endedAt,
    })),
    nextCursor: rows.length > input.limit && last ? { endedAt: last.endedAt, id: last.tokenPaymentId } : null,
    total,
  };
}
