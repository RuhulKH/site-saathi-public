import type { Pt, ShapeKind } from "@site-saathi/api/modules/maps/doc";
import {
  boundsOf,
  centroid,
  containsPoint,
  longSideOf,
  segmentsMeet,
  type Bounds,
} from "@site-saathi/api/modules/maps/geometry";

import { AREA_LABEL_GRID, FLY_FILL, LABEL_FILL, LABEL_MIN_PX, MAX_ZOOM_FACTOR, SCALE_BAR_MAX_PX } from "./viewer-rules";

const round1 = (value: number) => Math.round(value * 10) / 10;

/**
 * SVG path data for a closed outline, built once per published version (spec 0009). Coordinates
 * are rounded to 1 decimal, and the pairs after `M` are implied line tos, which keeps the page small.
 */
export function shapePath(points: readonly Pt[]): string {
  return `M${points.map(([x, y]) => `${round1(x)} ${round1(y)}`).join(" ")}Z`;
}

/** Where a label sits and its font size, in background pixels. */
export type LabelSpot = { x: number; y: number; size: number };

/** The label font's average glyph width as a share of its size (digits and capitals in Inter). */
const GLYPH_WIDTH = 0.62;
/** The height of a line of digits and capitals as a share of the font size. */
const GLYPH_HEIGHT = 0.75;
/** Halving steps when fitting a plot number inside its plot. */
const FIT_STEPS = 18;

/**
 * Where a shape's label sits (spec 0009, "Map view"): the centroid, or the box centre when the
 * centroid falls outside the shape; as large as fits half the box height and, on one line, its width.
 * Plot numbers take their size from `labelSizesOf` instead.
 */
export function labelSpotOf(points: readonly Pt[], text: string): LabelSpot {
  const box = boundsOf(points);
  const middle = centroid(points);
  const [x, y] = containsPoint(points, middle) ? middle : [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2];
  const size = Math.min((box.maxY - box.minY) / 2, (box.maxX - box.minX) / (GLYPH_WIDTH * Math.max(1, text.length)));
  return { x: round1(x), y: round1(y), size: round1(size) };
}

/** Whether `text` at `size`, centred on `at`, lies wholly inside the outline: corners in, no edge crossing. */
function textFits(points: readonly Pt[], at: Pt, text: string, size: number): boolean {
  const halfWidth = (GLYPH_WIDTH * Math.max(1, text.length) * size) / 2;
  const halfHeight = (GLYPH_HEIGHT * size) / 2;
  const corners: Pt[] = [
    [at[0] - halfWidth, at[1] - halfHeight],
    [at[0] + halfWidth, at[1] - halfHeight],
    [at[0] + halfWidth, at[1] + halfHeight],
    [at[0] - halfWidth, at[1] + halfHeight],
  ];
  if (!corners.every((corner) => containsPoint(points, corner))) return false;
  return !corners.some((corner, index) =>
    points.some((point, other) =>
      segmentsMeet(corner, corners[(index + 1) % 4]!, point, points[(other + 1) % points.length]!),
    ),
  );
}

/** The largest size up to `high` at which `text` fits inside the outline centred on `at`, or 0 when none does. */
function largestFit(points: readonly Pt[], at: Pt, text: string, high: number): number {
  let low = 0;
  let top = high;
  for (let step = 0; step < FIT_STEPS; step += 1) {
    const middle = (low + top) / 2;
    if (textFits(points, at, text, middle)) low = middle;
    else top = middle;
  }
  return low;
}

/** The largest size the outline's box allows `text` on one line, the top of the fit's search. */
function boxLimit(box: Bounds, text: string): number {
  return Math.min(
    (box.maxY - box.minY) / GLYPH_HEIGHT,
    (box.maxX - box.minX) / (GLYPH_WIDTH * Math.max(1, text.length)),
  );
}

/** The largest size at which `text` fits inside the outline at its label point, or 0 when none does. */
function fittedSize(points: readonly Pt[], text: string): number {
  const spot = labelSpotOf(points, text);
  return largestFit(points, [spot.x, spot.y], text, boxLimit(boundsOf(points), text));
}

/**
 * Each plot number's font size in background pixels (spec 0009, AC-3): `LABEL_FILL` of the largest
 * text box that fits wholly inside its plot at the label point, so a tilted or narrow plot's number
 * never crosses its outline or touches a neighbour's. No size passes the median, so numbers read at
 * one size, and a plot with no room at its label point, or only a sliver that rounds to 0, takes the
 * median. When no plot has room there is no median, and the map is empty: no plot numbers are drawn.
 */
export function labelSizesOf(
  labels: readonly { plotId: string; points: readonly Pt[]; text: string }[],
): Map<string, number> {
  const fitted = labels.map((label) => {
    const size = fittedSize(label.points, label.text) * LABEL_FILL;
    return { plotId: label.plotId, size: round1(size) > 0 ? size : 0 };
  });
  const median = typicalSize(fitted.filter((label) => label.size > 0).map((label) => label.size));
  if (median === null) return new Map();
  return new Map(fitted.map((label) => [label.plotId, round1(label.size > 0 ? Math.min(label.size, median) : median)]));
}

/** The median of the fitted plot number sizes, or null with none: no plot number grows past it. */
export function typicalSize(sizes: readonly number[]): number | null {
  if (sizes.length === 0) return null;
  const sorted = sizes.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** A road, garden, or other area's name as drawn: `angle` turns it about (`x`, `y`), in degrees. */
export type AreaLabel = { id: string; text: string; x: number; y: number; size: number; angle: number };

/**
 * The outline in a frame centred on `at` whose x axis runs along `side`, a unit vector. Turning needs no
 * trig, so the server render and the browser agree to the last digit.
 */
function turnedInto(points: readonly Pt[], at: Pt, [ux, uy]: Pt): Pt[] {
  return points.map(([x, y]): Pt => {
    const dx = x - at[0];
    const dy = y - at[1];
    return [dx * ux + dy * uy, dy * ux - dx * uy];
  });
}

/** The shortest distance from `point` to the outline's edges (`Math.sqrt`, which every engine rounds the same). */
function edgeDistance(points: readonly Pt[], [x, y]: Pt): number {
  let nearest = Infinity;
  for (let index = 0; index < points.length; index += 1) {
    const [ax, ay] = points[index]!;
    const [bx, by] = points[(index + 1) % points.length]!;
    const dx = bx - ax;
    const dy = by - ay;
    const lengthSquared = dx * dx + dy * dy;
    const along = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lengthSquared));
    const ex = x - ax - along * dx;
    const ey = y - ay - along * dy;
    nearest = Math.min(nearest, Math.sqrt(ex * ex + ey * ey));
  }
  return nearest;
}

/**
 * The angle a name along `side` is drawn at, in degrees: rounded to 0.1 first, then wrapped into −90
 * (included) to 90 (excluded), so it never reads upside down and an upright road reads bottom to top.
 */
function drawnAngle([ux, uy]: Pt): number {
  let angle = round1((Math.atan2(uy, ux) * 180) / Math.PI);
  while (angle >= 90) angle -= 180;
  while (angle < -90) angle += 180;
  return angle === 0 ? 0 : round1(angle);
}

/**
 * The roomiest spot for `text` along `side` inside the outline, and its size after `LABEL_FILL`, before
 * the cap. The label point is tried first and wins ties; then grid spots, roomiest first.
 */
function roomiestSpot(points: readonly Pt[], text: string, side: Pt, labelPoint: Pt, cap: number) {
  // A box of size s needs at least this many times s of clear room around its centre, turned or not.
  const halfShortSide = Math.min(GLYPH_WIDTH * Math.max(1, text.length), GLYPH_HEIGHT) / 2;
  const sizeIn = (frame: Pt[], room: number) =>
    largestFit(frame, [0, 0], text, Math.min(boxLimit(boundsOf(frame), text), room / halfShortSide)) * LABEL_FILL;

  let best = { size: sizeIn(turnedInto(points, labelPoint, side), edgeDistance(points, labelPoint)), at: labelPoint };
  if (best.size >= cap) return best;
  const box = boundsOf(points);
  const spots: { at: Pt; room: number; row: number; column: number }[] = [];
  for (let row = 0; row < AREA_LABEL_GRID; row += 1) {
    for (let column = 0; column < AREA_LABEL_GRID; column += 1) {
      const at: Pt = [
        round1(box.minX + ((column + 0.5) * (box.maxX - box.minX)) / AREA_LABEL_GRID),
        round1(box.minY + ((row + 0.5) * (box.maxY - box.minY)) / AREA_LABEL_GRID),
      ];
      if (containsPoint(points, at)) spots.push({ at, room: edgeDistance(points, at), row, column });
    }
  }
  spots.sort((a, b) => b.room - a.room || a.row - b.row || a.column - b.column);
  for (const spot of spots) {
    // Roomiest first: once a spot's bound can't beat the best, no later spot can.
    if (best.size >= cap || (LABEL_FILL * spot.room) / halfShortSide <= best.size) break;
    const frame = turnedInto(points, spot.at, side);
    // One box at the size to beat rules out most spots without halving.
    if (best.size > 0 && !textFits(frame, [0, 0], text, best.size / LABEL_FILL)) continue;
    const size = sizeIn(frame, spot.room);
    if (size > best.size) best = { size, at: spot.at };
  }
  return best;
}

/**
 * Each area's name (spec 0009, AC-3): fitted wholly inside its own shape at the roomiest spot, so no
 * name runs over a plot number, and no larger than `cap` (the plot numbers' size) or, with no plot
 * numbers drawn, the shape's own box size. A road's name runs along its long side; other kinds lie
 * flat. A shape with no room gets no name.
 */
export function areaLabelsOf(
  areas: readonly { id: string; kind: ShapeKind; points: readonly Pt[]; text: string }[],
  cap: number | null,
): AreaLabel[] {
  return areas.flatMap(({ id, kind, points, text }) => {
    const side: Pt = kind === "road" ? longSideOf(points) : [1, 0];
    const spot = labelSpotOf(points, text);
    const limit = cap ?? spot.size;
    const best = roomiestSpot(points, text, side, [spot.x, spot.y], limit);
    const size = round1(Math.min(best.size, limit));
    return size > 0 ? [{ id, text, x: best.at[0], y: best.at[1], size, angle: drawnAngle(side) }] : [];
  });
}

/** Whether text `size` background pixels tall reads on screen at `pxPerUnit` screen pixels each (AC-4). */
export function labelShows(size: number, pxPerUnit: number): boolean {
  return size * pxPerUnit >= LABEL_MIN_PX;
}

export type Size = { width: number; height: number };

/** Screen pixels per background pixel when the whole canvas fits the map (the `meet` viewBox, Fit). */
export function fitScaleOf(viewport: Size, canvas: Size): number {
  return Math.min(viewport.width / canvas.width, viewport.height / canvas.height);
}

/** A zoom: scale `k` past Fit, then a shift, in the viewBox's units (d3-zoom's transform). */
export type View = { k: number; x: number; y: number };

export const FIT_VIEW: View = { k: 1, x: 0, y: 0 };

/**
 * Where a fly to ends (spec 0009, "Pan and zoom"): zoomed to the larger of the current scale and
 * the one at which the plot's box fills `FLY_FILL` of the map's shorter side, at most
 * `MAX_ZOOM_FACTOR`, with the plot centred; on a phone, centred in the upper 40% of the map, so the
 * bottom sheet doesn't hide it. `zoom: false` only moves, keeping the current scale.
 */
export function flyViewOf({
  box,
  viewport,
  canvas,
  current,
  phone,
  zoom = true,
}: {
  box: Bounds;
  viewport: Size;
  canvas: Size;
  current: View;
  phone: boolean;
  zoom?: boolean;
}): View {
  const fit = fitScaleOf(viewport, canvas);
  const side = Math.max(box.maxX - box.minX, box.maxY - box.minY, Number.EPSILON);
  const filling = (FLY_FILL * Math.min(viewport.width, viewport.height)) / (side * fit);
  const k = zoom ? Math.min(MAX_ZOOM_FACTOR, Math.max(current.k, filling, 1)) : current.k;
  // The screen point the plot's centre moves to, in viewBox units (the meet viewBox centres the canvas).
  const targetX = (viewport.width / 2 - (viewport.width - canvas.width * fit) / 2) / fit;
  const screenY = phone ? viewport.height * 0.2 : viewport.height / 2;
  const targetY = (screenY - (viewport.height - canvas.height * fit) / 2) / fit;
  const centreX = (box.minX + box.maxX) / 2;
  const centreY = (box.minY + box.maxY) / 2;
  return { k, x: targetX - k * centreX, y: targetY - k * centreY };
}

/**
 * The scale a Zoom in or Zoom out press heads to (spec 0009, AC-4): from where the running move is
 * heading (`pending`), else from the current scale, times `factor`, within Fit and `MAX_ZOOM_FACTOR`,
 * so quick presses add up.
 */
export function zoomTarget({
  pending,
  current,
  factor,
}: {
  pending: number | null;
  current: number;
  factor: number;
}): number {
  return Math.min(MAX_ZOOM_FACTOR, Math.max(1, (pending ?? current) * factor));
}

/** The scale bar's lengths in feet; it shows the longest that fits. */
const SCALE_STEPS_FT = [10, 20, 50, 100, 200, 500, 1000] as const;

/**
 * The scale bar (AC-3): the longest of 10 to 1000 ft that fits in `SCALE_BAR_MAX_PX` on screen at
 * `pxPerUnit` screen pixels per background pixel, or 10 ft when even that is longer.
 */
export function scaleBarOf(pxPerUnit: number, ftPerUnit: number): { feet: number; px: number } {
  const pxPerFt = pxPerUnit / ftPerUnit;
  const feet = SCALE_STEPS_FT.findLast((step) => step * pxPerFt <= SCALE_BAR_MAX_PX) ?? SCALE_STEPS_FT[0];
  return { feet, px: feet * pxPerFt };
}

/** Fewest points a freehand loop needs before it can enclose anything (spec 0015, AC-5). */
export const LASSO_MIN_POINTS = 3;

/**
 * The plots a freehand lasso loop picks (spec 0015, AC-5): those whose number label point (`labelSpotOf`) lies inside
 * the loop, both in background pixels. A loop of fewer than three points picks nothing.
 */
export function plotsInLoop(spots: readonly { plotId: string; x: number; y: number }[], loop: readonly Pt[]): string[] {
  if (loop.length < LASSO_MIN_POINTS) return [];
  return spots.filter((spot) => containsPoint(loop, [spot.x, spot.y])).map((spot) => spot.plotId);
}
