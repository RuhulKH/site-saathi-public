import { jobId } from "../../lib/jobs";

/**
 * The `maintenance` job that tells open screens a scheduled version took effect (spec 0010, AC-7). Only a
 * refresh hint: every booking prices on the server, so a lost job never charges a wrong price.
 */
export const PRICE_TAKE_EFFECT_JOB = "prices.take_effect";

export type PriceTakeEffectData = { siteId: string; priceListId: string };

/** Its id, `price-list-effective-<id>`: publish adds it, withdraw removes it. */
export const takeEffectJobId = (priceListId: string) => jobId("price-list-effective", priceListId);
