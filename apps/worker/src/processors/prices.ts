import { publishSiteEvent } from "@site-saathi/api/lib/events";
import type { PriceTakeEffectData } from "@site-saathi/api/modules/prices/jobs";
import { DelayedError, type Job } from "bullmq";

import { db, publisher } from "../services";
import type { JobLogger } from "./run";

type Row = { status: string; effectiveFrom: Date | null; now: Date };

/**
 * `prices.take_effect` (spec 0010, AC-7): when a scheduled version's time comes, tell every open Plots
 * screen, counter, and Prices page to refetch. Postgres's clock decides, as it does for the list in force:
 * still published and started publishes `prices.changed` (`in_force`); withdrawn does nothing; woken early
 * (clocks differ) moves itself back to delayed until then. Only a refresh hint: a lost run never charges
 * a wrong price, because every booking prices on the server.
 */
export async function processPriceTakeEffect(job: Job, log: JobLogger, token: string | undefined) {
  const { siteId, priceListId } = job.data as PriceTakeEffectData;
  const [row] = await db.$queryRaw<Row[]>`
    SELECT status::text AS status, effective_from AS "effectiveFrom",
      date_trunc('milliseconds', clock_timestamp()) AS now
    FROM price_list WHERE id = ${priceListId}::uuid AND site_id = ${siteId}::uuid`;

  if (!row || row.status !== "published" || !row.effectiveFrom) {
    log.set({ prices: { priceListId, result: "withdrawn" } });
    return { result: "withdrawn" };
  }
  if (row.effectiveFrom > row.now) {
    if (!token) throw new Error("prices.take_effect: woke early with no job token to delay with");
    log.set({
      prices: { priceListId, result: "rescheduled", earlyMs: row.effectiveFrom.getTime() - row.now.getTime() },
    });
    await job.moveToDelayed(row.effectiveFrom.getTime(), token);
    throw new DelayedError();
  }

  await publishSiteEvent(publisher, {
    type: "prices.changed",
    siteId,
    priceListId,
    scope: "in_force",
    at: row.now.toISOString(),
  });
  const lateMs = row.now.getTime() - row.effectiveFrom.getTime();
  log.set({ prices: { priceListId, result: "emitted", lateMs } });
  return { result: "emitted", lateMs };
}
