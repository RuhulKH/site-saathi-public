// No server dependencies: the editor's Web Worker and the publish transaction both run these (spec 0007,
// AC-11 and AC-12). Each issue has a stable `checkId`, so a warning's acknowledgement survives a rerun.

import { isPlotShape, type Canvas, type MapDoc, type Shape } from "./doc";
import {
  boundsOf,
  overlapArea,
  plotArea,
  polygonArea,
  round2,
  scaleFromLine,
  selfCrosses,
  type Bounds,
} from "./geometry";
import { formatFeet } from "./lengths";
import { linkPlotShapes, type LivePlot } from "./linking";
import { NUMBER_LIST_MAX, normalizeNumber, numberGaps } from "./numbering";
import { indexTable } from "./review";
import { MATCH_RATIO, OVERLAP_MIN_RATIO, OVERLAP_MIN_SQFT, SIZE_MISMATCH_RATIO } from "./rules";

export const CHECK_CODES = [
  // Errors: publish waits until none is left.
  "no_plots",
  "duplicate_number",
  "no_number",
  "no_size",
  "bad_outline",
  "overlap",
  "no_scale",
  "scale_not_confirmed",
  "not_reviewed",
  "duplicate_link",
  "plot_locked_changed",
  "plot_locked_removed",
  "plot_kept_removed",
  "table_duplicate_row",
  // Warnings: publish goes ahead with a reason for each.
  "missing_numbers",
  "outside_ranges",
  "summary_missing",
  "summary_mismatch",
  "summary_total",
  "size_mismatch",
  "table_area_mismatch",
  "table_row_unmatched",
  "table_plot_unlisted",
] as const;
export type CheckCode = (typeof CHECK_CODES)[number];

/** A Held or Booked plot keeps its number and size through every publish, and is never removed by one. */
export const LOCKED_STATUSES: readonly string[] = ["held", "booked"];
/** A Reserved, Owner share, or Blocked plot may change, but a publish never removes it. */
export const KEPT_STATUSES: readonly string[] = ["reserved", "owner_share", "blocked"];

/** The republish errors: a plot a buyer or the builder holds would change or disappear (AC-14). */
export const PLOT_STATUS_CODES: readonly CheckCode[] = [
  "plot_locked_changed",
  "plot_locked_removed",
  "plot_kept_removed",
];

export type CheckIssue = {
  /** Stable across reruns: `duplicate_number:A-12`, `no_size:<shapeId>`, `missing_numbers:A-`. */
  checkId: string;
  code: CheckCode;
  kind: "error" | "warning";
  /** The shapes the issue is about; choosing it in the Checks tab selects them. */
  shapeIds: string[];
  /** Values the message shows: the plot number, how many shapes share it, a plot's status, a list. */
  detail: Record<string, string | number>;
};

export type CheckReport = { errors: CheckIssue[]; warnings: CheckIssue[] };

export type CheckContext = {
  canvas: Canvas;
  /**
   * The site's live plots with their current statuses: `plots.list` and the status snapshot in the
   * editor, the locked rows inside the publish. Null while the editor has not loaded them yet.
   */
  plots: readonly LivePlot[] | null;
};

const sameSize = (a: number | null, b: number | null) =>
  a === null ? b === null : b !== null && round2(a) === round2(b);

/** A plot's number for a message, or nothing for a plot without one (the message then says so). */
const numberOf = (shape: Shape): Record<string, string> => (shape.plot?.number ? { number: shape.plot.number } : {});

/**
 * Overlapping shapes (AC-11): two plots, or a plot and any other shape, sharing more than the larger
 * of 1 sq ft and 0.5% of the smaller shape (0.5% alone before a scale is set). A sweep along x keeps
 * the pairs compared to shapes whose boxes meet, so 2000 shapes check well within a second (AC-24).
 */
function overlaps(shapes: readonly Shape[], feetPerPixel: number | null): [Shape, Shape][] {
  const minPixels = feetPerPixel === null ? 0 : OVERLAP_MIN_SQFT / (feetPerPixel * feetPerPixel);
  const entries = shapes
    .map((shape) => ({ shape, bounds: boundsOf(shape.points), area: polygonArea(shape.points) }))
    .toSorted((a, b) => a.bounds.minX - b.bounds.minX);
  const boxesShareArea = (a: Bounds, b: Bounds) => Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY) > 0;
  const found: [Shape, Shape][] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const first = entries[i]!;
    for (let j = i + 1; j < entries.length && entries[j]!.bounds.minX < first.bounds.maxX; j += 1) {
      const second = entries[j]!;
      if (first.shape.kind !== "plot" && second.shape.kind !== "plot") continue;
      if (!boxesShareArea(first.bounds, second.bounds)) continue;
      const shared = overlapArea(first.shape.points, second.shape.points);
      if (shared > Math.max(minPixels, OVERLAP_MIN_RATIO * Math.min(first.area, second.area)))
        found.push([first.shape, second.shape]);
    }
  }
  return found;
}

/** The summary table's key for a size: the two sides in order, so 12 × 40 and 40 × 12 are one size. */
const sizeKey = (a: number, b: number) =>
  (round2(a) <= round2(b) ? [round2(a), round2(b)] : [round2(b), round2(a)]) as [number, number];

/** Every error and warning in the document, errors first in a fixed order. */
export function runChecks(doc: MapDoc, context: CheckContext): CheckReport {
  const errors: CheckIssue[] = [];
  const warnings: CheckIssue[] = [];
  const issue = (
    kind: CheckIssue["kind"],
    code: CheckCode,
    key: string | null,
    shapeIds: string[],
    detail: CheckIssue["detail"] = {},
  ) =>
    (kind === "error" ? errors : warnings).push({
      checkId: key === null ? code : `${code}:${key}`,
      code,
      kind,
      shapeIds,
      detail,
    });
  const error = (code: CheckCode, key: string | null, shapeIds: string[], detail: CheckIssue["detail"] = {}) =>
    issue("error", code, key, shapeIds, detail);
  const warning = (code: CheckCode, key: string | null, shapeIds: string[], detail: CheckIssue["detail"] = {}) =>
    issue("warning", code, key, shapeIds, detail);

  const feetPerPixel = scaleFromLine(doc.scaleLine);
  const plots = doc.shapes.filter(isPlotShape);
  if (plots.length === 0) error("no_plots", null, []);

  const byNumber = new Map<string, { number: string; shapeIds: string[] }>();
  for (const shape of plots) {
    const { number } = shape.plot;
    if (number === null) {
      error("no_number", shape.id, [shape.id]);
    } else {
      const key = normalizeNumber(number);
      const entry = byNumber.get(key) ?? { number, shapeIds: [] };
      entry.shapeIds.push(shape.id);
      byNumber.set(key, entry);
    }
    if (plotArea(shape.plot) === null) error("no_size", shape.id, [shape.id], numberOf(shape));
  }
  for (const [key, { number, shapeIds }] of byNumber) {
    if (shapeIds.length > 1) error("duplicate_number", key, shapeIds, { number, count: shapeIds.length });
  }

  // A shape with fewer than 3 distinct corners has no area; one whose edges cross is not a plot outline.
  for (const shape of doc.shapes) {
    const distinct = new Set(shape.points.map(([x, y]) => `${x},${y}`)).size;
    if (distinct < 3 || polygonArea(shape.points) === 0 || selfCrosses(shape.points))
      error("bad_outline", shape.id, [shape.id], numberOf(shape));
  }
  for (const [first, second] of overlaps(doc.shapes, feetPerPixel)) {
    const [a, b] = first.id < second.id ? [first, second] : [second, first];
    error("overlap", `${a.id}:${b.id}`, [a.id, b.id], { first: a.plot?.number ?? "", second: b.plot?.number ?? "" });
  }

  if (feetPerPixel === null) error("no_scale", null, []);
  // Spec 0008, AC-5: a scale found on the plan waits for the admin to confirm it, or to draw one.
  if (doc.scaleLine?.needsReview) error("scale_not_confirmed", null, []);
  for (const shape of doc.shapes) {
    if (shape.needsReview) error("not_reviewed", shape.id, [shape.id], numberOf(shape));
  }

  if (context.plots !== null) {
    const live = new Map(context.plots.map((plot) => [plot.id, plot]));
    const links = linkPlotShapes(plots, context.plots);
    for (const [plotId, shapeIds] of links.byPlot) {
      if (shapeIds.length > 1) error("duplicate_link", plotId, shapeIds, { number: live.get(plotId)!.number });
    }
    for (const shape of plots) {
      const plot = live.get(links.byShape.get(shape.id) ?? "");
      if (!plot || !LOCKED_STATUSES.includes(plot.status)) continue;
      const changed =
        (shape.plot.number ?? "").trim() !== plot.number ||
        !sameSize(shape.plot.widthFt, plot.widthFt) ||
        !sameSize(shape.plot.depthFt, plot.depthFt) ||
        !sameSize(plotArea(shape.plot), plot.areaSqft);
      if (changed) error("plot_locked_changed", plot.id, [shape.id], { number: plot.number, status: plot.status });
    }
    for (const plot of context.plots) {
      if (links.byPlot.has(plot.id)) continue;
      if (LOCKED_STATUSES.includes(plot.status))
        error("plot_locked_removed", plot.id, [], { number: plot.number, status: plot.status });
      else if (KEPT_STATUSES.includes(plot.status))
        error("plot_kept_removed", plot.id, [], { number: plot.number, status: plot.status });
    }
  }

  // Spec 0008, AC-17: with a plan table, a number it lists more than once blocks publishing.
  const table = doc.planTable.length > 0 ? indexTable(doc) : null;
  for (const [key, rows] of table?.rows ?? []) {
    if (rows.length > 1)
      error("table_duplicate_row", key, table?.plots.get(key)?.map((shape) => shape.id) ?? [], {
        number: rows[0]!.number,
        count: rows.length,
      });
  }

  // Warnings (AC-12): each needs a reason at publish. With a plan table, the table warnings below replace the
  // summary and missing number warnings (spec 0008, AC-17); numbers outside the expected ranges still warn.
  const numbered = plots.flatMap((shape) => (shape.plot.number === null ? [] : [shape.plot.number]));
  for (const gap of numberGaps(numbered, doc.expectedRanges)) {
    const detail = {
      numbers: gap.numbers.join(", "),
      count: gap.count,
      rest: gap.count - Math.min(gap.count, NUMBER_LIST_MAX),
    };
    if (gap.kind === "missing") {
      if (!table) warning("missing_numbers", gap.prefix, [], detail);
    } else {
      const outside = new Set(gap.numbers.map(normalizeNumber));
      const shapeIds = plots
        .filter((shape) => shape.plot.number !== null && outside.has(normalizeNumber(shape.plot.number)))
        .map((shape) => shape.id);
      warning("outside_ranges", gap.prefix, shapeIds, detail);
    }
  }

  if (table) {
    // The summary table's job is done by the plan table.
  } else if (doc.summary.length === 0) {
    warning("summary_missing", null, []);
  } else {
    const counts = new Map<string, { size: [number, number]; onMap: number; inTable: number; shapeIds: string[] }>();
    const entry = (size: [number, number]) => {
      const key = `${size[0]}x${size[1]}`;
      const found = counts.get(key) ?? { size, onMap: 0, inTable: 0, shapeIds: [] };
      counts.set(key, found);
      return found;
    };
    for (const row of doc.summary) entry(sizeKey(row.widthFt, row.depthFt)).inTable += row.count;
    for (const shape of plots) {
      if (shape.plot.widthFt === null || shape.plot.depthFt === null) continue;
      const found = entry(sizeKey(shape.plot.widthFt, shape.plot.depthFt));
      found.onMap += 1;
      found.shapeIds.push(shape.id);
    }
    for (const [key, { size, onMap, inTable, shapeIds }] of counts) {
      if (onMap !== inTable)
        warning("summary_mismatch", key, shapeIds, {
          size: `${formatFeet(size[0])} × ${formatFeet(size[1])}`,
          onMap,
          inTable,
        });
    }
    const inTable = doc.summary.reduce((total, row) => total + row.count, 0);
    if (plots.length !== inTable) warning("summary_total", null, [], { onMap: plots.length, inTable });
  }

  /** The plan table rows sharing a plot's normalized number; empty without a table or a number. */
  const rowsOf = (shape: (typeof plots)[number]) =>
    table && shape.plot.number !== null ? (table.rows.get(normalizeNumber(shape.plot.number)) ?? []) : [];

  if (feetPerPixel !== null) {
    for (const shape of plots) {
      // A plot with exactly one table row is compared with that row instead (spec 0008, AC-17).
      if (rowsOf(shape).length === 1) continue;
      const area = plotArea(shape.plot);
      const measured = polygonArea(shape.points) * feetPerPixel * feetPerPixel;
      if (area === null || measured <= 0 || Math.abs(area - measured) / measured <= SIZE_MISMATCH_RATIO) continue;
      warning("size_mismatch", shape.id, [shape.id], { ...numberOf(shape), area, measured: Math.round(measured) });
    }
  }

  if (table) {
    for (const shape of plots) {
      if (shape.plot.number === null) continue;
      const rows = rowsOf(shape);
      const inTable = rows.length === 1 ? rows[0]!.areaSqft : null;
      const area = plotArea(shape.plot);
      if (rows.length === 0) warning("table_plot_unlisted", shape.id, [shape.id], numberOf(shape));
      else if (inTable !== null && area !== null && Math.abs(area - inTable) / inTable > MATCH_RATIO) {
        warning("table_area_mismatch", shape.id, [shape.id], { ...numberOf(shape), area, inTable });
      }
    }
    for (const [key, rows] of table.rows) {
      if (!table.plots.has(key)) warning("table_row_unmatched", key, [], { number: rows[0]!.number });
    }
  }

  return { errors, warnings };
}
