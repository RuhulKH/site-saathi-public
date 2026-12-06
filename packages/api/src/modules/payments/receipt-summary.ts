// What a receipt prints about the schedule (spec 0011, AC-13), worked out in the payment's own transaction from
// its allocations, the rows after them, and the current plan's payable, then frozen into the payment row.

import { balanceOf, nextDueOf, type Allocation } from "./allocate";
import type { LedgerRow, PlanNames } from "./ledger";
import type { ReceiptSummary, RowName } from "./schema";

/** A row's name parts: the messages word generated rows by kind and number; typed rows keep their label. */
export function rowNameOf(row: Pick<LedgerRow, "kind" | "label" | "number">, names: PlanNames): RowName {
  return {
    kind: row.kind,
    ...(row.label === null ? {} : { label: row.label }),
    ...(row.number === null ? {} : { number: row.number }),
    ...(row.kind === "monthly" && names.count !== null ? { count: names.count } : {}),
  };
}

/**
 * The frozen receipt block: each row the payment went to, with what it applied and whether that finished the
 * row; paid to date and the balance over the live rows; and the next due (null when fully paid). A booking's
 * receipt also lists the tokens it applied ahead of its cash (spec 0016, AC-10): they are in `rowsAfter`, so paid to
 * date counts them, but not in `allocations`, the cash's own.
 */
export function receiptSummaryOf({
  allocations,
  rowsAfter,
  payablePaise,
  namesOf,
  tokens = [],
}: {
  allocations: readonly Allocation[];
  rowsAfter: readonly LedgerRow[];
  payablePaise: bigint;
  namesOf: (bookingPlanId: string) => PlanNames;
  tokens?: readonly { receiptNumber: string; amountPaise: bigint }[];
}): ReceiptSummary {
  const byId = new Map(rowsAfter.map((row) => [row.id, row]));
  const settled = allocations.map((allocation) => {
    const row = byId.get(allocation.installmentId);
    if (!row) throw new Error("receiptSummaryOf: an allocation names a row that is not live");
    return {
      installmentId: row.id,
      ...rowNameOf(row, namesOf(row.bookingPlanId)),
      appliedPaise: allocation.amountPaise,
      nowPaid: row.paidPaise === row.amountPaise,
    };
  });
  const balancePaise = balanceOf(rowsAfter);
  const next = nextDueOf(rowsAfter);
  const nextNames = next ? namesOf(next.bookingPlanId) : null;
  const stageName = next?.milestoneId ? nextNames?.stages.get(next.milestoneId) : undefined;
  return {
    v: 1,
    ...(tokens.length > 0
      ? { tokens: tokens.map(({ receiptNumber, amountPaise }) => ({ receiptNumber, amountPaise })) }
      : {}),
    settled,
    paidToDatePaise: payablePaise - balancePaise,
    payablePaise,
    balancePaise,
    nextDue:
      next && nextNames
        ? {
            ...rowNameOf(next, nextNames),
            dueDate: next.dueDate,
            ...(stageName === undefined ? {} : { stageName }),
            leftPaise: next.amountPaise - next.paidPaise,
          }
        : null,
  };
}
