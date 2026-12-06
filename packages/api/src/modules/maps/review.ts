// No server dependencies: the checks Web Worker works these out beside runChecks (spec 0008, AC-11 to AC-14).
// Nothing here is stored: groups, reasons, row statuses, and row to plot links are computed from the draft.

import type { DetectionReport } from "../plans/detection";
import { isPlotShape, type MapDoc, type PlanRow, type PlotShape } from "./doc";
import { polygonArea, scaleFromLine } from "./geometry";
import { naturalCompare, normalizeNumber } from "./numbering";
import { MATCH_RATIO } from "./rules";

/** Why a detected plot needs a look (AC-11). */
export type ReviewReason =
  | { code: "no_number" }
  | { code: "several_numbers"; numbers: string[] }
  | { code: "no_row" }
  | { code: "several_rows" }
  | { code: "row_no_area" }
  | { code: "area_differs"; percent: number }
  | { code: "no_size" }
  | { code: "no_scale" }
  | { code: "number_used_twice" };

export type ReviewItem = { shapeId: string; number: string | null; reasons: ReviewReason[] };

export type ReviewGroups = {
  /** The scale found on the plan still waits for confirmation (AC-5). */
  scaleNeedsConfirm: boolean;
  /** Plots needing review that agree with the table, or with their sizes (AC-11), in number order. */
  matched: string[];
  /** Every other plot needing review, with its reasons, in number order (unnumbered last). */
  needsLook: ReviewItem[];
  /** Roads, gardens, and other shapes needing review. */
  areas: string[];
};

/** Plan table rows and plot shapes grouped by normalized number: the only link between them (spec 0008). */
export type TableIndex = { rows: Map<string, PlanRow[]>; plots: Map<string, PlotShape[]> };

export function indexTable(doc: Pick<MapDoc, "planTable" | "shapes">): TableIndex {
  const rows = new Map<string, PlanRow[]>();
  for (const row of doc.planTable) {
    const key = normalizeNumber(row.number);
    rows.set(key, [...(rows.get(key) ?? []), row]);
  }
  const plots = new Map<string, PlotShape[]>();
  for (const shape of doc.shapes.filter(isPlotShape)) {
    if (shape.plot.number === null) continue;
    const key = normalizeNumber(shape.plot.number);
    plots.set(key, [...(plots.get(key) ?? []), shape]);
  }
  return { rows, plots };
}

/** How far `area` is from `measured`, as a share of `measured`; null when either is missing or zero. */
function gap(area: number | null, measured: number | null): number | null {
  return area === null || measured === null || measured <= 0 ? null : Math.abs(area - measured) / measured;
}

/** A plot's area measured from its outline and the scale, in square feet; null without a scale. */
export function measuredArea(shape: PlotShape, feetPerPixel: number | null): number | null {
  return feetPerPixel === null ? null : polygonArea(shape.points) * feetPerPixel * feetPerPixel;
}

const byNumber = (a: { number: string | null }, b: { number: string | null }) =>
  a.number === null ? (b.number === null ? 0 : 1) : b.number === null ? -1 : naturalCompare(a.number, b.number);

/**
 * The Review tab's groups (AC-11, AC-12): a plot needing review is Matched when it has a number, a scale is set,
 * and either the plan table has exactly one row for its number (shared with no other plot) whose area is within
 * MATCH_RATIO of the measured area, or, with no table, its width × depth is. Every other plot needing review is
 * Needs a look with all its reasons. `report` names the numbers of an area that held several.
 */
export function reviewGroups(doc: MapDoc, report: Pick<DetectionReport, "notes"> | null): ReviewGroups {
  const feetPerPixel = scaleFromLine(doc.scaleLine);
  const index = indexTable(doc);
  const hasTable = doc.planTable.length > 0;
  const notes = new Map((report?.notes ?? []).map((note) => [note.shapeId, note.numbers]));
  const matched: { id: string; number: string | null }[] = [];
  const needsLook: ReviewItem[] = [];
  const areas: string[] = [];

  for (const shape of doc.shapes) {
    if (!shape.needsReview) continue;
    if (!isPlotShape(shape)) {
      areas.push(shape.id);
      continue;
    }
    const { number } = shape.plot;
    const reasons: ReviewReason[] = [];
    const measured = measuredArea(shape, feetPerPixel);
    if (number === null) {
      reasons.push({ code: "no_number" });
      const several = notes.get(shape.id);
      if (several) reasons.push({ code: "several_numbers", numbers: several });
    } else {
      const key = normalizeNumber(number);
      if ((index.plots.get(key)?.length ?? 0) > 1) reasons.push({ code: "number_used_twice" });
      if (hasTable) {
        const rows = index.rows.get(key) ?? [];
        if (rows.length === 0) reasons.push({ code: "no_row" });
        else if (rows.length > 1) reasons.push({ code: "several_rows" });
        else if (rows[0]!.areaSqft === null) reasons.push({ code: "row_no_area" });
        else {
          const off = gap(rows[0]!.areaSqft, measured);
          if (off !== null && off > MATCH_RATIO) reasons.push({ code: "area_differs", percent: Math.round(off * 100) });
        }
      }
    }
    if (!hasTable) {
      const { widthFt, depthFt } = shape.plot;
      if (widthFt === null || depthFt === null) reasons.push({ code: "no_size" });
      else {
        const off = gap(widthFt * depthFt, measured);
        if (off !== null && off > MATCH_RATIO) reasons.push({ code: "area_differs", percent: Math.round(off * 100) });
      }
    }
    if (feetPerPixel === null) reasons.push({ code: "no_scale" });

    if (reasons.length === 0) matched.push({ id: shape.id, number });
    else needsLook.push({ shapeId: shape.id, number, reasons });
  }

  return {
    scaleNeedsConfirm: doc.scaleLine?.needsReview ?? false,
    matched: matched.toSorted(byNumber).map(({ id }) => id),
    needsLook: needsLook.toSorted(byNumber),
    areas,
  };
}

/** A plan table row's status in the Table tab (AC-14), the first that applies. */
export type RowStatus = "duplicate" | "no_plot" | "no_area" | "area_differs" | "not_checked" | "matched";

export type RowState = {
  status: RowStatus;
  /** The one plot sharing the row's normalized number, when exactly one does. */
  shapeId: string | null;
  /** How far the row's area is from the plot's measured area, in percent, when it was compared. */
  percent: number | null;
};

/**
 * Each row's status (AC-14): Duplicate row (another row, or more than one plot, shares its normalized number),
 * No plot, No area, Area differs (beyond MATCH_RATIO of the measured area, as in AC-11; "not checked" while no
 * scale is set), else Matched. Keyed by row id.
 */
export function rowStates(doc: MapDoc): Map<string, RowState> {
  const feetPerPixel = scaleFromLine(doc.scaleLine);
  const index = indexTable(doc);
  const states = new Map<string, RowState>();
  for (const row of doc.planTable) {
    const key = normalizeNumber(row.number);
    const plots = index.plots.get(key) ?? [];
    const shapeId = plots.length === 1 ? plots[0]!.id : null;
    const state = (status: RowStatus, percent: number | null = null) =>
      states.set(row.id, { status, shapeId, percent });
    if ((index.rows.get(key)?.length ?? 0) > 1 || plots.length > 1) state("duplicate");
    else if (plots.length === 0) state("no_plot");
    else if (row.areaSqft === null) state("no_area");
    else if (feetPerPixel === null) state("not_checked");
    else {
      const off = gap(row.areaSqft, measuredArea(plots[0]!, feetPerPixel));
      if (off !== null && off > MATCH_RATIO) state("area_differs", Math.round(off * 100));
      else state("matched", off === null ? null : Math.round(off * 100));
    }
  }
  return states;
}

/** The plan table row a plot points at (AC-14): the first row sharing its normalized number, or null. */
export function rowForShape(doc: Pick<MapDoc, "planTable" | "shapes">, shapeId: string): PlanRow | null {
  const shape = doc.shapes.find((candidate) => candidate.id === shapeId);
  if (!shape || !isPlotShape(shape) || shape.plot.number === null) return null;
  const key = normalizeNumber(shape.plot.number);
  return doc.planTable.find((row) => normalizeNumber(row.number) === key) ?? null;
}
