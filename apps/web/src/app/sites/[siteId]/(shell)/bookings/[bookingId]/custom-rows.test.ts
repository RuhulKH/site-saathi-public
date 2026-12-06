import { describe, expect, it } from "vitest";

import {
  checkCustomRows,
  customField,
  customFieldOrder,
  newCustomRow,
  prefillRows,
  type CustomRowState,
} from "./custom-rows";

const rupees = (value: number) => BigInt(value) * 100n;
const TODAY = "2027-04-10";

let next = 0;
const key = () => `k${(next += 1)}`;

const row = (overrides: Partial<CustomRowState> = {}): CustomRowState => ({
  key: key(),
  label: "Balance",
  dueDate: "2027-05-05",
  amountPaise: rupees(1_000),
  ...overrides,
});

describe("prefillRows (spec 0011, AC-9)", () => {
  it("starts from each unpaid row's name, date, and unpaid part", () => {
    const rows = prefillRows(
      [
        { name: "Installment 2 of 24", dueDate: "2027-05-05", leftPaise: rupees(21_250) },
        { name: "Registry", dueDate: null, leftPaise: rupees(3_00_000) },
      ],
      rupees(3_21_250),
      key,
    );
    expect(rows.map(({ label, dueDate, amountPaise }) => ({ label, dueDate, amountPaise }))).toEqual([
      { label: "Installment 2 of 24", dueDate: "2027-05-05", amountPaise: rupees(21_250) },
      { label: "Registry", dueDate: null, amountPaise: rupees(3_00_000) },
    ]);
    expect(new Set(rows.map((one) => one.key)).size).toBe(2);
  });

  it("starts a booking with no unpaid rows (a first plan) with one row for all that is left", () => {
    expect(prefillRows([], rupees(18_00_000), () => "only")).toEqual([newCustomRow("only", rupees(18_00_000))]);
  });
});

describe("checkCustomRows (spec 0011, AC-9)", () => {
  it("passes rows that add up to what is left, trimming labels, with paise only on the last row", () => {
    const rows = [row({ label: "  First  ", amountPaise: rupees(600) }), row({ amountPaise: rupees(400) + 50n })];
    const checked = checkCustomRows(rows, { today: TODAY, leftPaise: rupees(1_000) + 50n });
    expect(checked.problems.size).toBe(0);
    expect(checked.listProblem).toBeNull();
    expect(checked.rows).toEqual([
      { label: "First", dueDate: "2027-05-05", amountPaise: rupees(600) },
      { label: "Balance", dueDate: "2027-05-05", amountPaise: rupees(400) + 50n },
    ]);
  });

  it("marks each field the server would refuse", () => {
    const blank = row({ label: " ", dueDate: null, amountPaise: null });
    const early = row({ dueDate: "2027-04-09", amountPaise: 99n });
    const paise = row({ dueDate: "2037-04-11", amountPaise: rupees(10) + 1n });
    const last = row({ dueDate: TODAY });
    const checked = checkCustomRows([blank, early, paise, last], { today: TODAY, leftPaise: rupees(5_000) });
    expect(checked.rows).toBeNull();
    expect(Object.fromEntries(checked.problems)).toEqual({
      [customField(blank.key, "label")]: { kind: "required" },
      [customField(blank.key, "dueDate")]: { kind: "required" },
      [customField(blank.key, "amount")]: { kind: "required" },
      [customField(early.key, "dueDate")]: { kind: "date_range", from: TODAY, to: "2037-04-10" },
      [customField(early.key, "amount")]: { kind: "amount_min" },
      [customField(paise.key, "dueDate")]: { kind: "date_range", from: TODAY, to: "2037-04-10" },
      [customField(paise.key, "amount")]: { kind: "whole_rupees" },
    });
  });

  it("says when the rows do not add up, and how far", () => {
    const checked = checkCustomRows([row({ amountPaise: rupees(999) })], { today: TODAY, leftPaise: rupees(1_000) });
    expect(checked.rows).toBeNull();
    expect(checked.totalPaise).toBe(rupees(999));
    expect(checked.listProblem).toEqual({ kind: "not_adding_up", totalPaise: rupees(999), leftPaise: rupees(1_000) });
  });

  it("needs at least one row and at most 240", () => {
    expect(checkCustomRows([], { today: TODAY, leftPaise: rupees(1) }).listProblem).toEqual({ kind: "rows_required" });
    const many = Array.from({ length: 241 }, () => row({ amountPaise: rupees(1) }));
    expect(checkCustomRows(many, { today: TODAY, leftPaise: rupees(241) }).listProblem).toEqual({
      kind: "too_many",
      max: 240,
    });
  });

  it("orders every field as the screen shows them", () => {
    const a = row();
    const b = row();
    expect(customFieldOrder([a, b])).toEqual([
      customField(a.key, "label"),
      customField(a.key, "dueDate"),
      customField(a.key, "amount"),
      customField(b.key, "label"),
      customField(b.key, "dueDate"),
      customField(b.key, "amount"),
    ]);
  });
});
