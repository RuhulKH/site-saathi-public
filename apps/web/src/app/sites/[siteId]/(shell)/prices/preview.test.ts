import { MAX_TOTAL_PAISE } from "@site-saathi/api/modules/bookings/rules";
import type { BoardPlot } from "@site-saathi/api/modules/plots/service";
import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { describe, expect, it } from "vitest";

import { editorStateOf, newCharge, newPremium } from "./editor-state";
import { changeOf, previewListOf, previewOf, sortRows, type PreviewRow, type PriceList } from "./preview";

const P1 = "01a17293-46c8-7292-99f1-495712c09601";
const P2 = "01a17293-46c8-7292-99f1-495712c09602";
const P3 = "01a17293-46c8-7292-99f1-495712c09603";
const C1 = "01a17293-46c8-7292-99f1-495712c09701";
const C2 = "01a17293-46c8-7292-99f1-495712c09702";
const C3 = "01a17293-46c8-7292-99f1-495712c09703";
const C4 = "01a17293-46c8-7292-99f1-495712c09704";

function plot(number: string, details: Partial<BoardPlot> = {}): BoardPlot {
  return {
    id: `plot-${number}`,
    number,
    sortOrder: Number(number),
    widthFt: null,
    depthFt: null,
    areaSqft: 1000,
    facing: null,
    isCorner: false,
    roadWidthM: null,
    gardenFacing: false,
    mainRoad: false,
    tags: [],
    ...details,
  };
}

const statuses = (entries: Record<string, PlotStatus>) => (plotId: string) => entries[plotId];

const LEGAL = { id: C1, code: "legal" as const, basis: "flat" as const, amountPaise: 10_000_00n };

/** ₹1,000 per sq.ft and ₹10,000 legal: every 1,000 sq.ft plot is ₹10,10,000 now. */
const IN_FORCE: PriceList = { baseRatePaisePerSqft: 1_000_00n, premiums: [], charges: [LEGAL] };

/** ₹1,200 per sq.ft, Corner adds ₹100, and Transformer side takes off ₹1,300, which leaves those plots at zero. */
const DRAFT: PriceList = {
  baseRatePaisePerSqft: 1_200_00n,
  premiums: [
    { id: P1, when: "corner", ratePaisePerSqft: 100_00n },
    { id: P2, when: "tag", tag: "Transformer side", ratePaisePerSqft: -1_300_00n },
  ],
  charges: [LEGAL],
};

describe("the draft as a list to price (spec 0010, AC-5)", () => {
  it("leaves out rows not filled in yet, and counts them", () => {
    const state = {
      ...editorStateOf({ note: null, baseRatePaisePerSqft: 1_200_00n, premiums: [], charges: [] }),
      premiums: [
        { ...newPremium(P1), amountPaise: 100_00n },
        { ...newPremium(P2), when: "facing" as const, amountPaise: 50_00n },
        {
          ...newPremium(P3),
          when: "tag" as const,
          tag: "  Park side ",
          change: "takes_off" as const,
          amountPaise: 25_00n,
        },
      ],
      charges: [
        { ...newCharge(C1), code: "legal" as const },
        { ...newCharge(C2), label: " Club ", amountPaise: 5_000_00n },
      ],
    };

    expect(previewListOf(state)).toEqual({
      list: {
        baseRatePaisePerSqft: 1_200_00n,
        premiums: [
          { id: P1, when: "corner", ratePaisePerSqft: 100_00n },
          { id: P3, when: "tag", tag: "Park side", ratePaisePerSqft: -25_00n },
        ],
        charges: [{ id: C2, code: "custom", label: "Club", basis: "flat", amountPaise: 5_000_00n }],
      },
      // The Facing premium with no direction and the legal charge with no amount.
      leftOut: 2,
    });
  });

  it("has nothing to price without a base rate", () => {
    const state = editorStateOf({ note: null, baseRatePaisePerSqft: null, premiums: [], charges: [LEGAL] });

    expect(previewListOf(state).list).toBeNull();
    expect(previewListOf({ ...state, baseRatePaisePerSqft: 0n }).list).toBeNull();
  });
});

describe("the preview of a draft (spec 0010, AC-5)", () => {
  it("prices the AC-4 plot to the rupee, with the premiums it meets", () => {
    const list: PriceList = {
      baseRatePaisePerSqft: 1_200_00n,
      premiums: [
        { id: P1, when: "corner", ratePaisePerSqft: 100_00n },
        { id: P2, when: "facing", facings: ["e", "ne"], ratePaisePerSqft: 50_00n },
        { id: P3, when: "main_road", ratePaisePerSqft: 75_00n },
      ],
      charges: [
        { id: C1, code: "development", basis: "per_sqft", amountPaise: 150_00n },
        { id: C2, code: "legal", basis: "flat", amountPaise: 15_000_00n },
        { id: C3, code: "registration", basis: "flat", amountPaise: 10_000_00n },
        { id: C4, code: "maintenance_deposit", basis: "flat", amountPaise: 25_000_00n },
      ],
    };

    const { rows } = previewOf({
      draft: list,
      inForce: null,
      plots: [plot("1", { areaSqft: 1234.56, isCorner: true, facing: "e" })],
      statusOf: statuses({ "plot-1": "available" }),
    });

    expect(rows).toEqual([
      {
        id: "plot-1",
        number: "1",
        areaSqft: 1234.56,
        met: [list.premiums[0], list.premiums[1]],
        nowPaise: null,
        draftPaise: 19_01_840_00n,
      },
    ]);
  });

  it("lists Available, Held, and Reserved plots, counts booked ones, and checks every plot for a price", () => {
    const preview = previewOf({
      draft: DRAFT,
      inForce: IN_FORCE,
      plots: [
        plot("1"),
        plot("2", { isCorner: true }),
        plot("3", { tags: ["Transformer side"] }),
        plot("4"),
        plot("5"),
        plot("6"),
        plot("7", { tags: ["Transformer side"] }),
      ],
      statusOf: statuses({
        "plot-1": "available",
        "plot-2": "held",
        "plot-3": "booked",
        "plot-4": "not_for_sale",
        "plot-5": "reserved",
        // Plot 6 is not in the snapshot yet.
        "plot-7": "available",
      }),
    });

    expect(preview.rows.map((row) => [row.number, row.nowPaise, row.draftPaise])).toEqual([
      ["1", 10_10_000_00n, 12_10_000_00n],
      ["2", 10_10_000_00n, 13_10_000_00n],
      ["5", 10_10_000_00n, 12_10_000_00n],
      ["7", 10_10_000_00n, null],
    ]);
    expect(preview).toMatchObject({
      inForce: true,
      now: { count: 4, sumPaise: 40_40_000_00n },
      draft: { count: 3, sumPaise: 37_30_000_00n },
      changed: 4,
      booked: 1,
      // The booked plot too: a plot can go back on sale under this list.
      unpriced: [
        { number: "3", reason: "rate_not_positive" },
        { number: "7", reason: "rate_not_positive" },
      ],
    });
  });

  it("shows every plot as not priced now when no list is in force", () => {
    const preview = previewOf({
      draft: DRAFT,
      inForce: null,
      plots: [plot("1")],
      statusOf: statuses({ "plot-1": "available" }),
    });

    expect(preview).toMatchObject({
      inForce: false,
      now: { count: 0, sumPaise: 0n },
      draft: { count: 1, sumPaise: 12_10_000_00n },
      changed: 1,
    });
  });

  it("names a plot whose price would be above ₹1,000 crore", () => {
    const draft: PriceList = {
      ...IN_FORCE,
      charges: [{ ...LEGAL, amountPaise: MAX_TOTAL_PAISE }],
    };

    const preview = previewOf({ draft, inForce: null, plots: [plot("9")], statusOf: () => "blocked" });

    expect(preview.rows).toEqual([]);
    expect(preview.unpriced).toEqual([{ number: "9", reason: "total_too_large" }]);
  });
});

describe("a price's change", () => {
  it("gives the direction, the size, and the share of the price now", () => {
    expect(changeOf(10_00_000_00n, 10_34_000_00n)).toEqual({
      direction: "up",
      amountPaise: 34_000_00n,
      fraction: 0.034,
    });
    expect(changeOf(10_00_000_00n, 9_90_000_00n)).toEqual({
      direction: "down",
      amountPaise: 10_000_00n,
      fraction: 0.01,
    });
    expect(changeOf(10_00_000_00n, 10_00_000_00n)).toEqual({ direction: "same", amountPaise: 0n, fraction: 0 });
    expect(changeOf(0n, 100n).fraction).toBeNull();
  });
});

describe("the preview's sort", () => {
  const row = (number: string, nowPaise: bigint | null, draftPaise: bigint | null): PreviewRow => ({
    id: number,
    number,
    areaSqft: 1000,
    met: [],
    nowPaise,
    draftPaise,
  });
  const rows = [
    row("1", 1_000n, 1_100n),
    row("2", 1_000n, 950n),
    row("3", null, 1_000n),
    row("4", 2_000n, 2_100n),
    row("5", 1_000n, 1_000n),
  ];
  const numbers = (sorted: readonly PreviewRow[]) => sorted.map((each) => each.number);

  it("keeps plot order by default", () => {
    expect(numbers(sortRows(rows, "plot"))).toEqual(["1", "2", "3", "4", "5"]);
  });

  it("puts the biggest rise or fall first, ties in plot order and rows with nothing to compare last", () => {
    expect(numbers(sortRows(rows, "rise"))).toEqual(["1", "4", "5", "2", "3"]);
    expect(numbers(sortRows(rows, "fall"))).toEqual(["2", "5", "1", "4", "3"]);
  });
});
