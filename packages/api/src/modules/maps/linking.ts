// No server dependencies: the editor's checks and the publish transaction both link shapes this way
// (spec 0007, AC-14), so the preview and the publish always agree.

import type { Facing, PlotShape } from "./doc";
import { normalizeNumber } from "./numbering";

/** A live plot row of the site, as the checks and the publish compare it. */
export type LivePlot = {
  id: string;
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
  status: string;
};

export type PlotLinks = {
  /** Each plot shape's plot: an existing live plot's id, or null for a plot the publish creates. */
  byShape: Map<string, string | null>;
  /** Each linked live plot's shapes; more than one is the duplicate link error. */
  byPlot: Map<string, string[]>;
};

/**
 * Each plot shape links to its plot by id when that id names a live plot of the site (a stale id is
 * ignored), else to the live plot with the same number (normalized) that no shape links to by id,
 * else to nothing, and the publish creates a plot for it.
 */
export function linkPlotShapes(shapes: readonly PlotShape[], plots: readonly LivePlot[]): PlotLinks {
  const live = new Map(plots.map((plot) => [plot.id, plot]));
  const byShape = new Map<string, string | null>();
  const byPlot = new Map<string, string[]>();
  const link = (shapeId: string, plotId: string | null) => {
    byShape.set(shapeId, plotId);
    if (plotId !== null) byPlot.set(plotId, [...(byPlot.get(plotId) ?? []), shapeId]);
  };

  const unlinked: PlotShape[] = [];
  for (const shape of shapes) {
    const { plotId } = shape.plot;
    if (plotId !== null && live.has(plotId)) link(shape.id, plotId);
    else unlinked.push(shape);
  }

  const linkedById = new Set(byPlot.keys());
  const byNumber = new Map<string, string>();
  for (const plot of plots) {
    if (!linkedById.has(plot.id)) byNumber.set(normalizeNumber(plot.number), plot.id);
  }
  for (const shape of unlinked) {
    const number = shape.plot.number;
    link(shape.id, number === null ? null : (byNumber.get(normalizeNumber(number)) ?? null));
  }
  return { byShape, byPlot };
}
