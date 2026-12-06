import { describe, expect, it } from "vitest";

import { allocate, isOverdue, nextDueOf, oldestFirst, overdueOf, paidStatusOf, type AllocatableRow } from "./allocate";

const row = (id: string, seq: number, dueDate: string | null, amount: bigint, paid = 0n): AllocatableRow => ({
  id,
  seq,
  dueDate,
  amountPaise: amount,
  paidPaise: paid,
});

const rows = [
  row("down", 1, "2027-01-30", 250_000n),
  row("m1", 2, "2027-02-05", 31_250n),
  row("m2", 3, "2027-03-05", 31_250n),
  row("m3", 4, "2027-04-05", 31_250n),
];

describe("allocate (AC-6)", () => {
  it("puts a partial payment into the first row", () => {
    expect(allocate(rows, 51_000n)).toEqual({
      ok: true,
      allocations: [{ installmentId: "down", amountPaise: 51_000n }],
    });
  });

  it("carries an advance across three rows", () => {
    const paid = [{ ...rows[0]!, paidPaise: 51_000n }, ...rows.slice(1)];
    expect(allocate(paid, 230_250n)).toEqual({
      ok: true,
      allocations: [
        { installmentId: "down", amountPaise: 199_000n },
        { installmentId: "m1", amountPaise: 31_250n },
      ],
    });
    expect(allocate(paid, 240_000n)).toEqual({
      ok: true,
      allocations: [
        { installmentId: "down", amountPaise: 199_000n },
        { installmentId: "m1", amountPaise: 31_250n },
        { installmentId: "m2", amountPaise: 9_750n },
      ],
    });
  });

  it("fills a dated row due after a pending stage row before the stage row", () => {
    const staged = [row("stage", 1, null, 100n), row("later", 2, "2030-01-01", 100n)];
    expect(oldestFirst(staged).map((r) => r.id)).toEqual(["later", "stage"]);
    expect(allocate(staged, 150n)).toEqual({
      ok: true,
      allocations: [
        { installmentId: "later", amountPaise: 100n },
        { installmentId: "stage", amountPaise: 50n },
      ],
    });
  });

  it("takes a payment equal to the balance", () => {
    const result = allocate(rows, 343_750n);
    expect(result.ok && result.allocations.map((a) => a.amountPaise)).toEqual([250_000n, 31_250n, 31_250n, 31_250n]);
  });

  it("refuses one rupee above the balance, with the balance", () => {
    expect(allocate(rows, 343_850n)).toEqual({ ok: false, balancePaise: 343_750n });
  });

  it("orders ties by row number", () => {
    const tied = [row("b", 2, "2027-01-01", 1n), row("a", 1, "2027-01-01", 1n)];
    expect(oldestFirst(tied).map((r) => r.id)).toEqual(["a", "b"]);
  });
});

describe("row status and dues", () => {
  it("words the paid amount", () => {
    expect(paidStatusOf(100n, 0n)).toBe("due");
    expect(paidStatusOf(100n, 1n)).toBe("partially_paid");
    expect(paidStatusOf(100n, 100n)).toBe("paid");
  });

  it("finds the next due row and what is overdue", () => {
    const paid = [{ ...rows[0]!, paidPaise: 250_000n }, { ...rows[1]!, paidPaise: 10_000n }, ...rows.slice(2)];
    expect(nextDueOf(paid)?.id).toBe("m1");
    expect(isOverdue(paid[0]!, "2027-03-06")).toBe(false);
    expect(isOverdue(paid[1]!, "2027-02-05")).toBe(false);
    expect(isOverdue(paid[1]!, "2027-02-06")).toBe(true);
    expect(overdueOf(paid, "2027-03-06")).toBe(21_250n + 31_250n);
    expect(nextDueOf(rows.map((r) => ({ ...r, paidPaise: r.amountPaise })))).toBeNull();
  });
});
