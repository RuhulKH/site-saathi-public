import { planRulesSchema, type PlanDefinition } from "@site-saathi/api/modules/payments/plan-rules";
import {
  MAX_DOWN_PAYMENT_BP,
  MAX_DUE_DAYS,
  MAX_MONTHLY_COUNT,
  MAX_PLAN_DISCOUNT_BP,
  MAX_ROW_DAYS,
  MAX_START_GAP_MONTHS,
  PLAN_NAME_MAX,
  ROW_LABEL_MAX,
  WHOLE_BP,
  type PaymentPlanType,
} from "@site-saathi/api/modules/payments/rules";

import { percentText } from "@/components/domain/plan-line";

// The plan editor's form (spec 0011, AC-1). Numbers stay as typed text until they are checked, so a half typed
// `12.` never jumps; `checkState` holds them to the server's own limits, field by field, and builds the rules
// `planRulesSchema` accepts. Percentages become basis points (25% is 2500), never floats.

/** One row of a milestone linked or custom plan. `key` is stable for React and for field ids. */
export type RowState = {
  key: string;
  label: string;
  /** Percent text. */
  share: string;
  due: "after_start" | "stage";
  /** Days after the start, for `after_start`. */
  days: string;
  /** The stage, for `stage`. */
  milestoneId: string | null;
  daysToPay: string;
};

/**
 * Every type's fields at once, so switching the type of a new plan keeps what was typed. Only the chosen type's
 * fields are checked and sent; a saved plan's type never changes.
 */
export type EditorState = {
  name: string;
  type: PaymentPlanType;
  isDefault: boolean;
  discount: string;
  dueDays: string;
  downPayment: string;
  downPaymentDueDays: string;
  count: string;
  dayOfMonth: string;
  startGapMonths: string;
  rows: RowState[];
};

/** What is wrong with one field, worded on the page. */
export type Problem =
  | {
      kind: "required" | "not_percent" | "not_whole" | "stage_required" | "stage_not_live" | "needs_stage_row";
    }
  /** From the server: another live plan has the name. */
  | { kind: "name_taken" }
  | { kind: "too_long"; max: number }
  | { kind: "range"; min: number; max: number }
  | { kind: "percent_range"; min: string; max: string }
  | { kind: "shares_not_whole"; total: string };

export type RowField = "label" | "share" | "days" | "stage" | "daysToPay";

/**
 * Where a problem shows: the plan's own fields by name (`name`, `discount`, …), `rows` for the rows as a whole,
 * and `row:<key>:<field>` for one row's field.
 */
export function rowField(key: string, field: RowField): string {
  return `row:${key}:${field}`;
}

const PERCENT = /^(\d{1,3})(?:\.(\d{1,2}))?$/;
const WHOLE = /^\d{1,5}$/;

/** A typed percent (`12.5`) in basis points (1250), or null unless it is a number with at most two decimals. */
export function bpOf(text: string): number | null {
  const match = PERCENT.exec(text.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

function wholeOf(text: string): number | null {
  const trimmed = text.trim();
  return WHOLE.test(trimmed) ? Number(trimmed) : null;
}

/** An empty row, due on the start date. */
export function newRow(key: string): RowState {
  return { key, label: "", share: "", due: "after_start", days: "0", milestoneId: null, daysToPay: "15" };
}

/** The seed's numbers (spec 0011, AC-18): what most sites start from. */
const STARTING_FIELDS = {
  discount: "0",
  dueDays: "15",
  downPayment: "25",
  downPaymentDueDays: "7",
  count: "24",
  dayOfMonth: "5",
  startGapMonths: "1",
} as const;

/** The form for a new plan: down payment plus monthly, the most common, and one empty row for the row types. */
export function blankState(key: string): EditorState {
  return { name: "", type: "down_payment_emi", isDefault: false, ...STARTING_FIELDS, rows: [newRow(key)] };
}

/** The form for a saved plan; the other types' fields keep their starting numbers, unused. */
export function stateOf(
  plan: PlanDefinition & { name: string; isDefault: boolean },
  newKey: () => string,
): EditorState {
  const base: EditorState = {
    name: plan.name,
    type: plan.type,
    isDefault: plan.isDefault,
    ...STARTING_FIELDS,
    rows: [],
  };
  switch (plan.type) {
    case "full_payment":
      return { ...base, discount: percentText(plan.rules.discountBp), dueDays: String(plan.rules.dueDays) };
    case "down_payment_emi":
      return {
        ...base,
        downPayment: percentText(plan.rules.downPaymentBp),
        downPaymentDueDays: String(plan.rules.downPaymentDueDays),
        count: String(plan.rules.count),
        dayOfMonth: String(plan.rules.dayOfMonth),
        startGapMonths: String(plan.rules.startGapMonths),
      };
    case "milestone":
    case "custom":
      return {
        ...base,
        rows: plan.rules.rows.map((row) => ({
          ...newRow(newKey()),
          label: row.label,
          share: percentText(row.shareBp),
          due: row.due.kind,
          ...(row.due.kind === "after_start"
            ? { days: String(row.due.days) }
            : { milestoneId: row.due.milestoneId, daysToPay: String(row.due.daysToPay) }),
        })),
      };
  }
}

/** What the rows' shares add up to so far, as a percent; a share not yet a number counts as 0. */
export function sharesTotal(rows: readonly RowState[]): string {
  return percentText(rows.reduce((sum, row) => sum + (bpOf(row.share) ?? 0), 0));
}

/**
 * The checked form: the plan's rules when every rule field is right (the sample schedule shows them even before
 * a name is typed), the trimmed name, and each field's problem. Ready to save when there are no problems.
 */
export type Checked = { plan: PlanDefinition | null; name: string; problems: ReadonlyMap<string, Problem> };

/**
 * Checks the form against the limits the server's `planRulesSchema` holds (AC-1), so each mistake shows beside its
 * field, and builds the rules to send. A stage row must wait for one of `liveStages`.
 */
export function checkState(state: EditorState, liveStages: ReadonlySet<string>): Checked {
  const problems = new Map<string, Problem>();
  const name = state.name.trim();
  if (name === "") problems.set("name", { kind: "required" });
  else if (name.length > PLAN_NAME_MAX) problems.set("name", { kind: "too_long", max: PLAN_NAME_MAX });

  const percent = (field: string, text: string, min: number, max: number): number | null => {
    const bp = bpOf(text);
    if (bp === null) problems.set(field, { kind: "not_percent" });
    else if (bp < min || bp > max)
      problems.set(field, { kind: "percent_range", min: percentText(min), max: percentText(max) });
    else return bp;
    return null;
  };
  const whole = (field: string, text: string, min: number, max: number): number | null => {
    const value = wholeOf(text);
    if (value === null) problems.set(field, { kind: "not_whole" });
    else if (value < min || value > max) problems.set(field, { kind: "range", min, max });
    else return value;
    return null;
  };

  let plan: PlanDefinition | null = null;
  switch (state.type) {
    case "full_payment": {
      const discountBp = percent("discount", state.discount, 0, MAX_PLAN_DISCOUNT_BP);
      const dueDays = whole("dueDays", state.dueDays, 0, MAX_DUE_DAYS);
      if (discountBp !== null && dueDays !== null) plan = { type: "full_payment", rules: { discountBp, dueDays } };
      break;
    }
    case "down_payment_emi": {
      const downPaymentBp = percent("downPayment", state.downPayment, 0, MAX_DOWN_PAYMENT_BP);
      const downPaymentDueDays = whole("downPaymentDueDays", state.downPaymentDueDays, 0, MAX_DUE_DAYS);
      const count = whole("count", state.count, 1, MAX_MONTHLY_COUNT);
      const dayOfMonth = whole("dayOfMonth", state.dayOfMonth, 1, 31);
      const startGapMonths = whole("startGapMonths", state.startGapMonths, 0, MAX_START_GAP_MONTHS);
      if (
        downPaymentBp !== null &&
        downPaymentDueDays !== null &&
        count !== null &&
        dayOfMonth !== null &&
        startGapMonths !== null
      ) {
        plan = {
          type: "down_payment_emi",
          rules: { downPaymentBp, downPaymentDueDays, count, dayOfMonth, startGapMonths },
        };
      }
      break;
    }
    case "milestone":
    case "custom": {
      const rows = state.rows.map((row) => {
        const label = row.label.trim();
        if (label === "") problems.set(rowField(row.key, "label"), { kind: "required" });
        else if (label.length > ROW_LABEL_MAX)
          problems.set(rowField(row.key, "label"), { kind: "too_long", max: ROW_LABEL_MAX });
        const shareBp = percent(rowField(row.key, "share"), row.share, 1, WHOLE_BP);
        if (row.due === "after_start") {
          const days = whole(rowField(row.key, "days"), row.days, 0, MAX_ROW_DAYS);
          return shareBp === null || days === null
            ? null
            : { label, shareBp, due: { kind: "after_start" as const, days } };
        }
        if (row.milestoneId === null) problems.set(rowField(row.key, "stage"), { kind: "stage_required" });
        else if (!liveStages.has(row.milestoneId)) problems.set(rowField(row.key, "stage"), { kind: "stage_not_live" });
        const daysToPay = whole(rowField(row.key, "daysToPay"), row.daysToPay, 0, MAX_DUE_DAYS);
        return shareBp === null || daysToPay === null || row.milestoneId === null
          ? null
          : { label, shareBp, due: { kind: "stage" as const, milestoneId: row.milestoneId, daysToPay } };
      });
      if (state.rows.length === 0) problems.set("rows", { kind: "required" });
      else if (state.type === "milestone" && !state.rows.some((row) => row.due === "stage"))
        problems.set("rows", { kind: "needs_stage_row" });
      else if (rows.every((row) => row !== null) && sharesTotal(state.rows) !== percentText(WHOLE_BP))
        problems.set("rows", { kind: "shares_not_whole", total: sharesTotal(state.rows) });

      const ready = rows.flatMap((row) => (row === null ? [] : [row]));
      if (ready.length === rows.length && !problems.has("rows")) {
        const parsed = planRulesSchema.safeParse({ type: state.type, rules: { rows: ready } });
        if (parsed.success) plan = parsed.data;
      }
      break;
    }
  }
  return { plan, name, problems };
}

/** The order problems are visited in, for moving focus to the first one on save. */
export function fieldOrder(state: EditorState): string[] {
  switch (state.type) {
    case "full_payment":
      return ["name", "discount", "dueDays"];
    case "down_payment_emi":
      return ["name", "downPayment", "downPaymentDueDays", "count", "dayOfMonth", "startGapMonths"];
    case "milestone":
    case "custom":
      return [
        "name",
        ...state.rows.flatMap((row) =>
          (["label", "share", "days", "stage", "daysToPay"] as const).map((field) => rowField(row.key, field)),
        ),
        "rows",
      ];
  }
}
