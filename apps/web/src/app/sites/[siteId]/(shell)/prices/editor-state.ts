// The draft editor's state (spec 0010, AC-3): plain rows the form edits, turned into a save input with
// every field's problem named. Pure, so it is tested on its own.
import { MAX_TOTAL_PAISE } from "@site-saathi/api/modules/bookings/rules";
import type { Facing } from "@site-saathi/api/modules/maps/doc";
import {
  MAX_RATE_PAISE_PER_SQFT,
  type ChargeBasis,
  type ChargeCode,
  type PremiumCondition,
} from "@site-saathi/api/modules/prices/rules";
import {
  duplicateIn,
  jsonText,
  type DraftCharge,
  type DraftContent,
  type Premium,
} from "@site-saathi/api/modules/prices/schema";

export type PremiumRow = {
  id: string;
  when: PremiumCondition;
  /** Kept while another condition is picked, so switching back restores them. */
  facings: Facing[];
  tag: string;
  change: "adds" | "takes_off";
  /** Above zero, as typed; `change` gives the sign. */
  amountPaise: bigint | null;
};

export type ChargeRow = {
  id: string;
  code: ChargeCode;
  label: string;
  basis: ChargeBasis;
  amountPaise: bigint | null;
};

export type EditorState = {
  note: string;
  baseRatePaisePerSqft: bigint | null;
  premiums: PremiumRow[];
  charges: ChargeRow[];
};

/** Why one field cannot be saved; the form words each from `draft.errors`. */
export type FieldProblem = "amountRequired" | "facings" | "tag" | "label" | "wholeRupees" | "tooLarge";

export type SaveCheck =
  | { ok: true; content: DraftContent }
  | {
      ok: false;
      problems: ReadonlyMap<string, FieldProblem>;
      duplicate: "duplicate_premium" | "duplicate_charge" | null;
    };

/** A field's key in the problems map: `baseRate`, or `<row id>.<field>`. */
export const fieldKey = (rowId: string, field: "amount" | "facings" | "tag" | "label") => `${rowId}.${field}`;

export function editorStateOf(version: {
  note: string | null;
  baseRatePaisePerSqft: bigint | null;
  premiums: readonly Premium[];
  charges: readonly DraftCharge[];
}): EditorState {
  return {
    note: version.note ?? "",
    baseRatePaisePerSqft: version.baseRatePaisePerSqft,
    premiums: version.premiums.map((premium) => ({
      id: premium.id,
      when: premium.when,
      facings: premium.when === "facing" ? [...premium.facings] : [],
      tag: premium.when === "tag" ? premium.tag : "",
      change: premium.ratePaisePerSqft < 0n ? "takes_off" : "adds",
      amountPaise: premium.ratePaisePerSqft < 0n ? -premium.ratePaisePerSqft : premium.ratePaisePerSqft,
    })),
    charges: version.charges.map((charge) => ({
      id: charge.id,
      code: charge.code,
      label: charge.label ?? "",
      basis: charge.basis,
      amountPaise: charge.amountPaise,
    })),
  };
}

export function newPremium(id: string): PremiumRow {
  return { id, when: "corner", facings: [], tag: "", change: "adds", amountPaise: null };
}

export function newCharge(id: string): ChargeRow {
  return { id, code: "custom", label: "", basis: "flat", amountPaise: null };
}

/** Whether two states would save the same content: the form's "unsaved changes". */
export function sameContent(a: EditorState, b: EditorState): boolean {
  const content = (state: EditorState) => ({
    ...state,
    note: state.note.trim(),
    // Hidden facings and tags do not save, so they never count as a change.
    premiums: state.premiums.map((premium) => ({
      ...premium,
      facings: premium.when === "facing" ? premium.facings : [],
      tag: premium.when === "tag" ? premium.tag : "",
    })),
    charges: state.charges.map((charge) => ({ ...charge, label: charge.code === "custom" ? charge.label : "" })),
  });
  return jsonText(content(a)) === jsonText(content(b));
}

/** Publish needs the base rate and every charge amount (AC-6); premium amounts are needed to save at all. */
export function isComplete(state: EditorState): boolean {
  return state.baseRatePaisePerSqft !== null && state.charges.every((charge) => charge.amountPaise !== null);
}

/**
 * The save input, or every field that blocks it (AC-3). A draft may leave the base rate and charge
 * amounts empty; a premium needs its amount, a Facing premium a direction, a Tag premium its tag, and a
 * custom charge its label. Two premiums on one condition, or a standard charge twice, block it too.
 */
export function saveCheckOf(state: EditorState): SaveCheck {
  const problems = new Map<string, FieldProblem>();
  const rate = state.baseRatePaisePerSqft;
  if (rate !== null && rate > MAX_RATE_PAISE_PER_SQFT) problems.set("baseRate", "tooLarge");

  const premiums: Premium[] = [];
  for (const row of state.premiums) {
    if (row.amountPaise === null || row.amountPaise === 0n) problems.set(fieldKey(row.id, "amount"), "amountRequired");
    else if (row.amountPaise > MAX_RATE_PAISE_PER_SQFT) problems.set(fieldKey(row.id, "amount"), "tooLarge");
    if (row.when === "facing" && row.facings.length === 0) problems.set(fieldKey(row.id, "facings"), "facings");
    if (row.when === "tag" && row.tag.trim() === "") problems.set(fieldKey(row.id, "tag"), "tag");
    const signed = (row.change === "takes_off" ? -1n : 1n) * (row.amountPaise ?? 0n);
    const base = { id: row.id, ratePaisePerSqft: signed };
    premiums.push(
      row.when === "facing"
        ? { ...base, when: "facing", facings: row.facings }
        : row.when === "tag"
          ? { ...base, when: "tag", tag: row.tag.trim() }
          : { ...base, when: row.when },
    );
  }

  const charges: DraftCharge[] = [];
  for (const row of state.charges) {
    const label = row.label.trim();
    if (row.code === "custom" && label === "") problems.set(fieldKey(row.id, "label"), "label");
    const amount = row.amountPaise;
    if (amount !== null && row.basis === "flat" && amount % 100n !== 0n) {
      problems.set(fieldKey(row.id, "amount"), "wholeRupees");
    } else if (amount !== null && amount > (row.basis === "flat" ? MAX_TOTAL_PAISE : MAX_RATE_PAISE_PER_SQFT)) {
      problems.set(fieldKey(row.id, "amount"), "tooLarge");
    }
    charges.push({
      id: row.id,
      code: row.code,
      ...(row.code === "custom" ? { label } : {}),
      basis: row.basis,
      amountPaise: amount === 0n ? null : amount,
    });
  }

  const content: DraftContent = {
    note: state.note.trim() || null,
    baseRatePaisePerSqft: rate === 0n ? null : rate,
    premiums,
    charges,
  };
  const duplicate = duplicateIn(content);
  if (problems.size > 0 || duplicate !== null) return { ok: false, problems, duplicate };
  return { ok: true, content };
}
