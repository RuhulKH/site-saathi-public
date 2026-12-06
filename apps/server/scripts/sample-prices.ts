// The sample site's price list, version 1 (spec 0010, AC-18), made through the real start draft, save,
// and publish now procedures as the seed admin, so the triggers and audit rows run as they do in use.
import { randomUUID } from "node:crypto";

import type { AppRouter } from "@site-saathi/api/routers/index";
import type { inferRouterInputs } from "@trpc/server";

type SaveDraft = inferRouterInputs<AppRouter>["prices"]["saveDraft"];

/** A caller signed in as the seed admin. */
type Caller = ReturnType<AppRouter["createCaller"]>;

const rupees = (value: number) => BigInt(value * 100);

/**
 * ₹1,200 per sq.ft; every premium adds, so no plot is left with no price; the four standard charges.
 * Plots on the sample site meet the premiums once a published map gives them corners, roads, and facings.
 */
export function samplePriceContent(): Omit<SaveDraft, "siteId" | "priceListId" | "updatedAt"> {
  return {
    note: "Launch prices",
    baseRatePaisePerSqft: rupees(1_200),
    premiums: [
      { id: randomUUID(), when: "corner", ratePaisePerSqft: rupees(100) },
      { id: randomUUID(), when: "garden_facing", ratePaisePerSqft: rupees(75) },
      { id: randomUUID(), when: "main_road", ratePaisePerSqft: rupees(60) },
      { id: randomUUID(), when: "facing", facings: ["e", "ne"], ratePaisePerSqft: rupees(50) },
    ],
    charges: [
      { id: randomUUID(), code: "development", basis: "per_sqft", amountPaise: rupees(150) },
      { id: randomUUID(), code: "legal", basis: "flat", amountPaise: rupees(15_000) },
      { id: randomUUID(), code: "registration", basis: "flat", amountPaise: rupees(10_000) },
      { id: randomUUID(), code: "maintenance_deposit", basis: "flat", amountPaise: rupees(25_000) },
    ],
  };
}

/**
 * Starts a draft, saves the sample rates into it, and publishes it now. Run only on a site with no
 * price list yet; throws if any step answers anything else, so the seed stops loudly.
 */
export async function seedSamplePrices(caller: Caller, siteId: string): Promise<void> {
  const started = await caller.prices.startDraft({ siteId });
  if (started.outcome !== "started") throw new Error(`seed prices: start draft answered ${started.outcome}`);
  const saved = await caller.prices.saveDraft({
    siteId,
    priceListId: started.priceListId,
    updatedAt: started.updatedAt,
    ...samplePriceContent(),
  });
  if (saved.outcome !== "saved") throw new Error(`seed prices: save answered ${saved.outcome}`);
  const published = await caller.prices.publish({
    siteId,
    priceListId: started.priceListId,
    updatedAt: saved.updatedAt,
    when: { kind: "now" },
  });
  if (published.outcome !== "published") throw new Error(`seed prices: publish answered ${published.outcome}`);
}
