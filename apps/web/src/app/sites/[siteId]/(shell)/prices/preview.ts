// The draft's preview (spec 0010, AC-5): each Available, Held, and Reserved plot priced under the list in
// force and under the draft as it is typed, the totals under each, and every live plot the draft would leave
// with no price. Pure, so it is tested on its own; the page memoizes it per edit.
import type { BoardPlot } from "@site-saathi/api/modules/plots/service";
import { centiOf, isPriced, premiumApplies, priceOf } from "@site-saathi/api/modules/prices/pricing";
import type { Charge, Premium, PriceContent } from "@site-saathi/api/modules/prices/schema";
import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";

import type { EditorState } from "./editor-state";

/** A list as `priceOf` takes it. */
export type PriceList = Omit<PriceContent, "note">;

/**
 * The draft as typed, as a list to price with. A premium or charge not filled in yet is left out until it
 * is, and `leftOut` counts those rows; with no base rate there is nothing to price.
 */
export function previewListOf(state: EditorState): { list: PriceList | null; leftOut: number } {
  const premiums = state.premiums.flatMap((row): Premium[] => {
    const amount = row.amountPaise;
    if (amount === null || amount === 0n) return [];
    const base = { id: row.id, ratePaisePerSqft: row.change === "takes_off" ? -amount : amount };
    if (row.when === "facing") {
      return row.facings.length === 0 ? [] : [{ ...base, when: "facing", facings: row.facings }];
    }
    if (row.when === "tag") {
      const tag = row.tag.trim();
      return tag === "" ? [] : [{ ...base, when: "tag", tag }];
    }
    return [{ ...base, when: row.when }];
  });
  const charges = state.charges.flatMap((row): Charge[] => {
    const amount = row.amountPaise;
    if (amount === null || amount === 0n) return [];
    const label = row.label.trim();
    return [
      {
        id: row.id,
        code: row.code,
        ...(row.code === "custom" ? { label } : {}),
        basis: row.basis,
        amountPaise: amount,
      },
    ];
  });
  const leftOut = state.premiums.length - premiums.length + (state.charges.length - charges.length);
  const rate = state.baseRatePaisePerSqft;
  return { list: rate === null || rate === 0n ? null : { baseRatePaisePerSqft: rate, premiums, charges }, leftOut };
}

/** One plot in the preview: its price now and under the draft (null when it has none), and the draft's premiums it meets. */
export type PreviewRow = {
  id: string;
  number: string;
  areaSqft: number;
  met: Premium[];
  nowPaise: bigint | null;
  draftPaise: bigint | null;
};

/** A live plot the draft leaves with no price, and why. */
export type Unpriced = { number: string; reason: "rate_not_positive" | "total_too_large" };

/** How many plots a list prices, and the sum of their prices. */
export type ListTotal = { count: number; sumPaise: bigint };

export type Preview = {
  /** Available, Held, and Reserved plots, in plot order. */
  rows: PreviewRow[];
  /** Whether a list is in force now; with none, every plot is "Not priced". */
  inForce: boolean;
  now: ListTotal;
  draft: ListTotal;
  /** Rows whose price would differ, a plot gaining or losing its price included (the publish summary). */
  changed: number;
  /** Live plots that are Booked: they keep their sale price. */
  booked: number;
  /** Every live plot, whatever its status, the draft leaves with no price; publish refuses while any exist. */
  unpriced: Unpriced[];
};

function totalOf(prices: readonly (bigint | null)[]): ListTotal {
  return prices.reduce<ListTotal>(
    (total, price) => (price === null ? total : { count: total.count + 1, sumPaise: total.sumPaise + price }),
    { count: 0, sumPaise: 0n },
  );
}

/**
 * The preview of a draft over a site's live plots (`plots.list`, in plot order), each plot's live status,
 * and the list in force. A plot missing from the status snapshot (a map just republished) is left out of
 * the rows until the snapshot catches up, but is still checked for a price.
 */
export function previewOf({
  draft,
  inForce,
  plots,
  statusOf,
}: {
  draft: PriceList;
  inForce: PriceList | null;
  plots: readonly BoardPlot[];
  statusOf: (plotId: string) => PlotStatus | undefined;
}): Preview {
  const rows: PreviewRow[] = [];
  const unpriced: Unpriced[] = [];
  let booked = 0;
  for (const plot of plots) {
    const priceable = { ...plot, areaCenti: centiOf(plot.areaSqft) };
    const next = priceOf(draft, priceable);
    if (!next.ok) unpriced.push({ number: plot.number, reason: next.reason });
    const status = statusOf(plot.id);
    if (status === "booked") booked += 1;
    if (status === undefined || !isPriced(status)) continue;
    const now = inForce ? priceOf(inForce, priceable) : null;
    rows.push({
      id: plot.id,
      number: plot.number,
      areaSqft: plot.areaSqft,
      met: draft.premiums.filter((premium) => premiumApplies(premium, plot)),
      nowPaise: now?.ok ? now.listPricePaise : null,
      draftPaise: next.ok ? next.listPricePaise : null,
    });
  }
  return {
    rows,
    inForce: inForce !== null,
    now: totalOf(rows.map((row) => row.nowPaise)),
    draft: totalOf(rows.map((row) => row.draftPaise)),
    changed: rows.filter((row) => row.nowPaise !== row.draftPaise).length,
    booked,
    unpriced,
  };
}

export type Change = {
  direction: "up" | "down" | "same";
  /** The size of the change, never negative; `direction` gives its sign. */
  amountPaise: bigint;
  /** The change as a share of the price now (0.034 is 3.4%), or null when the price now is zero. */
  fraction: number | null;
};

/** How a price moves from now to the draft. */
export function changeOf(nowPaise: bigint, draftPaise: bigint): Change {
  const diff = draftPaise - nowPaise;
  const amountPaise = diff < 0n ? -diff : diff;
  return {
    direction: diff > 0n ? "up" : diff < 0n ? "down" : "same",
    amountPaise,
    // Millionths keep the share exact well past the one decimal the page shows.
    fraction: nowPaise > 0n ? Number((amountPaise * 1_000_000n) / nowPaise) / 1_000_000 : null,
  };
}

/** The preview's order: plot order, or by change with the biggest rise or the biggest fall first. */
export type PreviewSort = "plot" | "rise" | "fall";

/** The rows in that order. Rows with nothing to compare go last, and ties keep plot order. */
export function sortRows(rows: readonly PreviewRow[], sort: PreviewSort): readonly PreviewRow[] {
  if (sort === "plot") return rows;
  const diffOf = (row: PreviewRow) =>
    row.nowPaise === null || row.draftPaise === null ? null : row.draftPaise - row.nowPaise;
  const direction = sort === "rise" ? 1 : -1;
  return rows.toSorted((a, b) => {
    const left = diffOf(a);
    const right = diffOf(b);
    if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1;
    if (left === right) return 0;
    return (left > right ? -1 : 1) * direction;
  });
}
