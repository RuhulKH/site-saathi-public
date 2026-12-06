import { latestCustomDateOf } from "@site-saathi/api/modules/payments/reschedule";
import { MAX_CUSTOM_ROWS, ROW_LABEL_MAX } from "@site-saathi/api/modules/payments/rules";
import type { CustomRow } from "@site-saathi/api/modules/payments/schedule";

// The rows of Custom for this booking (spec 0011, AC-9), as the Change plan sheet edits them. `checkCustomRows`
// holds them to the server's own rules, field by field, so a refusal from the server is the rare case of a booking
// that changed meanwhile.

/** One typed row. `key` is stable for React and for field ids. */
export type CustomRowState = { key: string; label: string; dueDate: string | null; amountPaise: bigint | null };

export type CustomRowField = "label" | "dueDate" | "amount";

export type CustomProblem =
  | { kind: "required" }
  | { kind: "too_long"; max: number }
  | { kind: "date_range"; from: string; to: string }
  | { kind: "amount_min" }
  | { kind: "whole_rupees" };

/** A problem with the rows as a whole. */
export type ListProblem =
  | { kind: "rows_required" }
  | { kind: "too_many"; max: number }
  | { kind: "not_adding_up"; totalPaise: bigint; leftPaise: bigint };

export type CheckedRows = {
  /** The rows to send; null while any problem is left. */
  rows: CustomRow[] | null;
  /** By field id (`customField`). */
  problems: ReadonlyMap<string, CustomProblem>;
  listProblem: ListProblem | null;
  /** What the typed amounts add up to so far. */
  totalPaise: bigint;
};

const RUPEE = 100n;

/** A row field's id: `<key>:<field>`. */
export function customField(key: string, field: CustomRowField): string {
  return `${key}:${field}`;
}

export function newCustomRow(key: string, amountPaise: bigint | null = null): CustomRowState {
  return { key, label: "", dueDate: null, amountPaise };
}

/**
 * The editor's first rows (AC-9): each unpaid row's unpaid part, its name as shown on screen as the label, and its
 * due date (empty for a row awaiting a stage, which the admin must fill). A booking with no unpaid rows yet (a
 * first plan) starts with one row for all that is left.
 */
export function prefillRows(
  unpaid: readonly { name: string; dueDate: string | null; leftPaise: bigint }[],
  leftPaise: bigint,
  newKey: () => string,
): CustomRowState[] {
  if (unpaid.length === 0) return [newCustomRow(newKey(), leftPaise)];
  return unpaid.map((row) => ({
    key: newKey(),
    label: row.name.slice(0, ROW_LABEL_MAX),
    dueDate: row.dueDate,
    amountPaise: row.leftPaise,
  }));
}

/** Every field in screen order, for moving focus to the first problem. */
export function customFieldOrder(rows: readonly CustomRowState[]): string[] {
  return rows.flatMap((row) => (["label", "dueDate", "amount"] as const).map((field) => customField(row.key, field)));
}

/**
 * Checks the rows against AC-9: 1 to 240 rows; each a label of 1 to 60 characters, a date from today to ten years
 * ahead, and an amount of at least ₹1 in whole rupees, except the last row, which may carry paise; together exactly
 * what is left.
 */
export function checkCustomRows(
  rows: readonly CustomRowState[],
  { today, leftPaise }: { today: string; leftPaise: bigint },
): CheckedRows {
  const problems = new Map<string, CustomProblem>();
  const latest = latestCustomDateOf(today);
  rows.forEach((row, index) => {
    const label = row.label.trim();
    if (label === "") problems.set(customField(row.key, "label"), { kind: "required" });
    else if (label.length > ROW_LABEL_MAX)
      problems.set(customField(row.key, "label"), { kind: "too_long", max: ROW_LABEL_MAX });

    if (row.dueDate === null) problems.set(customField(row.key, "dueDate"), { kind: "required" });
    else if (row.dueDate < today || row.dueDate > latest)
      problems.set(customField(row.key, "dueDate"), { kind: "date_range", from: today, to: latest });

    const amount = customField(row.key, "amount");
    if (row.amountPaise === null) problems.set(amount, { kind: "required" });
    else if (row.amountPaise < RUPEE) problems.set(amount, { kind: "amount_min" });
    else if (index < rows.length - 1 && row.amountPaise % RUPEE !== 0n) problems.set(amount, { kind: "whole_rupees" });
  });

  const totalPaise = rows.reduce((sum, row) => sum + (row.amountPaise ?? 0n), 0n);
  let listProblem: ListProblem | null = null;
  if (rows.length === 0) listProblem = { kind: "rows_required" };
  else if (rows.length > MAX_CUSTOM_ROWS) listProblem = { kind: "too_many", max: MAX_CUSTOM_ROWS };
  else if (totalPaise !== leftPaise) listProblem = { kind: "not_adding_up", totalPaise, leftPaise };

  const ok = problems.size === 0 && listProblem === null;
  return {
    rows: ok
      ? rows.map((row) => ({ label: row.label.trim(), dueDate: row.dueDate ?? "", amountPaise: row.amountPaise ?? 0n }))
      : null,
    problems,
    listProblem,
    totalPaise,
  };
}
