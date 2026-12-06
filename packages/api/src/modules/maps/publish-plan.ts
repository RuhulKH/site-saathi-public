// No server dependencies: what a publish writes to the plot rows, worked out before any write runs
// (spec 0007, Transactions, publish step 3). The service executes it statement by statement.

import { isPlotShape, type Facing, type MapDoc, type PlotDetails } from "./doc";
import { plotArea, round2 } from "./geometry";
import { linkPlotShapes, type LivePlot, type PlotLinks } from "./linking";
import { naturalCompare } from "./numbering";

/** The columns a publish writes on a plot row. */
export type PlotValues = {
  number: string;
  widthFt: number | null;
  depthFt: number | null;
  areaSqft: number;
  facing: Facing | null;
  isCorner: boolean;
  roadWidthM: number | null;
  gardenFacing: boolean;
  mainRoad: boolean;
  tags: string[];
};

/** A live plot row as the publish locked it, with its current position on the board. */
export type LockedPlot = LivePlot & { sortOrder: number };

export type PlotUpdate = {
  plotId: string;
  values: PlotValues;
  /** The number or a size changes: refused on a Held or Booked plot, inside the statement too. */
  sizeChanged: boolean;
  /** Its new number is another live plot's number right now (a swap or a chain): renumbered in two steps. */
  viaTemporary: boolean;
};

export type PlotWritePlan = {
  creates: { shapeId: string; values: PlotValues; sortOrder: number }[];
  updates: PlotUpdate[];
  /** Live plots no shape links to; the checks already refused any that is not Available or Not for sale. */
  removals: string[];
  /** Existing plots whose `sort_order` changes, after every write. */
  sortOrders: { plotId: string; sortOrder: number }[];
};

/** A plot shape's values for its row. Call only after the checks passed (every plot has a number and a size). */
export function plotValuesOf(plot: PlotDetails): PlotValues {
  const area = plotArea(plot);
  if (plot.number === null || area === null)
    throw new Error("plotValuesOf: a plot without a number or size reached the publish");
  return {
    number: plot.number.trim(),
    widthFt: plot.widthFt === null ? null : round2(plot.widthFt),
    depthFt: plot.depthFt === null ? null : round2(plot.depthFt),
    areaSqft: area,
    facing: plot.facing,
    isCorner: plot.isCorner,
    roadWidthM: plot.roadWidthM === null ? null : round2(plot.roadWidthM),
    gardenFacing: plot.gardenFacing,
    mainRoad: plot.mainRoad,
    tags: plot.tags,
  };
}

const sameTags = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((tag, index) => tag === b[index]);

/**
 * What a publish would do to the plots, for the Publish dialog (AC-13): the same plan the server runs,
 * against the live plots the editor holds. Call only when the checks found no errors.
 */
export function countPlotWrites(
  doc: MapDoc,
  plots: readonly LivePlot[],
): { created: number; updated: number; removed: number } {
  const plan = planPlotWrites(
    doc,
    plots.map((plot) => ({ ...plot, sortOrder: 0 })),
    linkPlotShapes(doc.shapes.filter(isPlotShape), plots),
  );
  return { created: plan.creates.length, updated: plan.updates.length, removed: plan.removals.length };
}

export function planPlotWrites(doc: MapDoc, plots: readonly LockedPlot[], links: PlotLinks): PlotWritePlan {
  const live = new Map(plots.map((plot) => [plot.id, plot]));
  const removals = plots.filter((plot) => !links.byPlot.has(plot.id)).map((plot) => plot.id);
  const removed = new Set(removals);

  const created: { shapeId: string; values: PlotValues }[] = [];
  const updates: PlotUpdate[] = [];
  const finalNumbers = new Map<string, string>();
  for (const shape of doc.shapes.filter(isPlotShape)) {
    const values = plotValuesOf(shape.plot);
    const plotId = links.byShape.get(shape.id) ?? null;
    const plot = plotId === null ? undefined : live.get(plotId);
    if (!plot) {
      created.push({ shapeId: shape.id, values });
      continue;
    }
    finalNumbers.set(plot.id, values.number);
    const sizeChanged =
      values.number !== plot.number ||
      values.widthFt !== plot.widthFt ||
      values.depthFt !== plot.depthFt ||
      values.areaSqft !== plot.areaSqft;
    const detailsChanged =
      values.facing !== plot.facing ||
      values.isCorner !== plot.isCorner ||
      values.roadWidthM !== plot.roadWidthM ||
      values.gardenFacing !== plot.gardenFacing ||
      values.mainRoad !== plot.mainRoad ||
      !sameTags(values.tags, plot.tags);
    if (sizeChanged || detailsChanged) updates.push({ plotId: plot.id, values, sizeChanged, viaTemporary: false });
  }

  // The partial unique index on (site_id, number) cannot be deferred, so a plot taking a number another
  // live plot still holds goes through a temporary number first. Removed plots free theirs before this.
  const holders = new Map(plots.filter((plot) => !removed.has(plot.id)).map((plot) => [plot.number, plot.id]));
  for (const update of updates) {
    const holder = holders.get(update.values.number);
    update.viaTemporary = holder !== undefined && holder !== update.plotId;
  }

  // Natural order over every live plot after the writes; only rows whose position changes are written.
  const ordered = [
    ...plots
      .filter((plot) => !removed.has(plot.id))
      .map((plot) => ({ key: plot.id, number: finalNumbers.get(plot.id) ?? plot.number })),
    ...created.map((create) => ({ key: `new:${create.shapeId}`, number: create.values.number })),
  ].toSorted((a, b) => naturalCompare(a.number, b.number));
  const position = new Map(ordered.map((entry, index) => [entry.key, index + 1]));

  return {
    creates: created.map((create) => ({ ...create, sortOrder: position.get(`new:${create.shapeId}`)! })),
    updates,
    removals,
    sortOrders: plots
      .filter((plot) => !removed.has(plot.id) && position.get(plot.id) !== plot.sortOrder)
      .map((plot) => ({ plotId: plot.id, sortOrder: position.get(plot.id)! })),
  };
}
