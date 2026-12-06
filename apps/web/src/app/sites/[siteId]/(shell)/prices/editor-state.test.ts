import { describe, expect, it } from "vitest";

import { editorStateOf, fieldKey, isComplete, newCharge, newPremium, sameContent, saveCheckOf } from "./editor-state";

const P1 = "01a17293-46c8-7292-99f1-495712c09601";
const P2 = "01a17293-46c8-7292-99f1-495712c09602";
const C1 = "01a17293-46c8-7292-99f1-495712c09701";
const C2 = "01a17293-46c8-7292-99f1-495712c09702";

const STORED = {
  note: "Diwali",
  baseRatePaisePerSqft: 120_000n,
  premiums: [
    { id: P1, when: "facing" as const, facings: ["e" as const, "ne" as const], ratePaisePerSqft: 5_000n },
    { id: P2, when: "tag" as const, tag: "Transformer side", ratePaisePerSqft: -5_000n },
  ],
  charges: [
    { id: C1, code: "legal" as const, basis: "flat" as const, amountPaise: 15_000_00n },
    { id: C2, code: "custom" as const, label: "Club", basis: "per_sqft" as const, amountPaise: null },
  ],
};

describe("the draft editor's state (spec 0010, AC-3)", () => {
  it("turns a stored draft into rows and back into the same save input", () => {
    const state = editorStateOf(STORED);

    expect(state.premiums[1]).toMatchObject({
      when: "tag",
      tag: "Transformer side",
      change: "takes_off",
      amountPaise: 5_000n,
    });
    expect(saveCheckOf(state)).toEqual({ ok: true, content: STORED });
  });

  it("needs a premium's amount, a direction for Facing, a tag for Tag, and a custom charge's label", () => {
    const state = {
      ...editorStateOf(STORED),
      premiums: [
        { ...newPremium(P1), when: "facing" as const },
        { ...newPremium(P2), when: "tag" as const, amountPaise: 100n },
      ],
      charges: [{ ...newCharge(C1), amountPaise: 100n }],
    };

    const check = saveCheckOf(state);

    expect(check.ok).toBe(false);
    expect(!check.ok && Object.fromEntries(check.problems)).toEqual({
      [fieldKey(P1, "amount")]: "amountRequired",
      [fieldKey(P1, "facings")]: "facings",
      [fieldKey(P2, "tag")]: "tag",
      [fieldKey(C1, "label")]: "label",
    });
  });

  it("keeps flat charges to whole rupees and rates within the cap", () => {
    const state = {
      ...editorStateOf(STORED),
      baseRatePaisePerSqft: 10_000_001n,
      charges: [{ ...newCharge(C1), code: "legal" as const, amountPaise: 15_000_50n }],
    };

    const check = saveCheckOf(state);

    expect(!check.ok && Object.fromEntries(check.problems)).toEqual({
      baseRate: "tooLarge",
      [fieldKey(C1, "amount")]: "wholeRupees",
    });
  });

  it("names two premiums on one condition, and a standard charge listed twice", () => {
    const base = editorStateOf(STORED);
    const corners = {
      ...base,
      premiums: [
        { ...newPremium(P1), amountPaise: 100n },
        { ...newPremium(P2), amountPaise: 200n },
      ],
    };
    const legalTwice = {
      ...base,
      charges: [
        { ...newCharge(C1), code: "legal" as const },
        { ...newCharge(C2), code: "legal" as const },
      ],
    };

    expect(saveCheckOf(corners)).toMatchObject({ ok: false, duplicate: "duplicate_premium" });
    expect(saveCheckOf(legalTwice)).toMatchObject({ ok: false, duplicate: "duplicate_charge" });
  });

  it("counts only saved content as a change, and needs every amount to publish", () => {
    const state = editorStateOf(STORED);
    const facingKept = { ...state, premiums: [{ ...state.premiums[1]!, facings: ["n" as const] }, state.premiums[0]!] };

    expect(sameContent(state, { ...state, note: " Diwali " })).toBe(true);
    expect(
      sameContent(state, { ...state, premiums: [state.premiums[0]!, { ...state.premiums[1]!, facings: ["n"] }] }),
    ).toBe(true);
    expect(sameContent(state, facingKept)).toBe(false);
    expect(sameContent(state, { ...state, baseRatePaisePerSqft: 1n })).toBe(false);
    expect(isComplete(state)).toBe(false);
    expect(isComplete({ ...state, charges: state.charges.map((charge) => ({ ...charge, amountPaise: 100n })) })).toBe(
      true,
    );
    expect(isComplete({ ...state, baseRatePaisePerSqft: null, charges: [] })).toBe(false);
  });
});
