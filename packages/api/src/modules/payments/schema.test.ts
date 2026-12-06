import { describe, expect, it } from "vitest";

import { MAX_TOTAL_PAISE, NOTE_MAX_LENGTH } from "../bookings/rules";
import { DUES_DEFAULT_LIMIT, MAX_CUSTOM_ROWS, PLAN_NAME_MAX, REASON_MAX, SEARCH_MAX } from "./rules";
import {
  bookingSearchInput,
  changePlanInput,
  collectInput,
  createPlanInput,
  duesInput,
  markReachedInput,
  receiptSummarySchema,
  scheduleSummarySchema,
  storedJson,
  undoStageInput,
  updatePlanInput,
} from "./schema";

const BOOKING = "01a17293-46c8-7292-99f1-495712c09801";
const PLAN = "01a17293-46c8-7292-99f1-495712c09601";
const STAGE = "01a17293-46c8-7292-99f1-495712c09701";
const CLIENT_REF = "01a17293-46c8-7292-99f1-495712c09501";
const ROW = "01a17293-46c8-7292-99f1-495712c09901";

const issuesOf = (result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  result.error?.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })) ?? [];

describe("plan template inputs (spec 0011, AC-1)", () => {
  const fullPayment = { type: "full_payment", rules: { discountBp: 500, dueDays: 15 } } as const;

  it("trims the name to 1 to 80 characters", () => {
    expect(createPlanInput.parse({ name: "  Full payment ", isDefault: false, ...fullPayment })).toMatchObject({
      name: "Full payment",
    });
    expect(createPlanInput.safeParse({ name: "   ", isDefault: false, ...fullPayment }).success).toBe(false);
    expect(
      createPlanInput.safeParse({ name: "x".repeat(PLAN_NAME_MAX + 1), isDefault: false, ...fullPayment }).success,
    ).toBe(false);
  });

  it("saves on the version the editor loaded, never version 0", () => {
    const update = (expectedVersion: number) =>
      updatePlanInput.safeParse({ planId: PLAN, expectedVersion, name: "Full", isDefault: true, ...fullPayment });

    expect(update(3).success).toBe(true);
    expect(update(0).success).toBe(false);
  });
});

describe("stage inputs (spec 0011, AC-2)", () => {
  it("takes a reached date that is a real calendar day", () => {
    expect(markReachedInput.safeParse({ milestoneId: STAGE, reachedOn: "2027-02-28" }).success).toBe(true);
    expect(markReachedInput.safeParse({ milestoneId: STAGE, reachedOn: "2027-02-29" }).success).toBe(false);
    expect(markReachedInput.safeParse({ milestoneId: STAGE, reachedOn: "28/02/2027" }).success).toBe(false);
  });

  it("lets a blank reason through trimmed, so the service answers reason_required, and refuses one above 200", () => {
    expect(undoStageInput.parse({ milestoneId: STAGE, reason: "   " })).toEqual({ milestoneId: STAGE, reason: "" });
    expect(undoStageInput.safeParse({ milestoneId: STAGE, reason: "x".repeat(REASON_MAX) }).success).toBe(true);
    expect(undoStageInput.safeParse({ milestoneId: STAGE, reason: "x".repeat(REASON_MAX + 1) }).success).toBe(false);
    expect(markReachedInput.parse({ milestoneId: STAGE, reachedOn: "2027-02-28" }).reason).toBeUndefined();
  });
});

describe("collectInput (spec 0011, AC-5)", () => {
  const collect = (more: Record<string, unknown>) =>
    collectInput.safeParse({ bookingId: BOOKING, clientRef: CLIENT_REF, amountPaise: 100n, ...more });

  it("takes an amount above zero, up to ₹1,000 crore, as a bigint", () => {
    expect(collect({ amountPaise: 1n }).success).toBe(true);
    expect(collect({ amountPaise: MAX_TOTAL_PAISE }).success).toBe(true);
    expect(collect({ amountPaise: MAX_TOTAL_PAISE + 1n }).success).toBe(false);
    expect(collect({ amountPaise: 0n }).success).toBe(false);
    expect(collect({ amountPaise: 100 }).success).toBe(false);
  });

  it("trims a note to at most 500 characters, and leaves a blank one out", () => {
    const blank = collect({ note: "   " });
    expect(blank.success && blank.data.note).toBeUndefined();
    const kept = collect({ note: " Paid by the buyer's son " });
    expect(kept.success && kept.data.note).toBe("Paid by the buyer's son");
    expect(collect({ note: "x".repeat(NOTE_MAX_LENGTH + 1) }).success).toBe(false);
  });

  it("needs a clientRef that is a uuid", () => {
    expect(collect({ clientRef: "retry-1" }).success).toBe(false);
  });
});

describe("changePlanInput (spec 0011, AC-8 to AC-10)", () => {
  const toPlan = { kind: "site_plan", planId: PLAN, expectedVersion: 2 } as const;
  const change = (more: Record<string, unknown>) =>
    changePlanInput.safeParse({ bookingId: BOOKING, expectedPlanSeq: 1, target: toPlan, reason: "Asked", ...more });
  const row = (amountPaise: bigint, label = "Part") => ({ label, dueDate: "2027-03-01", amountPaise });

  it("trims the reason to 1 to 200 characters", () => {
    const parsed = change({ reason: "  Buyer asked for full payment  " });
    expect(parsed.success && parsed.data.reason).toBe("Buyer asked for full payment");
    expect(change({ reason: "   " }).success).toBe(false);
    expect(change({ reason: "x".repeat(REASON_MAX + 1) }).success).toBe(false);
  });

  it("takes no plan number for a booking with no plan yet (AC-10)", () => {
    expect(change({ expectedPlanSeq: null }).success).toBe(true);
    expect(change({ expectedPlanSeq: 0 }).success).toBe(false);
  });

  it("takes 1 to 240 custom rows of at least ₹1, with a trimmed label of 1 to 60 characters (AC-9)", () => {
    const custom = (rows: unknown[]) => change({ target: { kind: "custom", rows } });

    expect(custom([row(100n)]).success).toBe(true);
    expect(custom(Array.from({ length: MAX_CUSTOM_ROWS }, () => row(100n))).success).toBe(true);
    expect(custom(Array.from({ length: MAX_CUSTOM_ROWS + 1 }, () => row(100n))).success).toBe(false);
    expect(custom([]).success).toBe(false);
    expect(custom([row(99n)]).success).toBe(false);
    expect(custom([row(100n, "   ")]).success).toBe(false);
    expect(custom([row(100n, "x".repeat(61))]).success).toBe(false);
    expect(custom([{ ...row(100n), dueDate: "2027-13-01" }]).success).toBe(false);
  });

  it("puts paise only on the last row, and names each row that has them (AC-9)", () => {
    const custom = (rows: unknown[]) => change({ target: { kind: "custom", rows } });

    expect(custom([row(1_000_00n), row(1_000_50n)]).success).toBe(true);
    expect(issuesOf(custom([row(1_000_50n), row(1_000_50n), row(1_000_50n)]))).toEqual([
      { path: "target.rows.0.amountPaise", message: "whole_rupees" },
      { path: "target.rows.1.amountPaise", message: "whole_rupees" },
    ]);
  });
});

describe("search and dues inputs (spec 0011, AC-12, AC-14)", () => {
  it("trims a booking search to 1 to 60 characters", () => {
    expect(bookingSearchInput.parse({ q: "  AP-B-0006 " })).toEqual({ q: "AP-B-0006" });
    expect(bookingSearchInput.safeParse({ q: "  " }).success).toBe(false);
    expect(bookingSearchInput.safeParse({ q: "x".repeat(SEARCH_MAX + 1) }).success).toBe(false);
  });

  it("pages 50 rows by default, at most 100, and treats a blank search as none", () => {
    expect(duesInput.parse({ filter: "overdue", q: "  " })).toEqual({ filter: "overdue", limit: DUES_DEFAULT_LIMIT });
    expect(duesInput.safeParse({ filter: "overdue", limit: 100 }).success).toBe(true);
    expect(duesInput.safeParse({ filter: "overdue", limit: 101 }).success).toBe(false);
    expect(duesInput.safeParse({ filter: "overdue", limit: 0 }).success).toBe(false);
    expect(duesInput.safeParse({ filter: "due_today" }).success).toBe(false);
  });

  it("refuses a cursor of the other kind of filter", () => {
    const dated = { kind: "dated", dueDate: "2027-02-05", id: ROW } as const;
    const stage = { kind: "stage", sortOrder: 1, stageName: "Registry", bookedAt: new Date(), id: ROW } as const;

    expect(duesInput.safeParse({ filter: "next_7_days", cursor: dated }).success).toBe(true);
    expect(duesInput.safeParse({ filter: "awaiting_stage", cursor: stage }).success).toBe(true);
    expect(issuesOf(duesInput.safeParse({ filter: "awaiting_stage", cursor: dated }))).toEqual([
      { path: "cursor", message: "The cursor is of another filter." },
    ]);
    expect(duesInput.safeParse({ filter: "dated", cursor: stage }).success).toBe(false);
  });
});

describe("receiptSummarySchema (spec 0011, AC-13)", () => {
  it("reads back the bigints it was stored with as JSON strings", () => {
    const summary = {
      v: 1 as const,
      settled: [
        { installmentId: ROW, kind: "monthly" as const, number: 3, count: 24, appliedPaise: 31_250_00n, nowPaid: true },
      ],
      paidToDatePaise: 2_81_250_00n,
      payablePaise: 10_00_000_00n,
      balancePaise: 7_18_750_00n,
      nextDue: { kind: "monthly" as const, number: 4, count: 24, dueDate: "2027-05-05", leftPaise: 31_250_00n },
    };

    expect(receiptSummarySchema.parse(JSON.parse(storedJson(summary)))).toEqual(summary);
  });

  it("keeps a next due awaiting its stage with no date, and none once fully paid", () => {
    const base = { v: 1, settled: [], paidToDatePaise: "100", payablePaise: "100", balancePaise: "0" };

    expect(scheduleSummarySchema.parse({ ...base, nextDue: null }).nextDue).toBeNull();
    expect(
      scheduleSummarySchema.parse({
        ...base,
        nextDue: { kind: "plan_row", label: "Registry", dueDate: null, stageName: "Registry", leftPaise: 5 },
      }).nextDue,
    ).toMatchObject({ dueDate: null, stageName: "Registry", leftPaise: 5n });
  });

  // Spec 0016: the token and refund blocks, and the tokens a booking applied, read back from stored JSON.
  it("reads a token's and a refund's block, and a schedule with the tokens it applied", () => {
    const holdUntil = new Date("2026-12-01T06:30:00.000Z");
    const token = { kind: "token" as const, plotNumber: "57", holdUntil };
    const refund = { kind: "refund" as const, plotNumber: "57", tokenReceiptNumber: "AP/2026-27/00012" };
    const schedule = {
      v: 1 as const,
      tokens: [{ receiptNumber: "AP/2026-27/00012", amountPaise: 11_000_00n }],
      settled: [],
      paidToDatePaise: 11_000_00n,
      payablePaise: 10_00_000_00n,
      balancePaise: 9_89_000_00n,
      nextDue: null,
    };

    expect(receiptSummarySchema.parse(JSON.parse(storedJson(token)))).toEqual(token);
    expect(receiptSummarySchema.parse(JSON.parse(storedJson(refund)))).toEqual(refund);
    expect(receiptSummarySchema.parse(JSON.parse(storedJson(schedule)))).toEqual(schedule);
  });
});
