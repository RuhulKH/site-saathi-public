import { describe, expect, it } from "vitest";

import { salePriceOf } from "./sale-price";

const LIST_ID = "01a17293-46c8-7292-99f1-495712c09801";

/** A ₹18,00,000 sale with a ₹50,000 discount, as the booking transaction stores it (JSON numbers). */
const DISCOUNTED = {
  listPricePaise: 1_800_000_00n,
  discountPaise: 50_000_00n,
  totalPaise: 1_750_000_00n,
  discountReason: "Paid in full on the day",
  priceSnapshot: {
    v: 1,
    priceListId: LIST_ID,
    version: 2,
    pricedAt: "2026-11-24T05:30:00.000Z",
    areaSqft: "480.00",
    lines: [
      { group: "base", basis: "per_sqft", ratePaisePerSqft: 350_000, amountPaise: 1_680_000_00 },
      { group: "premium", when: "corner", basis: "per_sqft", ratePaisePerSqft: 25_000, amountPaise: 120_000_00 },
    ],
    listPricePaise: 1_800_000_00,
    discountPaise: 50_000_00,
    totalPaise: 1_750_000_00,
  },
};

describe("salePriceOf (spec 0010, AC-11)", () => {
  it("reads the frozen lines from the snapshot as bigints, with the booking's own totals", () => {
    expect(salePriceOf(DISCOUNTED, { showReason: true })).toEqual({
      listPricePaise: 1_800_000_00n,
      discountPaise: 50_000_00n,
      totalPaise: 1_750_000_00n,
      lines: [
        { group: "base", basis: "per_sqft", ratePaisePerSqft: 350_000n, amountPaise: 1_680_000_00n },
        { group: "premium", when: "corner", basis: "per_sqft", ratePaisePerSqft: 25_000n, amountPaise: 120_000_00n },
      ],
      discountReason: "Paid in full on the day",
    });
  });

  it("leaves the discount reason out for a caller who sees only their own bookings", () => {
    expect(salePriceOf(DISCOUNTED, { showReason: false })).toMatchObject({
      discountPaise: 50_000_00n,
      discountReason: null,
    });
  });

  it("gives a booking from before #11 its total only: no list price and no lines", () => {
    const older = {
      listPricePaise: null,
      discountPaise: 0n,
      totalPaise: 1_300_000_00n,
      priceSnapshot: null,
      discountReason: null,
    };

    expect(salePriceOf(older, { showReason: true })).toEqual({
      listPricePaise: null,
      discountPaise: 0n,
      totalPaise: 1_300_000_00n,
      lines: [],
      discountReason: null,
    });
  });

  it("fails loudly on a snapshot that is not the stored shape, rather than showing a wrong price", () => {
    expect(() => salePriceOf({ ...DISCOUNTED, priceSnapshot: { v: 2 } }, { showReason: true })).toThrow();
  });
});
