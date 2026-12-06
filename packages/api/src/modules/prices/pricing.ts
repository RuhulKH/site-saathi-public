// The price of a plot under a price list (spec 0010, AC-4). Pure, no server imports: the Plots screen,
// the counter, the Prices page's preview, and the booking transaction all price with this one function,
// so the browser and the server always agree, and only the server's result is ever written.

import { MAX_TOTAL_PAISE } from "../bookings/rules";
import type { Facing } from "../maps/doc";
import { PRICED_STATUSES } from "./rules";
import type { Premium, PriceContent, PriceLine } from "./schema";

/** What pricing reads from a plot: its area in hundredths of a sq.ft and the details premiums match. */
export type PriceablePlot = {
  areaCenti: bigint;
  isCorner: boolean;
  gardenFacing: boolean;
  mainRoad: boolean;
  facing: Facing | null;
  tags: readonly string[];
};

export type PriceResult =
  | { ok: true; lines: PriceLine[]; listPricePaise: bigint }
  | { ok: false; reason: "rate_not_positive" | "total_too_large" };

/** An area in hundredths of a sq.ft, from `plots.list`'s two decimal number. */
export function centiOf(areaSqft: number): bigint {
  return BigInt(Math.round(areaSqft * 100));
}

/** The same from a locked row's area as Postgres prints `NUMERIC(…, 2)` (`1234.56`), so the server never goes through a float. */
export function centiOfText(areaSqft: string): bigint {
  return BigInt(areaSqft.replace(".", ""));
}

/**
 * `n / d` rounded to the nearest whole number, halves away from zero. `d` is positive. Spec 0011's plan
 * discount and percent rows round with it too, so every amount the app makes rounds one way.
 */
export function divideRounded(n: bigint, d: bigint): bigint {
  const quotient = n / d;
  const remainder = n % d;
  const twice = (remainder < 0n ? -remainder : remainder) * 2n;
  if (twice < d) return quotient;
  return n < 0n ? quotient - 1n : quotient + 1n;
}

/**
 * A per sq.ft line in paise, rounded on its own to the nearest whole rupee: rate × area is in
 * hundredths of a paisa, and a rupee is 10,000 of those.
 */
export function lineAmount(ratePaisePerSqft: bigint, areaCenti: bigint): bigint {
  return divideRounded(ratePaisePerSqft * areaCenti, 10_000n) * 100n;
}

/** Whether a premium's condition holds for a plot. A plot with no facing never meets a Facing premium. */
export function premiumApplies(premium: Premium, plot: Omit<PriceablePlot, "areaCenti">): boolean {
  switch (premium.when) {
    case "corner":
      return plot.isCorner;
    case "garden_facing":
      return plot.gardenFacing;
    case "main_road":
      return plot.mainRoad;
    case "facing":
      return plot.facing !== null && premium.facings.includes(plot.facing);
    case "tag":
      return plot.tags.includes(premium.tag);
  }
}

/**
 * A plot's breakup and list price under a list: the base line, one line per premium it meets, one per
 * charge, each whole rupees, and the list price their sum. No price when the base rate plus the met
 * premiums is not above zero, or the list price is above MAX_TOTAL_PAISE.
 */
export function priceOf(list: Omit<PriceContent, "note">, plot: PriceablePlot): PriceResult {
  const met = list.premiums.filter((premium) => premiumApplies(premium, plot));
  const rate = met.reduce((sum, premium) => sum + premium.ratePaisePerSqft, list.baseRatePaisePerSqft);
  if (rate <= 0n) return { ok: false, reason: "rate_not_positive" };

  const lines: PriceLine[] = [
    {
      group: "base",
      basis: "per_sqft",
      ratePaisePerSqft: list.baseRatePaisePerSqft,
      amountPaise: lineAmount(list.baseRatePaisePerSqft, plot.areaCenti),
    },
    ...met.map((premium): PriceLine => ({
      group: "premium",
      when: premium.when,
      ...(premium.when === "facing" ? { facings: premium.facings } : {}),
      ...(premium.when === "tag" ? { tag: premium.tag } : {}),
      basis: "per_sqft",
      ratePaisePerSqft: premium.ratePaisePerSqft,
      amountPaise: lineAmount(premium.ratePaisePerSqft, plot.areaCenti),
    })),
    ...list.charges.map((charge): PriceLine => ({
      group: "charge",
      code: charge.code,
      ...(charge.label === undefined ? {} : { label: charge.label }),
      basis: charge.basis,
      ...(charge.basis === "per_sqft"
        ? { ratePaisePerSqft: charge.amountPaise, amountPaise: lineAmount(charge.amountPaise, plot.areaCenti) }
        : { amountPaise: charge.amountPaise }),
    })),
  ];
  const listPricePaise = lines.reduce((sum, line) => sum + line.amountPaise, 0n);
  if (listPricePaise > MAX_TOTAL_PAISE) return { ok: false, reason: "total_too_large" };
  return { ok: true, lines, listPricePaise };
}

export type PricedStatus = (typeof PRICED_STATUSES)[number];

/** Whether a plot in this status shows a price under the list in force (AC-9). */
export function isPriced(status: string): status is PricedStatus {
  return (PRICED_STATUSES as readonly string[]).includes(status);
}

/** The list in force at an instant: the published one with the latest `effectiveFrom` at or before it (AC-7). */
export function inForceAt<L extends { status: string; effectiveFrom: Date | null }>(
  lists: readonly L[],
  at: Date,
): L | null {
  let found: { list: L; from: Date } | null = null;
  for (const list of lists) {
    const from = list.effectiveFrom;
    if (list.status !== "published" || from === null || from > at) continue;
    if (found === null || from > found.from) found = { list, from };
  }
  return found?.list ?? null;
}
