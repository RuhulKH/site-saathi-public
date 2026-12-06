// No server dependencies: the web app, the checks Web Worker, and the server all import this (spec 0007).
// Coordinates are background pixels with y pointing down; feet come only through the scale.

import { intersection, union, type Geom } from "polyclip-ts";

import type { PlotDetails, Pt, ScaleLine } from "./doc";
import { MAX_POINTS, SIZE_ROUND_FT, SPLIT_MAX } from "./rules";

export function distance(a: Pt, b: Pt): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

/** Points on a 1/64 px grid: exact in binary, so a corner two shapes share stays equal through every round trip. */
export const tidyPoint = ([x, y]: Pt): Pt => [Math.round(x * 64) / 64, Math.round(y * 64) / 64];

const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** Shoelace area in square pixels, never negative whichever way the points wind. */
export function polygonArea(points: readonly Pt[]): number {
  let twice = 0;
  for (let index = 0; index < points.length; index += 1) {
    const [x1, y1] = points[index]!;
    const [x2, y2] = points[(index + 1) % points.length]!;
    twice += x1 * y2 - x2 * y1;
  }
  return Math.abs(twice) / 2;
}

/** The average of the corners: good enough to centre a label or order a row. */
export function centroid(points: readonly Pt[]): Pt {
  const sum = points.reduce<Pt>((total, [x, y]) => [total[0] + x, total[1] + y], [0, 0]);
  return [sum[0] / points.length, sum[1] / points.length];
}

/** The four corners of an axis aligned rectangle from two opposite corners, clockwise on screen. */
export function rectangle(a: Pt, b: Pt): Pt[] {
  const [left, right] = a[0] <= b[0] ? [a[0], b[0]] : [b[0], a[0]];
  const [top, bottom] = a[1] <= b[1] ? [a[1], b[1]] : [b[1], a[1]];
  return [
    [left, top],
    [right, top],
    [right, bottom],
    [left, bottom],
  ];
}

/** Feet per background pixel from one known side (AC-7), or null when the line has no length. */
export function scaleFromLine(line: ScaleLine | null): number | null {
  if (!line) return null;
  const pixels = distance(line.a, line.b);
  return pixels > 0 ? line.lengthFt / pixels : null;
}

export const round2 = (value: number) => Math.round(value * 100) / 100;

/** A shape's point rounded for storage at publish (0.1 px, spec 0007's `map_shape.polygon`). */
export const roundPoint = ([x, y]: Pt): Pt => [Math.round(x * 10) / 10, Math.round(y * 10) / 10];

/**
 * A plot's area in square feet: width × depth (2 decimals) unless an area was typed for an odd shape,
 * which then wins (AC-7). Null means the plot has no size yet.
 */
export function plotArea(plot: Pick<PlotDetails, "widthFt" | "depthFt" | "areaSqft" | "areaSource">): number | null {
  if (plot.areaSource === "typed" && plot.areaSqft !== null) return round2(plot.areaSqft);
  if (plot.widthFt !== null && plot.depthFt !== null) return round2(plot.widthFt * plot.depthFt);
  return null;
}

const roundTo = (value: number, step: number) => Math.round(value / step) * step;

/** Whether the point lies inside the outline (ray casting; a point on an edge may go either way). */
export function containsPoint(points: readonly Pt[], [x, y]: Pt): boolean {
  let inside = false;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index, index += 1) {
    const [xi, yi] = points[index]!;
    const [xj, yj] = points[previous]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const between = (a: number, value: number, b: number) => Math.min(a, b) <= value && value <= Math.max(a, b);

/** Whether segments p1 to p2 and p3 to p4 meet, touching ends included. */
export function segmentsMeet(p1: Pt, p2: Pt, p3: Pt, p4: Pt): boolean {
  const d1 = cross(p3, p4, p1);
  const d2 = cross(p3, p4, p2);
  const d3 = cross(p1, p2, p3);
  const d4 = cross(p1, p2, p4);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  const onSegment = (a: Pt, b: Pt, point: Pt) => between(a[0], point[0], b[0]) && between(a[1], point[1], b[1]);
  return (
    (d1 === 0 && onSegment(p3, p4, p1)) ||
    (d2 === 0 && onSegment(p3, p4, p2)) ||
    (d3 === 0 && onSegment(p1, p2, p3)) ||
    (d4 === 0 && onSegment(p1, p2, p4))
  );
}

/** Whether two edges of the outline that are not neighbours cross or touch (AC-11's self crossing). */
export function selfCrosses(points: readonly Pt[]): boolean {
  const count = points.length;
  for (let i = 0; i < count; i += 1) {
    for (let j = i + 2; j < count; j += 1) {
      if (i === 0 && j === count - 1) continue;
      if (segmentsMeet(points[i]!, points[(i + 1) % count]!, points[j]!, points[(j + 1) % count]!)) return true;
    }
  }
  return false;
}

/** Drops repeated corners and corners on the straight line between their neighbours (within `tolerance` px). */
export function dropStraightCorners(points: readonly Pt[], tolerance = 0.05): Pt[] {
  let ring = points.filter((point, index) => distance(point, points[(index + 1) % points.length]!) > 1e-9);
  for (let index = 0; ring.length > 3 && index < ring.length;) {
    const previous = ring[(index - 1 + ring.length) % ring.length]!;
    const next = ring[(index + 1) % ring.length]!;
    const base = distance(previous, next);
    const offLine =
      base === 0 ? distance(previous, ring[index]!) : Math.abs(cross(previous, next, ring[index]!)) / base;
    if (offLine <= tolerance) {
      ring = ring.filter((_, other) => other !== index);
      index = Math.max(0, index - 1);
    } else {
      index += 1;
    }
  }
  return ring;
}

/** The convex hull (monotone chain). */
export function convexHull(points: readonly Pt[]): Pt[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length <= 2) return sorted;
  const half = (ordered: Pt[]) => {
    const chain: Pt[] = [];
    for (const point of ordered) {
      while (chain.length >= 2 && cross(chain.at(-2)!, chain.at(-1)!, point) <= 0) chain.pop();
      chain.push(point);
    }
    return chain.slice(0, -1);
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

/**
 * The smallest rectangle at any angle around the outline (rotating calipers over the hull's edges): its
 * sides and the direction of its longer side as a unit vector. A tie keeps the first edge found. Lengths
 * use `Math.sqrt`, which every engine rounds the same, so the server and the browser agree.
 */
function calipersOf(points: readonly Pt[]): { area: number; width: number; depth: number; long: Pt } | null {
  const hull = convexHull(points);
  let best: { area: number; width: number; depth: number; long: Pt } | null = null;
  for (let index = 0; index < hull.length; index += 1) {
    const a = hull[index]!;
    const b = hull[(index + 1) % hull.length]!;
    const length = Math.sqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2);
    if (length === 0) continue;
    const ux = (b[0] - a[0]) / length;
    const uy = (b[1] - a[1]) / length;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const [x, y] of hull) {
      const u = x * ux + y * uy;
      const v = y * ux - x * uy;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }
    const sideU = maxU - minU;
    const sideV = maxV - minV;
    if (!best || sideU * sideV < best.area) {
      best = {
        area: sideU * sideV,
        width: Math.min(sideU, sideV),
        depth: Math.max(sideU, sideV),
        long: sideU >= sideV ? [ux, uy] : [-uy, ux],
      };
    }
  }
  return best;
}

/**
 * The smallest rectangle at any angle around the outline (rotating calipers over the hull's edges), in
 * pixels: `width` is its shorter side and `depth` its longer one.
 */
export function smallestRectangle(points: readonly Pt[]): { width: number; depth: number } {
  const best = calipersOf(points);
  return best ? { width: best.width, depth: best.depth } : { width: 0, depth: 0 };
}

/**
 * The direction of the long side of the smallest rectangle around the outline, as a unit vector, so a
 * road's name can run along the road (spec 0009, "Map view"). A square keeps the first edge found; an
 * outline with no area gives `[1, 0]`.
 */
export function longSideOf(points: readonly Pt[]): Pt {
  const best = calipersOf(points);
  return best && best.area > 0 ? best.long : [1, 0];
}

export type Measured = { widthFt: number; depthFt: number; areaSqft: number };

/**
 * A plot's size measured from its outline (AC-7): the smallest rectangle's sides times the scale, rounded
 * to 0.5 ft (width the shorter), and the shoelace area times the scale squared. Null without a scale.
 */
export function measureOutline(points: readonly Pt[], feetPerPixel: number | null): Measured | null {
  if (feetPerPixel === null) return null;
  const { width, depth } = smallestRectangle(points);
  return {
    widthFt: roundTo(width * feetPerPixel, SIZE_ROUND_FT),
    depthFt: roundTo(depth * feetPerPixel, SIZE_ROUND_FT),
    areaSqft: round2(polygonArea(points) * feetPerPixel * feetPerPixel),
  };
}

/** Degrees clockwise from up, 0 to under 360, of the direction from `a` to `b`: the north arrow (AC-6). */
export function bearing(a: Pt, b: Pt): number {
  const degrees = (Math.atan2(b[0] - a[0], a[1] - b[1]) * 180) / Math.PI;
  const rounded = round2((degrees + 360) % 360);
  return rounded >= 360 ? 0 : rounded;
}

/** The shift (dx, dy), held back so every point of the outlines stays on the plan. */
export function clampShift(
  outlines: readonly (readonly Pt[])[],
  dx: number,
  dy: number,
  canvas: { width: number; height: number },
): Pt {
  const points = outlines.flat();
  if (points.length === 0) return [0, 0];
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const limit = (shift: number, low: number, high: number) => Math.min(high, Math.max(low, shift));
  return [
    limit(dx, -Math.min(...xs), canvas.width - Math.max(...xs)),
    limit(dy, -Math.min(...ys), canvas.height - Math.max(...ys)),
  ];
}

/** Twice the signed shoelace area: its sign tells which way the points wind. */
function signedTwiceArea(points: readonly Pt[]): number {
  let twice = 0;
  for (let index = 0; index < points.length; index += 1) {
    const [x1, y1] = points[index]!;
    const [x2, y2] = points[(index + 1) % points.length]!;
    twice += x1 * y2 - x2 * y1;
  }
  return twice;
}

/** Whether every corner turns the same way (straight corners allowed). */
export function isConvex(points: readonly Pt[]): boolean {
  let sign = 0;
  for (let index = 0; index < points.length; index += 1) {
    const turn = cross(points[index]!, points[(index + 1) % points.length]!, points[(index + 2) % points.length]!);
    if (turn === 0) continue;
    if (sign === 0) sign = Math.sign(turn);
    else if (Math.sign(turn) !== sign) return false;
  }
  return true;
}

export type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

export function boundsOf(points: readonly Pt[]): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY };
}

/** The part of `subject` inside the convex outline `clip` (Sutherland and Hodgman). */
function clipToConvex(subject: readonly Pt[], clip: readonly Pt[]): Pt[] {
  const ring = signedTwiceArea(clip) < 0 ? [...clip].reverse() : clip;
  let output: Pt[] = [...subject];
  for (let index = 0; index < ring.length && output.length > 0; index += 1) {
    const a = ring[index]!;
    const b = ring[(index + 1) % ring.length]!;
    const inside = (point: Pt) => cross(a, b, point) >= 0;
    const meet = (p: Pt, q: Pt): Pt => {
      const t = cross(a, b, p) / (cross(a, b, p) - cross(a, b, q));
      return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    };
    const input = output;
    output = [];
    for (let at = 0; at < input.length; at += 1) {
      const current = input[at]!;
      const previous = input[(at - 1 + input.length) % input.length]!;
      if (inside(current)) {
        if (!inside(previous)) output.push(meet(previous, current));
        output.push(current);
      } else if (inside(previous)) {
        output.push(meet(previous, current));
      }
    }
  }
  return output;
}

/**
 * The area two outlines share, in square pixels (AC-11's overlap check). A convex outline (most plots)
 * clips the other directly; two outlines that both bend inward go through the general clipper.
 */
export function overlapArea(a: readonly Pt[], b: readonly Pt[]): number {
  if (isConvex(b)) return polygonArea(clipToConvex(a, b));
  if (isConvex(a)) return polygonArea(clipToConvex(b, a));
  return intersection(toGeom(a), toGeom(b)).reduce(
    (total, polygon) =>
      total + polygonArea(polygon[0]!) - polygon.slice(1).reduce((holes, hole) => holes + polygonArea(hole), 0),
    0,
  );
}

/** Why a split or merge changed nothing (AC-5); the editor shows each in words. */
export type GeometryRefusal = "not_across" | "not_four_sided" | "split_count" | "apart" | "hole" | "too_many_points";

export type SplitResult = { ok: true; pieces: Pt[][] } | { ok: false; reason: GeometryRefusal };

const toGeom = (points: readonly Pt[]): Geom => [points.map(([x, y]) => [x, y] as [number, number])];

/** A result ring as outline points: tidied, without the repeated closing point. */
function openRing(ring: readonly [number, number][]): Pt[] {
  const points = ring.map(tidyPoint);
  const first = points[0];
  const last = points.at(-1);
  if (first && last && points.length > 1 && first[0] === last[0] && first[1] === last[1]) points.pop();
  return points;
}

/**
 * Split by line (AC-5): the outline cut by the line through `a` and `b`, as its intersections with the
 * two half planes. The drawn line must reach the shape; the pieces' areas add up to the original.
 */
export function splitByLine(points: readonly Pt[], a: Pt, b: Pt): SplitResult {
  const length = distance(a, b);
  const reaches =
    containsPoint(points, a) ||
    containsPoint(points, b) ||
    points.some((point, index) => segmentsMeet(a, b, point, points[(index + 1) % points.length]!));
  if (length === 0 || !reaches) return { ok: false, reason: "not_across" };

  const along: Pt = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  const across: Pt = [-along[1], along[0]];
  const reach = 2 * Math.max(...points.map((point) => distance(a, point))) + 1;
  const far = (k: number, m: number): Pt => [a[0] + along[0] * k + across[0] * m, a[1] + along[1] * k + across[1] * m];
  const halfPlane = (side: 1 | -1) =>
    toGeom([far(-reach, 0), far(reach, 0), far(reach, side * reach), far(-reach, side * reach)]);

  const subject = toGeom(points);
  const pieces = [...intersection(subject, halfPlane(1)), ...intersection(subject, halfPlane(-1))]
    .map((polygon) => openRing(polygon[0]!))
    .filter((piece) => piece.length >= 3 && polygonArea(piece) > 1e-6);
  if (pieces.length < 2) return { ok: false, reason: "not_across" };
  if (pieces.some((piece) => piece.length > MAX_POINTS)) return { ok: false, reason: "too_many_points" };
  return { ok: true, pieces };
}

/**
 * Split into N (AC-5): a four sided outline cut into `parts` equal steps along its two longer opposite
 * sides, in order from the first corner. The outer corners stay exactly where they were.
 */
export function splitIntoParts(points: readonly Pt[], parts: number): SplitResult {
  const corners = dropStraightCorners(points);
  if (corners.length !== 4) return { ok: false, reason: "not_four_sided" };
  if (!Number.isInteger(parts) || parts < 2 || parts > SPLIT_MAX) return { ok: false, reason: "split_count" };

  const [p0, p1, p2, p3] = corners as [Pt, Pt, Pt, Pt];
  const firstPairLonger = distance(p0, p1) + distance(p2, p3) >= distance(p1, p2) + distance(p3, p0);
  const [startA, endA, startB, endB] = firstPairLonger ? [p0, p1, p3, p2] : [p1, p2, p0, p3];
  const side = (from: Pt, to: Pt): Pt[] =>
    Array.from({ length: parts + 1 }, (_, index) =>
      index === 0
        ? from
        : index === parts
          ? to
          : tidyPoint([from[0] + ((to[0] - from[0]) * index) / parts, from[1] + ((to[1] - from[1]) * index) / parts]),
    );
  const sideA = side(startA, endA);
  const sideB = side(startB, endB);
  return {
    ok: true,
    pieces: Array.from({ length: parts }, (_, index) => [
      sideA[index]!,
      sideA[index + 1]!,
      sideB[index + 1]!,
      sideB[index]!,
    ]),
  };
}

/** Merge (AC-5): outlines that touch or overlap as one outline, refused when they stay apart or leave a hole. */
export function mergeOutlines(
  outlines: readonly (readonly Pt[])[],
): { ok: true; points: Pt[] } | { ok: false; reason: GeometryRefusal } {
  const [first, ...rest] = outlines.map(toGeom);
  if (!first || rest.length === 0) return { ok: false, reason: "apart" };
  const merged = union(first, ...rest);
  if (merged.length !== 1) return { ok: false, reason: "apart" };
  if (merged[0]!.length !== 1) return { ok: false, reason: "hole" };
  const points = dropStraightCorners(openRing(merged[0]![0]!));
  if (points.length < 3) return { ok: false, reason: "apart" };
  if (points.length > MAX_POINTS) return { ok: false, reason: "too_many_points" };
  return { ok: true, points };
}
