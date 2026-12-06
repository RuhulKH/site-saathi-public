import type { BoardPlot } from "@site-saathi/api/modules/plots/service";
import { describe, expect, it } from "vitest";

import {
  activeFilterCount,
  countByStatus,
  exactPlotOf,
  filterTiles,
  hasActiveFilters,
  isListSort,
  joinStatuses,
  lakhToPaise,
  NO_BROKER,
  NO_FILTERS,
  priceLimitsCrossed,
  priceLimitsOf,
  priceResultsOf,
  shownPricesOf,
  sizeOptionsOf,
  sortTiles,
  type BoardTile,
  type ListSort,
} from "./board-filters";

const plot = (id: string, number: string, widthFt: number | null, depthFt: number | null): BoardPlot => ({
  id,
  number,
  sortOrder: Number.parseInt(number, 10) || 0,
  widthFt,
  depthFt,
  areaSqft: (widthFt ?? 10) * (depthFt ?? 10),
  facing: null,
  isCorner: false,
  roadWidthM: null,
  gardenFacing: false,
  mainRoad: false,
  tags: [],
});

const PLOTS = [plot("a", "1", 12, 40), plot("b", "10", 12, 40), plot("c", "45", 20, 48), plot("d", "A-12", null, null)];

const TILES: BoardTile[] = joinStatuses(PLOTS, {
  plots: [
    { id: "a", status: "available", statusVersion: 0 },
    { id: "b", status: "held", statusVersion: 1 },
    { id: "c", status: "booked", statusVersion: 2 },
    { id: "d", status: "reserved", statusVersion: 0 },
  ],
  at: new Date(),
});

// Spec 0005, AC-17: search by plot number, a status filter, and a size filter.
describe("the status board filters", () => {
  it("joins each plot with its live status, and waits on a plot the snapshot does not know", () => {
    const joined = joinStatuses(PLOTS, { plots: [{ id: "a", status: "held", statusVersion: 1 }], at: new Date() });
    expect(joined.map((tile) => [tile.number, tile.status])).toEqual([["1", "held"]]);
  });

  it("finds a plot number exactly or by prefix, any case", () => {
    expect(filterTiles(TILES, { ...NO_FILTERS, query: "1" }).map((tile) => tile.number)).toEqual(["1", "10"]);
    expect(filterTiles(TILES, { ...NO_FILTERS, query: " a-1 " }).map((tile) => tile.number)).toEqual(["A-12"]);
    expect(filterTiles(TILES, { ...NO_FILTERS, query: "0" })).toEqual([]);
  });

  it("filters by status, with every status beyond the loop's three as Other", () => {
    const shown = (statuses: ("available" | "held" | "booked" | "other")[]) =>
      filterTiles(TILES, { ...NO_FILTERS, statuses: new Set(statuses) }).map((tile) => tile.number);
    expect(shown(["held", "booked"])).toEqual(["10", "45"]);
    expect(shown(["other"])).toEqual(["A-12"]);
    expect(shown([])).toEqual(["1", "10", "45", "A-12"]);
  });

  it("offers each distinct size, smallest first, and filters by it", () => {
    expect(sizeOptionsOf(PLOTS)).toEqual([
      { key: "12x40", widthFt: 12, depthFt: 40 },
      { key: "20x48", widthFt: 20, depthFt: 48 },
    ]);
    expect(filterTiles(TILES, { ...NO_FILTERS, size: "20x48" }).map((tile) => tile.number)).toEqual(["45"]);
  });

  it("counts plots per status", () => {
    expect(countByStatus(TILES)).toMatchObject({ available: 1, held: 1, booked: 1, reserved: 1, blocked: 0 });
  });

  // covers: spec 0009, AC-6 and AC-7 (the map dims the rest only while something narrows them)
  it("knows when the search or a filter narrows the plots", () => {
    expect(hasActiveFilters(NO_FILTERS)).toBe(false);
    expect(hasActiveFilters({ ...NO_FILTERS, query: "  " })).toBe(false);
    expect(hasActiveFilters({ ...NO_FILTERS, query: "4" })).toBe(true);
    expect(hasActiveFilters({ ...NO_FILTERS, statuses: new Set(["held"]) })).toBe(true);
    expect(hasActiveFilters({ ...NO_FILTERS, size: "12x40" })).toBe(true);
  });
});

// Spec 0009, AC-7: facing and the feature toggles join status and size, in both views.
describe("the Plots filters", () => {
  const detailed = joinStatuses(
    [
      { ...plot("e", "5", 30, 40), facing: "e", isCorner: true },
      { ...plot("f", "6", 30, 40), facing: "e", mainRoad: true },
      { ...plot("g", "7", 30, 40), facing: "n", gardenFacing: true, isCorner: true },
      plot("h", "8", 30, 40),
    ],
    {
      plots: ["e", "f", "g", "h"].map((id) => ({ id, status: "available" as const, statusVersion: 0 })),
      at: new Date(),
    },
  );
  const numbers = (filters: Partial<typeof NO_FILTERS>, onMap: ReadonlySet<string> | null = null) =>
    filterTiles(detailed, { ...NO_FILTERS, ...filters }, onMap).map((tile) => tile.number);

  it("matches one facing, and never a plot with no facing", () => {
    expect(numbers({ facing: "e" })).toEqual(["5", "6"]);
    expect(numbers({ facing: "s" })).toEqual([]);
  });

  it("treats a toggle that is off as any, and combines everything that is on", () => {
    expect(numbers({ corner: true })).toEqual(["5", "7"]);
    expect(numbers({ corner: true, facing: "e" })).toEqual(["5"]);
    expect(numbers({ mainRoad: true })).toEqual(["6"]);
    expect(numbers({ gardenFacing: true, corner: true })).toEqual(["7"]);
  });

  // covers: AC-18
  it("shows only the plots with no shape on the map under Not on map", () => {
    expect(numbers({ notOnMap: true }, new Set(["e", "f"]))).toEqual(["7", "8"]);
  });

  it("counts the filters that are on, leaving the search out", () => {
    expect(activeFilterCount(NO_FILTERS)).toBe(0);
    expect(
      activeFilterCount({
        ...NO_FILTERS,
        query: "4",
        statuses: new Set(["held", "booked"]),
        facing: "e",
        corner: true,
        notOnMap: true,
      }),
    ).toBe(5);
  });

  // covers: AC-6
  it("names one plot only when the search equals its number, any case", () => {
    expect(exactPlotOf(TILES, " a-12 ")?.id).toBe("d");
    expect(exactPlotOf(TILES, "1")?.id).toBe("a");
    expect(exactPlotOf(TILES, "A-1")).toBeNull();
    expect(exactPlotOf(TILES, "")).toBeNull();
  });
});

// Spec 0010, AC-9 and AC-10: each plot's price under the list in force, the price filter, and the List sort.
describe("prices on Plots", () => {
  /** ₹1,000 per sq.ft, Corner adds ₹100, Legal ₹10,000 per plot. */
  const LIST = {
    baseRatePaisePerSqft: 100_000n,
    premiums: [{ id: "01a17293-46c8-7292-99f1-495712c09901", when: "corner" as const, ratePaisePerSqft: 10_000n }],
    charges: [
      {
        id: "01a17293-46c8-7292-99f1-495712c09a01",
        code: "legal" as const,
        basis: "flat" as const,
        amountPaise: 10_000_00n,
      },
    ],
  };
  const priced = (id: string, number: string, areaSqft: number, status: BoardTile["status"], isCorner = false) => ({
    plot: { ...plot(id, number, null, null), areaSqft, isCorner },
    state: { id, status, statusVersion: 0 },
  });
  const ROWS = [
    priced("p1", "1", 1000, "available"), // ₹10,10,000
    priced("p2", "2", 1500, "held"), // ₹15,10,000
    priced("p3", "3", 1000, "reserved", true), // ₹11,10,000
    priced("p4", "4", 2000, "booked"), // sold: no price shown
    priced("p5", "5", 1000, "not_for_sale"), // never priced
    priced("p6", "6", 1000, "available"), // ₹10,10,000, a tie with plot 1
  ];
  const plots = ROWS.map((row) => row.plot);
  const tiles = joinStatuses(plots, { plots: ROWS.map((row) => row.state), at: new Date() });
  const shown = shownPricesOf(tiles, priceResultsOf(plots, LIST));
  const numbers = (filters: Partial<typeof NO_FILTERS>) =>
    filterTiles(tiles, { ...NO_FILTERS, ...filters }, null, shown).map((tile) => tile.number);

  it("prices every plot once with the shared priceOf, and shows a price only on Available, Held, and Reserved plots", () => {
    const results = priceResultsOf(plots, LIST);
    expect(results.size).toBe(6);
    expect(results.get("p4")).toMatchObject({ ok: true, listPricePaise: 20_10_000_00n });
    expect([...shown]).toEqual([
      ["p1", 10_10_000_00n],
      ["p2", 15_10_000_00n],
      ["p3", 11_10_000_00n],
      ["p6", 10_10_000_00n],
    ]);
  });

  it("shows no price at all while no list is in force, or for a plot the list cannot price", () => {
    expect(priceResultsOf(plots, null).size).toBe(0);
    expect(shownPricesOf(tiles, priceResultsOf(plots, undefined)).size).toBe(0);
    const rebate = { ...LIST, premiums: [{ ...LIST.premiums[0]!, ratePaisePerSqft: -100_000n }] };
    expect(shownPricesOf(tiles, priceResultsOf(plots, rebate)).has("p3")).toBe(false);
  });

  it("turns a limit in lakh into paise, two decimals included", () => {
    expect(lakhToPaise(12.5)).toBe(12_50_000_00n);
    expect(lakhToPaise(10.1)).toBe(10_10_000_00n);
    expect(lakhToPaise(0.01)).toBe(1_000_00n);
  });

  it("keeps plots whose price is within the limits, each limit included, and with the other filters (AND)", () => {
    expect(numbers({ priceMinLakh: 10.1, priceMaxLakh: 11.1 })).toEqual(["1", "3", "6"]);
    expect(numbers({ priceMinLakh: 11.1 })).toEqual(["2", "3"]);
    expect(numbers({ priceMaxLakh: 10.1 })).toEqual(["1", "6"]);
    expect(numbers({ priceMinLakh: 10.1, corner: true })).toEqual(["3"]);
    expect(numbers({ priceMaxLakh: 20, statuses: new Set(["held"]) })).toEqual(["2"]);
  });

  it("never matches a plot with no price while either limit is set", () => {
    expect(numbers({})).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(numbers({ priceMinLakh: 0 })).toEqual(["1", "2", "3", "6"]);
    expect(numbers({ priceMaxLakh: 100 })).not.toContain("4");
  });

  it("applies no price filter while the lowest limit is above the highest, and says so", () => {
    const crossed = { priceMinLakh: 15, priceMaxLakh: 11 };
    expect(priceLimitsCrossed(crossed)).toBe(true);
    expect(priceLimitsOf(crossed)).toBeNull();
    expect(numbers(crossed)).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(priceLimitsCrossed({ priceMinLakh: 11, priceMaxLakh: 11 })).toBe(false);
  });

  it("counts the price limits as one filter on the Filters button, only while they apply", () => {
    expect(activeFilterCount({ ...NO_FILTERS, priceMinLakh: 10, priceMaxLakh: 20 })).toBe(1);
    expect(activeFilterCount({ ...NO_FILTERS, priceMaxLakh: 20, corner: true })).toBe(2);
    expect(activeFilterCount({ ...NO_FILTERS, priceMinLakh: 20, priceMaxLakh: 10 })).toBe(0);
    expect(hasActiveFilters({ ...NO_FILTERS, priceMinLakh: 10 })).toBe(true);
  });

  it("sorts the List by price either way, plots with no price last and ties in plot order", () => {
    const order = (sort: ListSort) => sortTiles(tiles, sort, shown).map((tile) => tile.number);
    expect(order("plot_order")).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(order("price_low_high")).toEqual(["1", "6", "3", "2", "4", "5"]);
    expect(order("price_high_low")).toEqual(["2", "3", "1", "6", "4", "5"]);
    expect(isListSort("price_low_high")).toBe(true);
    expect(isListSort("price")).toBe(false);
  });
});

// Spec 0015, AC-7, AC-8, AC-13: the Broker filter for admins and staff, My plots and Held by me for a broker.
describe("the allocation filters", () => {
  const tiles = joinStatuses(PLOTS, {
    plots: PLOTS.map((p) => ({ id: p.id, status: "available", statusVersion: 0 })),
    at: new Date(),
  });
  const allocations = {
    brokersOf: new Map([
      ["a", new Set(["b1"])],
      ["b", new Set(["b1", "b2"])],
      ["c", new Set<string>()],
    ]),
    mine: new Set(["a", "b"]),
    heldByMe: new Set(["b"]),
  };
  const ids = (filters: Partial<typeof NO_FILTERS>) =>
    filterTiles(tiles, { ...NO_FILTERS, ...filters }, null, new Map(), allocations).map((tile) => tile.id);

  it("shows one broker's plots, or the plots no broker has", () => {
    expect(ids({ broker: "b2" })).toEqual(["b"]);
    expect(ids({ broker: "b1" })).toEqual(["a", "b"]);
    expect(ids({ broker: NO_BROKER })).toEqual(["c", "d"]);
    expect(ids({ broker: null })).toEqual(["a", "b", "c", "d"]);
  });

  it("shows the broker viewer's own plots, and their held ones", () => {
    expect(ids({ mine: true })).toEqual(["a", "b"]);
    expect(ids({ heldByMe: true })).toEqual(["b"]);
  });

  it("counts each as a filter that is on", () => {
    expect(activeFilterCount({ ...NO_FILTERS, broker: NO_BROKER, mine: true, heldByMe: true })).toBe(3);
  });
});
