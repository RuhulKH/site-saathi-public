import type { PriceList, PriceListStatus, Transaction } from "@site-saathi/db";
import { z } from "zod";

import type { SiteAccess } from "../../access/resolver";
import type { Facing } from "../maps/doc";
import { centiOfText, priceOf } from "./pricing";
import {
  chargeSchema,
  draftChargeSchema,
  premiumSchema,
  type Charge,
  type DraftCharge,
  type Premium,
  type PriceLine,
} from "./schema";

// The price list reads every procedure shares (spec 0010, Transactions). Reads that compare with the
// clock run inside a transaction, the only place raw SQL runs (spec 0006), and read Postgres's clock in
// the one instant form: date_trunc('milliseconds', clock_timestamp()).

type Scope = Pick<SiteAccess, "tenantId" | "siteId">;

/** A version as the Prices page shows it: a draft's base rate and charge amounts may still be missing. */
export type PriceListVersion = {
  id: string;
  version: number;
  status: PriceListStatus;
  basedOnId: string | null;
  note: string | null;
  baseRatePaisePerSqft: bigint | null;
  premiums: Premium[];
  charges: DraftCharge[];
  effectiveFrom: Date | null;
  publishedAt: Date | null;
  publishedBy: string | null;
  withdrawnAt: Date | null;
  withdrawnBy: string | null;
  discardedAt: Date | null;
  /** A draft's save token (AC-3). */
  updatedAt: Date;
};

/** A published version, complete by construction: what prices plots. */
export type PublishedList = {
  id: string;
  version: number;
  effectiveFrom: Date;
  baseRatePaisePerSqft: bigint;
  premiums: Premium[];
  charges: Charge[];
};

/** A row read back: the JSONB columns through their schemas, which also turn numbers back into bigints. */
export function versionOf(row: PriceList): PriceListVersion {
  return {
    id: row.id,
    version: row.version,
    status: row.status,
    basedOnId: row.basedOnId,
    note: row.note,
    baseRatePaisePerSqft: row.baseRatePaisePerSqft,
    premiums: z.array(premiumSchema).parse(row.premiums),
    charges: z.array(draftChargeSchema).parse(row.charges),
    effectiveFrom: row.effectiveFrom,
    publishedAt: row.publishedAt,
    publishedBy: row.publishedBy,
    withdrawnAt: row.withdrawnAt,
    withdrawnBy: row.withdrawnBy,
    discardedAt: row.discardedAt,
    updatedAt: row.updatedAt,
  };
}

/** A published row as a list that prices; `price_list_published_complete` guarantees the fields. */
export function publishedListOf(row: PriceList): PublishedList {
  if (
    row.status === "draft" ||
    row.status === "discarded" ||
    row.baseRatePaisePerSqft === null ||
    row.effectiveFrom === null
  ) {
    throw new Error(`price list ${row.id} is not a published version`);
  }
  return {
    id: row.id,
    version: row.version,
    effectiveFrom: row.effectiveFrom,
    baseRatePaisePerSqft: row.baseRatePaisePerSqft,
    premiums: z.array(premiumSchema).parse(row.premiums),
    charges: z.array(chargeSchema).parse(row.charges),
  };
}

/** One reading of the Postgres clock, to the millisecond (spec 0010, one instant rule). */
export async function instantOf(tx: Transaction): Promise<Date> {
  const [clock] = await tx.$queryRaw<{ at: Date }[]>`SELECT date_trunc('milliseconds', clock_timestamp()) AS at`;
  if (!clock) throw new Error("prices: clock_timestamp() returned no row");
  return clock.at;
}

/** The list in force on the site at an instant: the published one with the latest start at or before it (AC-7). */
export async function listInForceAt(tx: Transaction, at: Date): Promise<PriceList | null> {
  return tx.priceList.findFirst({
    where: { status: "published", effectiveFrom: { lte: at } },
    orderBy: { effectiveFrom: "desc" },
  });
}

/** What pricing reads from a plot row, read inside the caller's transaction (the booking's under its plot lock). */
export type PricingPlot = {
  status: string;
  /** Postgres's own text of `area_sqft`, two decimals, so the server never goes through a float. */
  areaSqft: string;
  isCorner: boolean;
  gardenFacing: boolean;
  mainRoad: boolean;
  facing: Facing | null;
  tags: string[];
};

export async function pricingPlotOf(tx: Transaction, scope: Scope, plotId: string): Promise<PricingPlot | null> {
  const [plot] = await tx.$queryRaw<PricingPlot[]>`
    SELECT status::text AS status, area_sqft::text AS "areaSqft", is_corner AS "isCorner",
      garden_facing AS "gardenFacing", main_road AS "mainRoad", facing::text AS facing, tags
    FROM plot
    WHERE id = ${plotId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid
      AND deleted_at IS NULL`;
  return plot ?? null;
}

/** A plot's price under a list, ready for the counter or a booking's snapshot. */
export type Quote = { priceListId: string; version: number; lines: PriceLine[]; listPricePaise: bigint };

export type Pricing =
  | {
      outcome: "priced";
      quote: Quote;
      /** The pricing instant: the one clock reading this price was chosen at. */
      pricedAt: Date;
      /** Whose list priced it: the hold's, or the one in force (spec 0010, Observability). */
      source: "hold" | "in_force";
    }
  | { outcome: "no_price_list" }
  | { outcome: "not_priced"; reason: "rate_not_positive" | "total_too_large" };

/**
 * The price a booking would charge now (AC-12, AC-14): one clock reading, then the hold's list when it
 * has one, else the list in force at that instant, priced with `priceOf` over the plot row as read.
 * The counter's quote and the booking transaction both run this, so they always agree.
 */
export async function priceForBooking(
  tx: Transaction,
  plot: PricingPlot,
  holdPriceListId: string | null,
): Promise<Pricing> {
  const pricedAt = await instantOf(tx);
  const row = holdPriceListId
    ? await tx.priceList.findUnique({ where: { id: holdPriceListId } })
    : await listInForceAt(tx, pricedAt);
  if (!row) return { outcome: "no_price_list" };
  const list = publishedListOf(row);
  const price = priceOf(list, { ...plot, areaCenti: centiOfText(plot.areaSqft) });
  if (!price.ok) return { outcome: "not_priced", reason: price.reason };
  return {
    outcome: "priced",
    quote: { priceListId: list.id, version: list.version, lines: price.lines, listPricePaise: price.listPricePaise },
    pricedAt,
    source: holdPriceListId ? "hold" : "in_force",
  };
}
