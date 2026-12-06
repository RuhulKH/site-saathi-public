import type { Facing } from "@site-saathi/api/modules/maps/doc";
import type { BoardPlot } from "@site-saathi/api/modules/plots/service";
import { centiOf, isPriced, priceOf, type PriceResult } from "@site-saathi/api/modules/prices/pricing";
import type { PriceContent } from "@site-saathi/api/modules/prices/schema";
import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";

import type { StatusSnapshot } from "@/lib/live-plots";

/** The board's status filter chips (spec 0005): the three loop statuses, and the rest as Other. */
export const STATUS_FILTERS = ["available", "held", "booked", "other"] as const;

export type StatusFilter = (typeof STATUS_FILTERS)[number];

export function filterGroupOf(status: PlotStatus): StatusFilter {
  return status === "available" || status === "held" || status === "booked" ? status : "other";
}

/** A plot on the board: its details from `plots.list` and its live status from the snapshot. */
export type BoardTile = BoardPlot & { status: PlotStatus; statusVersion: number };

/**
 * The plots in `sort_order` with their live status. A plot the snapshot does not know yet (added a
 * moment ago) waits for the next snapshot rather than showing a guessed status.
 */
export function joinStatuses(plots: readonly BoardPlot[], snapshot: StatusSnapshot | undefined): BoardTile[] {
  const live = new Map((snapshot?.plots ?? []).map((plot) => [plot.id, plot]));
  return plots.flatMap((plot) => {
    const state = live.get(plot.id);
    return state ? [{ ...plot, status: state.status, statusVersion: state.statusVersion }] : [];
  });
}

export type SizeOption = { key: string; widthFt: number; depthFt: number };

/** `12x40`, or null for a plot with no width or depth. */
export function sizeKeyOf(plot: Pick<BoardPlot, "widthFt" | "depthFt">): string | null {
  return plot.widthFt === null || plot.depthFt === null ? null : `${plot.widthFt}x${plot.depthFt}`;
}

/** The size filter's choices: each distinct width × depth pair, smallest area first. */
export function sizeOptionsOf(plots: readonly BoardPlot[]): SizeOption[] {
  const options = new Map<string, SizeOption>();
  for (const plot of plots) {
    const key = sizeKeyOf(plot);
    if (key && plot.widthFt !== null && plot.depthFt !== null && !options.has(key)) {
      options.set(key, { key, widthFt: plot.widthFt, depthFt: plot.depthFt });
    }
  }
  return [...options.values()].toSorted(
    (a, b) => a.widthFt * a.depthFt - b.widthFt * b.depthFt || a.widthFt - b.widthFt,
  );
}

export type BoardFilters = {
  /** A plot number, matched exactly or as a prefix, any case. */
  query: string;
  /** No chip pressed shows every status. */
  statuses: ReadonlySet<StatusFilter>;
  /** A size key, or null for every size. */
  size: string | null;
  /** One facing, or null for any; a plot with no facing never matches one (spec 0009, AC-7). */
  facing: Facing | null;
  /** On: only corner plots. Off means any. */
  corner: boolean;
  /** On: only plots on the main road. */
  mainRoad: boolean;
  /** On: only plots facing a garden. */
  gardenFacing: boolean;
  /** On: only plots with no shape on the published map (AC-18). */
  notOnMap: boolean;
  /** The lowest price shown, in ₹ lakh (up to two decimals), included; null for no lower limit (spec 0010, AC-10). */
  priceMinLakh: number | null;
  /** The highest price shown, in ₹ lakh, included; null for no upper limit. */
  priceMaxLakh: number | null;
  /** Spec 0015, AC-13: one broker's live plots, `NO_BROKER` for plots no broker has, or null for every plot. */
  broker: string | null;
  /** Spec 0015, AC-7: on, only the broker viewer's own live plots. */
  mine: boolean;
  /** Spec 0015, AC-8: on, only the plots the broker viewer holds for buyers. */
  heldByMe: boolean;
};

/** The Broker filter's choice for plots no broker has (spec 0015, AC-13). */
export const NO_BROKER = "none";

/** Which brokers have each plot, and the broker viewer's own and held plots (spec 0015), for those filters. */
export type AllocationSets = {
  brokersOf: ReadonlyMap<string, ReadonlySet<string>>;
  mine: ReadonlySet<string>;
  heldByMe: ReadonlySet<string>;
};

export const NO_ALLOCATIONS: AllocationSets = { brokersOf: new Map(), mine: new Set(), heldByMe: new Set() };

export const NO_FILTERS: BoardFilters = {
  query: "",
  statuses: new Set(),
  size: null,
  facing: null,
  corner: false,
  mainRoad: false,
  gardenFacing: false,
  notOnMap: false,
  priceMinLakh: null,
  priceMaxLakh: null,
  broker: null,
  mine: false,
  heldByMe: false,
};

/** 1 lakh is ₹1,00,000, which is 1,00,00,000 paise. */
const PAISE_PER_HUNDREDTH_LAKH = 1_00_000n;

/** A price limit in ₹ lakh, up to two decimals, as whole paise (12.5 lakh is ₹12,50,000). */
export function lakhToPaise(lakh: number): bigint {
  return BigInt(Math.round(lakh * 100)) * PAISE_PER_HUNDREDTH_LAKH;
}

/** True when both price limits are set and the lowest is above the highest (AC-10): an inline error. */
export function priceLimitsCrossed(filters: Pick<BoardFilters, "priceMinLakh" | "priceMaxLakh">): boolean {
  const { priceMinLakh: min, priceMaxLakh: max } = filters;
  return min !== null && max !== null && lakhToPaise(min) > lakhToPaise(max);
}

/**
 * The price limits in paise, each included, or null when the price filter does not apply: no limit
 * set, or the lowest above the highest, which applies nothing until it is fixed (AC-10).
 */
export function priceLimitsOf(
  filters: Pick<BoardFilters, "priceMinLakh" | "priceMaxLakh">,
): { min: bigint | null; max: bigint | null } | null {
  if ((filters.priceMinLakh === null && filters.priceMaxLakh === null) || priceLimitsCrossed(filters)) return null;
  return {
    min: filters.priceMinLakh === null ? null : lakhToPaise(filters.priceMinLakh),
    max: filters.priceMaxLakh === null ? null : lakhToPaise(filters.priceMaxLakh),
  };
}

/**
 * How many filters narrow the plots, for the phone's Filters button (AC-7); the search shows on
 * its own, so it does not count. The price limits count as one filter, while they apply.
 */
export function activeFilterCount(filters: BoardFilters): number {
  return (
    filters.statuses.size +
    [
      filters.size !== null,
      filters.facing !== null,
      filters.corner,
      filters.mainRoad,
      filters.gardenFacing,
      filters.notOnMap,
      priceLimitsOf(filters) !== null,
      filters.broker !== null,
      filters.mine,
      filters.heldByMe,
    ].filter(Boolean).length
  );
}

/** Whether the search or any filter narrows the plots; the map dims the rest only then (spec 0009). */
export function hasActiveFilters(filters: BoardFilters): boolean {
  return filters.query.trim() !== "" || activeFilterCount(filters) > 0;
}

/**
 * The plots the search and every filter match, together (AND), in the order given. `onMap` holds the
 * plots with a shape on the published map, for the Not on map filter; `prices` each plot's shown
 * price (`shownPricesOf`), for the price filter, which a plot with no price never matches; `allocations` the
 * brokers of each plot and the broker viewer's own and held plots, for the allocation filters (spec 0015).
 */
export function filterTiles(
  tiles: readonly BoardTile[],
  filters: BoardFilters,
  onMap: ReadonlySet<string> | null = null,
  prices: ReadonlyMap<string, bigint> = new Map(),
  allocations: AllocationSets = NO_ALLOCATIONS,
): BoardTile[] {
  const query = filters.query.trim().toLowerCase();
  const limits = priceLimitsOf(filters);
  const inPriceRange = (plotId: string) => {
    if (limits === null) return true;
    const price = prices.get(plotId);
    return (
      price !== undefined &&
      (limits.min === null || price >= limits.min) &&
      (limits.max === null || price <= limits.max)
    );
  };
  const hasBroker = (plotId: string) => {
    if (filters.broker === null) return true;
    const brokers = allocations.brokersOf.get(plotId);
    return filters.broker === NO_BROKER ? (brokers?.size ?? 0) === 0 : (brokers?.has(filters.broker) ?? false);
  };
  return tiles.filter(
    (tile) =>
      (query === "" || tile.number.toLowerCase().startsWith(query)) &&
      (filters.statuses.size === 0 || filters.statuses.has(filterGroupOf(tile.status))) &&
      (filters.size === null || sizeKeyOf(tile) === filters.size) &&
      (filters.facing === null || tile.facing === filters.facing) &&
      (!filters.corner || tile.isCorner) &&
      (!filters.mainRoad || tile.mainRoad) &&
      (!filters.gardenFacing || tile.gardenFacing) &&
      (!filters.notOnMap || onMap === null || !onMap.has(tile.id)) &&
      inPriceRange(tile.id) &&
      hasBroker(tile.id) &&
      (!filters.mine || allocations.mine.has(tile.id)) &&
      (!filters.heldByMe || allocations.heldByMe.has(tile.id)),
  );
}

/** The list in force, as `prices.current` sends it. */
export type ListInForce = Omit<PriceContent, "note">;

/**
 * Each plot's price under the list in force (spec 0010, "Screens"), whatever its status: one
 * `priceOf` per plot, recomputed only when the plots or the list change, never on a status event.
 */
export function priceResultsOf(plots: readonly BoardPlot[], list: ListInForce | null | undefined) {
  const results = new Map<string, PriceResult>();
  if (!list) return results;
  for (const plot of plots) results.set(plot.id, priceOf(list, { ...plot, areaCenti: centiOf(plot.areaSqft) }));
  return results;
}

/**
 * The price each plot shows on Plots (AC-9): its list price when it is Available, Held, or Reserved
 * and priced under the list in force. Every other plot is left out, so it shows no price and never
 * matches a price filter.
 */
export function shownPricesOf(
  tiles: readonly Pick<BoardTile, "id" | "status">[],
  results: ReadonlyMap<string, PriceResult>,
): Map<string, bigint> {
  const shown = new Map<string, bigint>();
  for (const tile of tiles) {
    const result = results.get(tile.id);
    if (result?.ok && isPriced(tile.status)) shown.set(tile.id, result.listPricePaise);
  }
  return shown;
}

/** The List's order (AC-10). */
export const LIST_SORTS = ["plot_order", "price_low_high", "price_high_low"] as const;

export type ListSort = (typeof LIST_SORTS)[number];

export function isListSort(value: unknown): value is ListSort {
  return LIST_SORTS.some((sort) => sort === value);
}

/**
 * The List's plots in the chosen order (AC-10): plot order as given, or by shown price, low or high
 * first, with plots that show no price last and ties kept in plot order.
 */
export function sortTiles<T extends { id: string }>(
  tiles: readonly T[],
  sort: ListSort,
  prices: ReadonlyMap<string, bigint>,
): readonly T[] {
  if (sort === "plot_order") return tiles;
  const direction = sort === "price_low_high" ? 1 : -1;
  // `toSorted` is stable, so equal prices and unpriced plots keep their plot order.
  return tiles.toSorted((a, b) => {
    const priceA = prices.get(a.id);
    const priceB = prices.get(b.id);
    if (priceA === undefined || priceB === undefined) {
      return priceA === undefined ? (priceB === undefined ? 0 : 1) : -1;
    }
    return priceA === priceB ? 0 : (priceA < priceB ? -1 : 1) * direction;
  });
}

/**
 * The one plot whose number the search names exactly, any case and spaces trimmed (AC-6), or null.
 * The map flies there once typing has stopped.
 */
export function exactPlotOf<T extends { number: string }>(tiles: readonly T[], query: string): T | null {
  const wanted = query.trim().toLowerCase();
  if (wanted === "") return null;
  const found = tiles.filter((tile) => tile.number.toLowerCase() === wanted);
  return found.length === 1 ? found[0]! : null;
}

/** Plots per status, for the legend; the same numbers the dashboard tiles show (AC-12). */
export function countByStatus(tiles: readonly { status: PlotStatus }[]): Record<PlotStatus, number> {
  const counts: Record<PlotStatus, number> = {
    available: 0,
    held: 0,
    booked: 0,
    reserved: 0,
    owner_share: 0,
    not_for_sale: 0,
    blocked: 0,
  };
  for (const tile of tiles) counts[tile.status] += 1;
  return counts;
}
