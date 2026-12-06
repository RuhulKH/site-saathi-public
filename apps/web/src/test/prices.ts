import type { AppRouter } from "@site-saathi/api/routers/index";
import type { inferRouterOutputs } from "@trpc/server";

/** A price list version as `prices.version`, `prices.overview`, and `prices.history` answer it. */
export type PriceVersion = inferRouterOutputs<AppRouter>["prices"]["version"];

/** A version's id from its number, so ids stay distinct and readable (uuid v7, as the database makes them). */
export const priceListId = (version: number) => `01a17293-46c8-7292-99f1-4957000000${String(version).padStart(2, "0")}`;

/**
 * Aladdin Park's version 7 as published (spec 0010, verify.md): ₹1,400 per sq.ft, Corner adds ₹100,
 * Facing E and NE adds ₹50, then Development per sq.ft and Legal per plot. `overrides` changes any field.
 */
export function priceVersion(overrides: Partial<PriceVersion> = {}): PriceVersion {
  const version = overrides.version ?? 7;
  return {
    id: priceListId(version),
    version,
    status: "published",
    basedOnId: null,
    basedOnVersion: null,
    note: null,
    baseRatePaisePerSqft: 1_400_00n,
    premiums: [
      { id: "01a17293-46c8-7292-99f1-495712c09901", when: "corner", ratePaisePerSqft: 100_00n },
      { id: "01a17293-46c8-7292-99f1-495712c09902", when: "facing", facings: ["e", "ne"], ratePaisePerSqft: 50_00n },
    ],
    charges: [
      { id: "01a17293-46c8-7292-99f1-495712c09a01", code: "development", basis: "per_sqft", amountPaise: 150_00n },
      { id: "01a17293-46c8-7292-99f1-495712c09a02", code: "legal", basis: "flat", amountPaise: 15_000_00n },
    ],
    effectiveFrom: new Date("2026-11-20T04:30:00Z"),
    publishedAt: new Date("2026-11-20T04:30:00Z"),
    publishedBy: "admin-user",
    publishedByName: "Asha Admin",
    withdrawnAt: null,
    withdrawnBy: null,
    withdrawnByName: null,
    discardedAt: null,
    updatedAt: new Date("2026-11-20T04:30:00Z"),
    ...overrides,
  };
}
