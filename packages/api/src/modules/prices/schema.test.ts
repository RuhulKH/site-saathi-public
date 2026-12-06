import { describe, expect, it } from "vitest";

import { MAX_PREMIUMS, MAX_RATE_PAISE_PER_SQFT, NOTE_MAX_LENGTH } from "./rules";
import {
  chargeSchema,
  draftChargeSchema,
  draftContentSchema,
  duplicateIn,
  jsonText,
  premiumSchema,
  priceSnapshotSchema,
  publishableContentSchema,
  publishInput,
} from "./schema";

const id = (n: number) => `01a17293-46c8-7292-99f1-${String(n).padStart(12, "0")}`;
const corner = (n = 1) => ({ id: id(n), when: "corner" as const, ratePaisePerSqft: 100_00n });
const legal = (n = 10) => ({ id: id(n), code: "legal" as const, basis: "flat" as const, amountPaise: 15_000_00n });

describe("premiums (spec 0010, AC-3)", () => {
  it("reads a stored premium's JSON numbers as bigints, and Takes off as a negative rate", () => {
    expect(premiumSchema.parse({ id: id(1), when: "corner", ratePaisePerSqft: -5_000 })).toEqual({
      id: id(1),
      when: "corner",
      ratePaisePerSqft: -5_000n,
    });
  });

  it("refuses a zero rate or one beyond the cap either way", () => {
    expect(premiumSchema.safeParse({ ...corner(), ratePaisePerSqft: 0n }).success).toBe(false);
    expect(premiumSchema.safeParse({ ...corner(), ratePaisePerSqft: MAX_RATE_PAISE_PER_SQFT + 1n }).success).toBe(
      false,
    );
    expect(premiumSchema.safeParse({ ...corner(), ratePaisePerSqft: -MAX_RATE_PAISE_PER_SQFT }).success).toBe(true);
  });

  it("gives Facing one to eight directions with no repeats, and Tag one trimmed tag of at most 40", () => {
    const facing = (facings: string[]) =>
      premiumSchema.safeParse({ id: id(2), when: "facing", facings, ratePaisePerSqft: 50_00n }).success;
    expect(facing(["e", "ne"])).toBe(true);
    expect(facing([])).toBe(false);
    expect(facing(["e", "e"])).toBe(false);
    expect(facing(["east"])).toBe(false);

    const tag = (value: string) =>
      premiumSchema.safeParse({ id: id(3), when: "tag", tag: value, ratePaisePerSqft: 50_00n });
    expect(tag("  Transformer side ").data).toMatchObject({ tag: "Transformer side" });
    expect(tag("   ").success).toBe(false);
    expect(tag("x".repeat(41)).success).toBe(false);
  });
});

describe("charges (spec 0010, AC-3)", () => {
  it("gives only a custom charge a label, and requires it there", () => {
    expect(chargeSchema.safeParse({ ...legal(), label: "Legal fee" }).success).toBe(false);
    const custom = { id: id(11), code: "custom", basis: "flat", amountPaise: 5_000_00n };
    expect(chargeSchema.safeParse(custom).success).toBe(false);
    expect(chargeSchema.safeParse({ ...custom, label: "Club membership" }).success).toBe(true);
    expect(chargeSchema.safeParse({ ...custom, label: "x".repeat(61) }).success).toBe(false);
  });

  it("keeps a per plot amount in whole rupees, and lets a per sq.ft one carry paise", () => {
    expect(chargeSchema.safeParse({ ...legal(), amountPaise: 15_000_50n }).success).toBe(false);
    const development = { id: id(12), code: "development", basis: "per_sqft", amountPaise: 150_50n };
    expect(chargeSchema.safeParse(development).success).toBe(true);
    expect(chargeSchema.safeParse({ ...development, amountPaise: MAX_RATE_PAISE_PER_SQFT + 1n }).success).toBe(false);
  });

  it("lets a draft leave an amount out, but never a published version", () => {
    const blank = { ...legal(), amountPaise: null };
    expect(draftChargeSchema.safeParse(blank).success).toBe(true);
    expect(chargeSchema.safeParse(blank).success).toBe(false);
  });
});

describe("duplicateIn (spec 0010, AC-3)", () => {
  it("refuses two premiums on one condition: a flag, a shared direction, or the same tag", () => {
    expect(duplicateIn({ premiums: [corner(1), corner(2)], charges: [] })).toBe("duplicate_premium");
    const facing = (n: number, facings: ("e" | "ne" | "n")[]) => ({
      id: id(n),
      when: "facing" as const,
      facings,
      ratePaisePerSqft: 50_00n,
    });
    expect(duplicateIn({ premiums: [facing(1, ["e", "ne"]), facing(2, ["ne"])], charges: [] })).toBe(
      "duplicate_premium",
    );
    expect(duplicateIn({ premiums: [facing(1, ["e", "ne"]), facing(2, ["n"])], charges: [] })).toBeNull();
    const tag = (n: number, value: string) => ({
      id: id(n),
      when: "tag" as const,
      tag: value,
      ratePaisePerSqft: -50_00n,
    });
    expect(duplicateIn({ premiums: [tag(1, "Pond side"), tag(2, "Pond side")], charges: [] })).toBe(
      "duplicate_premium",
    );
    expect(duplicateIn({ premiums: [tag(1, "Pond side"), tag(2, "Temple side")], charges: [] })).toBeNull();
  });

  it("refuses a standard charge twice, and lets custom charges repeat", () => {
    expect(duplicateIn({ premiums: [], charges: [legal(10), legal(11)] })).toBe("duplicate_charge");
    expect(duplicateIn({ premiums: [], charges: [{ code: "custom" }, { code: "custom" }, legal()] })).toBeNull();
  });
});

describe("draft and publishable content (spec 0010, AC-3, AC-6)", () => {
  const content = {
    note: "  Diwali rates  ",
    baseRatePaisePerSqft: 1_200_00n,
    premiums: [corner()],
    charges: [legal()],
  };

  it("lets a draft have no base rate, and trims the note, a blank one to none", () => {
    expect(draftContentSchema.parse({ ...content, baseRatePaisePerSqft: null })).toMatchObject({
      note: "Diwali rates",
      baseRatePaisePerSqft: null,
    });
    expect(draftContentSchema.parse({ ...content, note: "   " }).note).toBeNull();
    expect(draftContentSchema.safeParse({ ...content, note: "x".repeat(NOTE_MAX_LENGTH + 1) }).success).toBe(false);
  });

  it("needs the base rate and every amount to publish, and refuses duplicates in both", () => {
    expect(publishableContentSchema.safeParse(content).success).toBe(true);
    expect(publishableContentSchema.safeParse({ ...content, baseRatePaisePerSqft: null }).success).toBe(false);
    expect(
      publishableContentSchema.safeParse({ ...content, charges: [{ ...legal(), amountPaise: null }] }).success,
    ).toBe(false);
    const twice = { ...content, premiums: [corner(1), corner(2)] };
    expect(draftContentSchema.safeParse(twice).success).toBe(false);
    expect(publishableContentSchema.safeParse(twice).success).toBe(false);
  });

  it("holds at most 20 premiums", () => {
    const many = Array.from({ length: MAX_PREMIUMS + 1 }, (_, n) => ({
      id: id(n + 100),
      when: "tag" as const,
      tag: `Tag ${n}`,
      ratePaisePerSqft: 10_00n,
    }));
    expect(draftContentSchema.safeParse({ ...content, premiums: many }).success).toBe(false);
  });
});

describe("the price snapshot (spec 0010, AC-14, AC-15)", () => {
  const snapshot = {
    v: 1 as const,
    priceListId: id(1),
    version: 3,
    pricedAt: new Date("2026-11-24T05:30:00.123Z"),
    areaSqft: "1234.56",
    lines: [
      { group: "base" as const, basis: "per_sqft" as const, ratePaisePerSqft: 120_000n, amountPaise: 14_81_472_00n },
    ],
    listPricePaise: 14_81_472_00n,
    discountPaise: 0n,
    totalPaise: 14_81_472_00n,
  };

  it("survives the JSONB round trip: bigints as JSON numbers, the instant as ISO text", () => {
    const stored = JSON.parse(jsonText(snapshot)) as unknown;
    expect(stored).toMatchObject({ pricedAt: "2026-11-24T05:30:00.123Z", listPricePaise: 1_481_472_00 });
    expect(priceSnapshotSchema.parse(stored)).toEqual(snapshot);
  });

  it("keeps the sold area to two decimals", () => {
    expect(priceSnapshotSchema.safeParse({ ...snapshot, areaSqft: "1234.5" }).success).toBe(false);
    expect(priceSnapshotSchema.safeParse({ ...snapshot, v: 2 }).success).toBe(false);
  });
});

describe("publishInput (spec 0010, AC-6)", () => {
  it("takes Now or a time, nothing else", () => {
    const base = { priceListId: id(1), updatedAt: new Date() };
    expect(publishInput.safeParse({ ...base, when: { kind: "now" } }).success).toBe(true);
    expect(publishInput.safeParse({ ...base, when: { kind: "at", at: new Date() } }).success).toBe(true);
    expect(publishInput.safeParse({ ...base, when: { kind: "later" } }).success).toBe(false);
  });
});
