import { describe, expect, it } from "vitest";

import { percentText } from "@/components/domain/plan-line";

import {
  blankState,
  bpOf,
  checkState,
  fieldOrder,
  newRow,
  rowField,
  sharesTotal,
  stateOf,
  type EditorState,
} from "./editor-state";

const WALL = "0193c9a2-7e4b-7000-8000-000000000001";
const ROADS = "0193c9a2-7e4b-7000-8000-000000000002";
const LIVE = new Set([WALL, ROADS]);

const nextKey = () => crypto.randomUUID();

/** A form of one type with a name, ready to change one field at a time. */
function form(type: EditorState["type"], patch: Partial<EditorState> = {}): EditorState {
  return { ...blankState(nextKey()), name: "Plan", type, ...patch };
}

describe("percent text (spec 0011, AC-1)", () => {
  it("reads percents with at most two decimals as basis points", () => {
    expect(bpOf("25")).toBe(2500);
    expect(bpOf("12.5")).toBe(1250);
    expect(bpOf(" 0.01 ")).toBe(1);
    expect(bpOf("100")).toBe(10000);
    expect(bpOf("12.345")).toBeNull();
    expect(bpOf("")).toBeNull();
    expect(bpOf("-5")).toBeNull();
    expect(bpOf("5%")).toBeNull();
  });

  it("writes basis points back the way a person types them", () => {
    expect(percentText(2500)).toBe("25");
    expect(percentText(1250)).toBe("12.5");
    expect(percentText(1)).toBe("0.01");
    expect(percentText(999)).toBe("9.99");
  });
});

describe("checkState", () => {
  it("builds full payment rules from the typed discount and days", () => {
    expect(checkState(form("full_payment", { discount: "5", dueDays: "15" }), LIVE)).toEqual({
      plan: { type: "full_payment", rules: { discountBp: 500, dueDays: 15 } },
      name: "Plan",
      problems: new Map(),
    });
  });

  it("builds down payment plus monthly rules, the seed's numbers by default", () => {
    expect(checkState({ ...blankState(nextKey()), name: " 25% down, 24 monthly " }, LIVE)).toEqual({
      plan: {
        type: "down_payment_emi",
        rules: { downPaymentBp: 2500, downPaymentDueDays: 7, count: 24, dayOfMonth: 5, startGapMonths: 1 },
      },
      name: "25% down, 24 monthly",
      problems: new Map(),
    });
  });

  it("flags each field outside the server's limits, and still builds the rules for the sample without a name", () => {
    const checked = checkState(
      form("down_payment_emi", { name: "", downPayment: "95", count: "0", dayOfMonth: "32", startGapMonths: "1.5" }),
      LIVE,
    );
    expect(checked.plan).toBeNull();
    expect(Object.fromEntries(checked.problems)).toEqual({
      name: { kind: "required" },
      downPayment: { kind: "percent_range", min: "0", max: "90" },
      count: { kind: "range", min: 1, max: 240 },
      dayOfMonth: { kind: "range", min: 1, max: 31 },
      startGapMonths: { kind: "not_whole" },
    });

    const unnamed = checkState(form("full_payment", { name: "", discount: "30.01" }), LIVE);
    expect(unnamed.problems.get("discount")).toEqual({ kind: "percent_range", min: "0", max: "30" });
    expect(checkState(form("full_payment", { name: "" }), LIVE)).toMatchObject({
      plan: { type: "full_payment" },
      problems: new Map([["name", { kind: "required" }]]),
    });
  });

  it("builds milestone rows with stage and day dues when the shares make 100%", () => {
    const rows = [
      { ...newRow("a"), label: " On booking ", share: "10", days: "7" },
      { ...newRow("b"), label: "Wall", share: "90", due: "stage" as const, milestoneId: WALL, daysToPay: "15" },
    ];
    expect(checkState(form("milestone", { rows }), LIVE).plan).toEqual({
      type: "milestone",
      rules: {
        rows: [
          { label: "On booking", shareBp: 1000, due: { kind: "after_start", days: 7 } },
          { label: "Wall", shareBp: 9000, due: { kind: "stage", milestoneId: WALL, daysToPay: 15 } },
        ],
      },
    });
  });

  it("refuses shares that are not 100%, a milestone plan with no stage row, and no rows at all", () => {
    const short = [
      { ...newRow("a"), label: "A", share: "50" },
      { ...newRow("b"), label: "B", share: "49.99", days: "30" },
    ];
    expect(sharesTotal(short)).toBe("99.99");
    expect(checkState(form("custom", { rows: short }), LIVE)).toMatchObject({
      plan: null,
      problems: new Map([["rows", { kind: "shares_not_whole", total: "99.99" }]]),
    });

    const whole = [{ ...newRow("a"), label: "All", share: "100" }];
    expect(checkState(form("milestone", { rows: whole }), LIVE).problems.get("rows")).toEqual({
      kind: "needs_stage_row",
    });
    expect(checkState(form("custom", { rows: whole }), LIVE).problems.size).toBe(0);
    expect(checkState(form("custom", { rows: [] }), LIVE).problems.get("rows")).toEqual({ kind: "required" });
  });

  it("flags a row's own mistakes on that row: label, share, days, and a missing or archived stage", () => {
    const rows = [
      { ...newRow("a"), label: "", share: "0", days: "3651" },
      { ...newRow("b"), label: "Wall", share: "50", due: "stage" as const, milestoneId: null, daysToPay: "366" },
      { ...newRow("c"), label: "Gone", share: "50", due: "stage" as const, milestoneId: "archived-stage" },
    ];
    const checked = checkState(form("milestone", { rows }), LIVE);
    expect(Object.fromEntries(checked.problems)).toEqual({
      [rowField("a", "label")]: { kind: "required" },
      [rowField("a", "share")]: { kind: "percent_range", min: "0.01", max: "100" },
      [rowField("a", "days")]: { kind: "range", min: 0, max: 3650 },
      [rowField("b", "stage")]: { kind: "stage_required" },
      [rowField("b", "daysToPay")]: { kind: "range", min: 0, max: 365 },
      [rowField("c", "stage")]: { kind: "stage_not_live" },
    });
    // The first problem in reading order is where focus goes on save.
    expect(fieldOrder(form("milestone", { rows })).find((field) => checked.problems.has(field))).toBe(
      rowField("a", "label"),
    );
  });
});

describe("stateOf", () => {
  it("loads a saved plan's rules back into the form unchanged", () => {
    const plans = [
      { type: "full_payment" as const, rules: { discountBp: 250, dueDays: 30 } },
      {
        type: "down_payment_emi" as const,
        rules: { downPaymentBp: 0, downPaymentDueDays: 0, count: 12, dayOfMonth: 31, startGapMonths: 0 },
      },
      {
        type: "custom" as const,
        rules: {
          rows: [
            { label: "First", shareBp: 3333, due: { kind: "after_start" as const, days: 15 } },
            { label: "Rest", shareBp: 6667, due: { kind: "stage" as const, milestoneId: ROADS, daysToPay: 30 } },
          ],
        },
      },
    ];
    for (const plan of plans) {
      const state = stateOf({ ...plan, name: "Saved", isDefault: true }, nextKey);
      expect(state).toMatchObject({ name: "Saved", isDefault: true, type: plan.type });
      expect(checkState(state, LIVE)).toEqual({ plan, name: "Saved", problems: new Map() });
    }
  });
});
