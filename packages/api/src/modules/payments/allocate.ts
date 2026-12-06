// Money is always applied oldest first (spec 0011, AC-6). The counter's quick fills, the booking page, and the
// server all read a booking's rows through these functions; only the server's allocations are written.
// No server dependencies.

import type { CalendarDate } from "./dates";
import type { InstallmentStatus } from "./rules";

/** A live (not superseded) row of a booking's schedule, as allocation reads it. */
export type AllocatableRow = {
  id: string;
  seq: number;
  /** Null while its stage is pending: such rows come after every dated row. */
  dueDate: CalendarDate | null;
  amountPaise: bigint;
  paidPaise: bigint;
};

export type Allocation = { installmentId: string; amountPaise: bigint };

export type AllocationResult = { ok: true; allocations: Allocation[] } | { ok: false; balancePaise: bigint };

/** AC-6's order: due date ascending, rows with no date after every dated row, ties by row number. */
export function compareDue(a: Pick<AllocatableRow, "dueDate" | "seq">, b: Pick<AllocatableRow, "dueDate" | "seq">) {
  if (a.dueDate !== b.dueDate) {
    if (a.dueDate === null) return 1;
    if (b.dueDate === null) return -1;
    return a.dueDate < b.dueDate ? -1 : 1;
  }
  return a.seq - b.seq;
}

/** The rows in the order money fills them. */
export function oldestFirst<R extends Pick<AllocatableRow, "dueDate" | "seq">>(rows: readonly R[]): R[] {
  return rows.toSorted(compareDue);
}

/** What is left to pay on the rows. */
export function balanceOf(rows: readonly Pick<AllocatableRow, "amountPaise" | "paidPaise">[]): bigint {
  return rows.reduce((sum, row) => sum + row.amountPaise - row.paidPaise, 0n);
}

/**
 * Splits a payment over the live rows oldest first (AC-6): it fills the first unpaid row, then the next, and a
 * row left part filled stays part paid; money beyond the rows due now flows into later rows as an advance.
 * More than the balance is refused with the balance.
 */
export function allocate(rows: readonly AllocatableRow[], amountPaise: bigint): AllocationResult {
  const balancePaise = balanceOf(rows);
  if (amountPaise > balancePaise) return { ok: false, balancePaise };
  const allocations: Allocation[] = [];
  let left = amountPaise;
  for (const row of oldestFirst(rows)) {
    if (left === 0n) break;
    const open = row.amountPaise - row.paidPaise;
    if (open <= 0n) continue;
    const applied = open < left ? open : left;
    allocations.push({ installmentId: row.id, amountPaise: applied });
    left -= applied;
  }
  return { ok: true, allocations };
}

/** The status a row's paid amount means (`installment_status_matches_paid`). */
export function paidStatusOf(
  amountPaise: bigint,
  paidPaise: bigint,
): Extract<InstallmentStatus, "due" | "partially_paid" | "paid"> {
  if (paidPaise === 0n) return "due";
  return paidPaise >= amountPaise ? "paid" : "partially_paid";
}

/** The rows with the allocations added to what they hold. */
export function withAllocations<R extends AllocatableRow>(rows: readonly R[], allocations: readonly Allocation[]): R[] {
  const added = new Map<string, bigint>();
  for (const allocation of allocations)
    added.set(allocation.installmentId, (added.get(allocation.installmentId) ?? 0n) + allocation.amountPaise);
  return rows.map((row) => {
    const more = added.get(row.id);
    return more === undefined ? row : { ...row, paidPaise: row.paidPaise + more };
  });
}

/** The first row not yet paid in full, in AC-6's order; null when everything is paid. */
export function nextDueOf<R extends AllocatableRow>(rows: readonly R[]): R | null {
  return oldestFirst(rows).find((row) => row.paidPaise < row.amountPaise) ?? null;
}

/** A row is overdue when it has a due date before today and is not paid in full (AC-15). Never stored. */
export function isOverdue(row: Pick<AllocatableRow, "dueDate" | "amountPaise" | "paidPaise">, today: CalendarDate) {
  return row.dueDate !== null && row.dueDate < today && row.paidPaise < row.amountPaise;
}

/** What is left on the overdue rows. */
export function overdueOf(rows: readonly AllocatableRow[], today: CalendarDate): bigint {
  return rows.reduce((sum, row) => (isOverdue(row, today) ? sum + row.amountPaise - row.paidPaise : sum), 0n);
}
