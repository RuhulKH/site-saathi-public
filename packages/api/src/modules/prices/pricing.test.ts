import { describe, expect, it } from "vitest";

import { MAX_TOTAL_PAISE } from "../bookings/rules";
import { centiOf, centiOfText, inForceAt, isPriced, lineAmount, priceOf, type PriceablePlot } from "./pricing";
import type { Charge, Premium, PriceContent } from "./schema";

const rupees = (value: number) => BigInt(Math.round(value * 100));

/** A premium's fields without its id and rate, for each condition in turn. */
type PremiumFields<P = Premium> = P extends Premium ? Omit<P, "id" | "ratePaisePerSqft"> : never;

const premium = ({ rate, ...fields }: PremiumFields & { rate: number }): Premium =>
  ({ id: crypto.randomUUID(), ...fields, ratePaisePerSqft: rupees(rate) }) as Premium;

const charge = (code: Charge["code"], basis: Charge["basis"], amount: number, label?: string): Charge => ({
  id: crypto.randomUUID(),
  code,
  ...(label === undefined ? {} : { label }),
  basis,
  amountPaise: rupees(amount),
});

const plot = (fields: Partial<PriceablePlot> = {}): PriceablePlot => ({
  areaCenti: 100_000n,
  isCorner: false,
  gardenFacing: false,
  mainRoad: false,
  facing: null,
  tags: [],
  ...fields,
});

/** The spec's worked example (AC-4). */
const EXAMPLE: PriceContent = {
  note: null,
  baseRatePaisePerSqft: rupees(1200),
  premiums: [premium({ when: "corner", rate: 100 }), premium({ when: "facing", facings: ["e", "ne"], rate: 50 })],
  charges: [
    charge("development", "per_sqft", 150),
    charge("legal", "flat", 15_000),
    charge("registration", "flat", 10_000),
    charge("maintenance_deposit", "flat", 25_000),
  ],
};

describe("priceOf (spec 0010, AC-4)", () => {
  it("prices the worked example to the rupee", () => {
    const result = priceOf(EXAMPLE, plot({ areaCenti: centiOf(1234.56), isCorner: true, facing: "e" }));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.lines.map((line) => line.amountPaise)).toEqual(
      [1_481_472, 123_456, 61_728, 185_184, 15_000, 10_000, 25_000].map((value) => rupees(value)),
    );
    expect(result.listPricePaise).toBe(rupees(1_901_840));
    expect(result.lines.map((line) => line.group)).toEqual([
      "base",
      "premium",
      "premium",
      "charge",
      "charge",
      "charge",
      "charge",
    ]);
    expect(result.lines[2]).toMatchObject({ when: "facing", facings: ["e", "ne"], ratePaisePerSqft: rupees(50) });
    expect(result.lines[3]).toMatchObject({ code: "development", basis: "per_sqft", ratePaisePerSqft: rupees(150) });
    expect(result.lines[4]).not.toHaveProperty("ratePaisePerSqft");
  });

  it("rounds each line on its own, halves away from zero", () => {
    const rebate = { ...EXAMPLE, premiums: [premium({ when: "corner", rate: -12.5 })], charges: [] };

    const result = priceOf(rebate, plot({ areaCenti: centiOf(1000.04), isCorner: true }));

    expect(result.ok && result.lines[1]?.amountPaise).toBe(rupees(-12_501));
    expect(lineAmount(5_000n, 1n)).toBe(100n);
    expect(lineAmount(4_999n, 1n)).toBe(0n);
    expect(lineAmount(-5_000n, 1n)).toBe(-100n);
  });

  it("never meets a Facing premium on a plot with no facing", () => {
    const result = priceOf(EXAMPLE, plot({ facing: null }));

    expect(result.ok && result.lines.filter((line) => line.group === "premium")).toEqual([]);
  });

  it("meets a Facing premium only on a chosen direction", () => {
    expect(priceOf(EXAMPLE, plot({ facing: "ne" })).ok && priceOf(EXAMPLE, plot({ facing: "ne" }))).toMatchObject({
      lines: expect.arrayContaining([expect.objectContaining({ when: "facing" })]),
    });
    const west = priceOf(EXAMPLE, plot({ facing: "w" }));
    expect(west.ok && west.lines.some((line) => line.group === "premium")).toBe(false);
  });

  it("meets a Tag premium when the plot carries the tag, and carries the tag on the line", () => {
    const list = { ...EXAMPLE, premiums: [premium({ when: "tag", tag: "Transformer side", rate: -50 })] };

    const tagged = priceOf(list, plot({ tags: ["Park", "Transformer side"] }));
    const plain = priceOf(list, plot({ tags: ["transformer side"] }));

    expect(tagged.ok && tagged.lines[1]).toMatchObject({ group: "premium", tag: "Transformer side" });
    expect(plain.ok && plain.lines.some((line) => line.group === "premium")).toBe(false);
  });

  it("meets the flag premiums from the plot's flags", () => {
    const list = {
      ...EXAMPLE,
      premiums: [
        premium({ when: "garden_facing", rate: 30 }),
        premium({ when: "main_road", rate: 20 }),
        premium({ when: "corner", rate: 10 }),
      ],
      charges: [],
    };

    const result = priceOf(list, plot({ gardenFacing: true, mainRoad: true }));

    expect(result.ok && result.lines.map((line) => (line.group === "premium" ? line.when : line.group))).toEqual([
      "base",
      "garden_facing",
      "main_road",
    ]);
  });

  it("keeps a custom charge's label", () => {
    const list = { ...EXAMPLE, premiums: [], charges: [charge("custom", "flat", 5_000, "Club membership")] };

    const result = priceOf(list, plot());

    expect(result.ok && result.lines[1]).toEqual({
      group: "charge",
      code: "custom",
      label: "Club membership",
      basis: "flat",
      amountPaise: rupees(5_000),
    });
  });

  it("gives no price when the base rate plus the met premiums is not above zero", () => {
    const list = { ...EXAMPLE, premiums: [premium({ when: "corner", rate: -1200 })] };

    expect(priceOf(list, plot({ isCorner: true }))).toEqual({ ok: false, reason: "rate_not_positive" });
    expect(priceOf(list, plot({ isCorner: false })).ok).toBe(true);
  });

  it("gives no price above ₹1,000 crore", () => {
    const list = { ...EXAMPLE, baseRatePaisePerSqft: rupees(100_000), premiums: [], charges: [] };
    const atCap = MAX_TOTAL_PAISE / rupees(100_000);

    expect(priceOf(list, plot({ areaCenti: atCap * 100n })).ok).toBe(true);
    expect(priceOf(list, plot({ areaCenti: atCap * 100n + 1n }))).toEqual({ ok: false, reason: "total_too_large" });
  });
});

describe("centiOf", () => {
  it.each([
    [1234.56, "1234.56", 123_456n],
    [0.29, "0.29", 29n],
    [1000.04, "1000.04", 100_004n],
    [4.35, "4.35", 435n],
    [0.07, "0.07", 7n],
    [99_999.99, "99999.99", 9_999_999n],
  ])("reads %d as the server reads %s", (area, text, centi) => {
    expect(centiOf(area)).toBe(centi);
    expect(centiOfText(text)).toBe(centi);
  });

  it("prices the browser's number and the server's text the same", () => {
    const fromNumber = priceOf(EXAMPLE, plot({ areaCenti: centiOf(0.29), isCorner: true }));
    const fromText = priceOf(EXAMPLE, plot({ areaCenti: centiOfText("0.29"), isCorner: true }));

    expect(fromNumber).toEqual(fromText);
  });
});

describe("isPriced", () => {
  it.each([
    ["available", true],
    ["held", true],
    ["reserved", true],
    ["booked", false],
    // Spec 0014, AC-5: buyers may request an Owner share plot, so they see its price.
    ["owner_share", true],
    ["not_for_sale", false],
    ["blocked", false],
  ])("%s → %s", (status, priced) => {
    expect(isPriced(status)).toBe(priced);
  });
});

describe("inForceAt (spec 0010, AC-7)", () => {
  const at = (iso: string) => new Date(iso);
  const lists = [
    { id: "v1", status: "published", effectiveFrom: at("2026-11-01T00:00:00Z") },
    { id: "v2", status: "published", effectiveFrom: at("2026-11-10T00:00:00Z") },
    { id: "v3", status: "withdrawn", effectiveFrom: at("2026-11-05T00:00:00Z") },
    { id: "v4", status: "published", effectiveFrom: at("2026-12-01T00:00:00Z") },
    { id: "v5", status: "draft", effectiveFrom: null },
  ];

  it("picks the published list with the latest start at or before the instant", () => {
    expect(inForceAt(lists, at("2026-11-24T00:00:00Z"))?.id).toBe("v2");
    expect(inForceAt(lists, at("2026-11-10T00:00:00Z"))?.id).toBe("v2");
    expect(inForceAt(lists, at("2026-11-09T23:59:59.999Z"))?.id).toBe("v1");
    expect(inForceAt(lists, at("2026-12-01T00:00:00Z"))?.id).toBe("v4");
  });

  it("finds none before the first start", () => {
    expect(inForceAt(lists, at("2026-10-31T00:00:00Z"))).toBeNull();
  });
});
