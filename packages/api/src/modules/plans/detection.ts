// Spec 0008: the plan processor's detect answer, the report kept on the version, and the pure step that
// turns one into a reviewable draft document. No server dependencies, so the web app can read the types.

import { z } from "zod";

import {
  EMPTY_DOC,
  emptyPlotDetails,
  mapDocSchema,
  MAX_AREA_SQFT,
  MAX_SIDE_FT,
  PLOT_NUMBER_PATTERN,
  type Canvas,
  type MapDoc,
  type PlanRow,
  type Pt,
  type ScaleLine,
  type Shape,
} from "../maps/doc";
import { distance, polygonArea, round2, roundPoint, selfCrosses } from "../maps/geometry";
import { normalizeNumber, rangesOf } from "../maps/numbering";
import {
  LABEL_MAX,
  MAX_DOC_BYTES,
  MAX_EXPECTED_RANGES,
  MAX_PLAN_ROWS,
  MAX_PLOTS,
  MAX_POINTS,
  MAX_REPORT_NOTES,
  MAX_SHAPES,
} from "../maps/rules";

/** Far above the draft caps, so an oversized answer still parses and is refused as `too_many_shapes`. */
const MAX_ANSWER_ITEMS = 20_000;

const point = z.tuple([z.number().finite(), z.number().finite()]);
const outline = z.array(point).min(1).max(MAX_POINTS);
const count = z.number().int().min(0);

/** The `POST /detect` answer (spec 0008, Plan processor detection). Coordinates are background pixels, y down. */
export const detectResultSchema = z.object({
  schema: z.literal(1),
  detector: z.string().min(1).max(20),
  method: z.enum(["vector", "raster"]).nullable(),
  plots: z
    .array(
      z.object({
        points: outline,
        numbers: z.array(z.string().max(40)).max(50),
        sides: z.array(z.object({ edge: count, lengthFt: z.number().finite().positive() })).max(MAX_POINTS),
      }),
    )
    .max(MAX_ANSWER_ITEMS),
  areas: z
    .array(z.object({ kind: z.enum(["road", "garden", "amenity"]), points: outline, label: z.string().max(LABEL_MAX) }))
    .max(MAX_ANSWER_ITEMS),
  table: z
    .object({
      rows: z
        .array(
          z.object({
            number: z.string().max(40),
            areaSqft: z.number().finite().positive().nullable(),
            box: z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]),
          }),
        )
        .max(MAX_ANSWER_ITEMS),
      dropped: count,
    })
    .nullable(),
  scale: z
    .object({ a: point, b: point, lengthFt: z.number().finite().positive(), votes: count, agreeing: count })
    .nullable(),
  stats: z.object({
    numbersRead: count,
    numbersUnplaced: z.array(z.string().max(40)).max(MAX_ANSWER_ITEMS),
    dimsRead: count,
    dimsUsed: count,
    shapesDropped: count,
    ms: count,
  }),
});
export type DetectResult = z.infer<typeof detectResultSchema>;

export const DETECTION_REASONS = [
  "timeout",
  "processor_unavailable",
  "error",
  "canvas_mismatch",
  "too_complex",
  "too_many_shapes",
  "doc_too_large",
  "no_numbers",
  "no_areas",
] as const;
export type DetectionReason = (typeof DETECTION_REASONS)[number];

/** What detection found, written once onto the version (`layout_map.detection`, AC-10). Counts and codes only. */
export const detectionReportSchema = z.object({
  schema: z.literal(1),
  detector: z.string(),
  outcome: z.enum(["found", "none", "failed"]),
  reason: z.enum(DETECTION_REASONS).nullable(),
  method: z.enum(["vector", "raster"]).nullable(),
  ms: count,
  counts: z.object({
    plots: count,
    numbered: count,
    sized: count,
    areas: count,
    tableRows: count,
    tableRowsDropped: count,
    numbersRead: count,
    dimsRead: count,
    dimsUsed: count,
    shapesDropped: count,
  }),
  scale: z.object({ votes: count, agreeing: count }).nullable(),
  unplacedNumbers: z.array(z.string()).max(MAX_REPORT_NOTES),
  notes: z
    .array(z.object({ shapeId: z.uuid(), code: z.literal("several_numbers"), numbers: z.array(z.string()) }))
    .max(MAX_REPORT_NOTES),
});
export type DetectionReport = z.infer<typeof detectionReportSchema>;

export type DetectedDraft = { doc: MapDoc; report: DetectionReport };

const NO_COUNTS: DetectionReport["counts"] = {
  plots: 0,
  numbered: 0,
  sized: 0,
  areas: 0,
  tableRows: 0,
  tableRowsDropped: 0,
  numbersRead: 0,
  dimsRead: 0,
  dimsUsed: 0,
  shapesDropped: 0,
};

/** AC-9: detection never blocks onboarding. A failure leaves an empty draft and says why. */
export function failedDetection(reason: DetectionReason, input: { detector: string; ms: number }): DetectedDraft {
  return {
    doc: EMPTY_DOC,
    report: {
      schema: 1,
      detector: input.detector,
      outcome: "failed",
      reason,
      method: null,
      ms: input.ms,
      counts: NO_COUNTS,
      scale: null,
      unplacedNumbers: [],
      notes: [],
    },
  };
}

/** Rounded to 0.1, clamped to the canvas, repeats dropped; null when what is left is not a usable outline. */
function cleanOutline(points: readonly Pt[], canvas: Canvas): Pt[] | null {
  const clamped = points.map(([x, y]) =>
    roundPoint([Math.min(Math.max(x, 0), canvas.width), Math.min(Math.max(y, 0), canvas.height)]),
  );
  const kept = clamped.filter(([x, y], index) => {
    const [px, py] = clamped.at(index - 1) ?? [Number.NaN, Number.NaN];
    return px !== x || py !== y;
  });
  if (new Set(kept.map(([x, y]) => `${x},${y}`)).size < 3) return null;
  if (polygonArea(kept) === 0 || selfCrosses(kept)) return null;
  return kept;
}

/** A detected number is kept only when it also passes the stored number rule (AC-3). */
function storedNumber(text: string): string | null {
  const trimmed = text.trim();
  return PLOT_NUMBER_PATTERN.test(trimmed) ? trimmed : null;
}

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const side = (feet: number) => (feet > 0 && feet <= MAX_SIDE_FT ? round2(feet) : null);

/**
 * Width and depth from a plot's printed side lengths (spec 0008, AC-4): only for a four sided plot whose two
 * pairs of opposite sides each carry at least one printed length. Width is the mean on the shorter pair by drawn
 * length (on a tie, the pair holding edge 0) and depth the mean on the longer, to 2 decimals; else both stay empty.
 */
export function sizeFromSides(
  points: readonly Pt[],
  sides: readonly { edge: number; lengthFt: number }[],
): { widthFt: number | null; depthFt: number | null } {
  const none = { widthFt: null, depthFt: null };
  if (points.length !== 4) return none;
  const drawn = (edge: number) => distance(points[edge]!, points[(edge + 1) % 4]!);
  const printed = (pair: 0 | 1) =>
    sides
      .filter((found) => found.edge >= 0 && found.edge < 4 && found.edge % 2 === pair)
      .map((found) => found.lengthFt);
  const first = printed(0);
  const second = printed(1);
  if (first.length === 0 || second.length === 0) return none;
  const firstShorter = drawn(0) + drawn(2) <= drawn(1) + drawn(3);
  const [width, depth] = firstShorter ? [first, second] : [second, first];
  const widthFt = side(mean(width));
  const depthFt = side(mean(depth));
  return widthFt === null || depthFt === null ? none : { widthFt, depthFt };
}

const round1 = (value: number) => Math.round(value * 10) / 10;

/** A row box rounded to 0.1 and clamped to the canvas; null when nothing of it is left. */
function cleanBox(box: readonly [number, number, number, number], canvas: Canvas): PlanRow["box"] {
  const [x0, y0] = roundPoint([
    Math.min(Math.max(box[0], 0), canvas.width),
    Math.min(Math.max(box[1], 0), canvas.height),
  ]);
  const [x1, y1] = roundPoint([Math.min(box[0] + box[2], canvas.width), Math.min(box[1] + box[3], canvas.height)]);
  return x1 > x0 && y1 > y0 ? [x0, y0, round1(x1 - x0), round1(y1 - y0)] : null;
}

/** The plan table rows the draft keeps (AC-7): numbers passing the stored rule, at most MAX_PLAN_ROWS. */
function planRows(
  table: DetectResult["table"],
  canvas: Canvas,
  newId: () => string,
): { rows: PlanRow[]; dropped: number } {
  if (!table) return { rows: [], dropped: 0 };
  const rows: PlanRow[] = [];
  let dropped = 0;
  for (const row of table.rows) {
    const number = storedNumber(row.number);
    if (number === null || rows.length >= MAX_PLAN_ROWS) {
      dropped += 1;
      continue;
    }
    const areaSqft = row.areaSqft !== null && row.areaSqft <= MAX_AREA_SQFT ? row.areaSqft : null;
    rows.push({ id: newId(), number, areaSqft, box: cleanBox(row.box, canvas) });
  }
  return { rows, dropped };
}

/** The scale line found on the plan, needing the admin's confirmation (AC-5); null when it will not fit. */
function foundScale(scale: DetectResult["scale"], canvas: Canvas): ScaleLine | null {
  if (!scale) return null;
  const clamp = ([x, y]: Pt): Pt =>
    roundPoint([Math.min(Math.max(x, 0), canvas.width), Math.min(Math.max(y, 0), canvas.height)]);
  const a = clamp(scale.a);
  const b = clamp(scale.b);
  if ((a[0] === b[0] && a[1] === b[1]) || scale.lengthFt > 100_000) return null;
  return { a, b, lengthFt: scale.lengthFt, needsReview: true };
}

/**
 * Turns a processor answer into the draft document detection writes (spec 0008, Draft builder): one shape per
 * detected plot and area, each `origin: "detected"` and `needsReview: true`; a plot's number when exactly one was
 * found, its width and depth from printed sides, and, when its number matches exactly one plan table row, that
 * row's printed number and area. Also the plan table, its expected ranges, and the scale line found on the plan.
 * Pure; `newId` makes the ids. Breaching the draft caps gives a failed report instead.
 */
export function buildDetectedDoc(
  result: DetectResult,
  options: { canvas: Canvas; newId?: () => string },
): DetectedDraft {
  const newId = options.newId ?? (() => crypto.randomUUID());
  const shapes: Shape[] = [];
  const notes: DetectionReport["notes"] = [];
  let dropped = 0;

  const table = planRows(result.table, options.canvas, newId);
  const rowsByNumber = new Map<string, PlanRow[]>();
  for (const row of table.rows) {
    const key = normalizeNumber(row.number);
    rowsByNumber.set(key, [...(rowsByNumber.get(key) ?? []), row]);
  }

  for (const plot of result.plots) {
    const points = cleanOutline(plot.points, options.canvas);
    if (!points) {
      dropped += 1;
      continue;
    }
    const id = newId();
    const drawn = plot.numbers.length === 1 && plot.numbers[0] !== undefined ? storedNumber(plot.numbers[0]) : null;
    if (plot.numbers.length > 1)
      notes.push({ shapeId: id, code: "several_numbers", numbers: plot.numbers.slice(0, 20) });
    const matches = drawn === null ? [] : (rowsByNumber.get(normalizeNumber(drawn)) ?? []);
    const row = matches.length === 1 ? matches[0]! : null;
    const typed = row?.areaSqft ?? null;
    shapes.push({
      id,
      kind: "plot",
      points,
      origin: "detected",
      needsReview: true,
      label: null,
      plot: {
        ...emptyPlotDetails(),
        ...sizeFromSides(plot.points, plot.sides),
        number: row?.number ?? drawn,
        areaSqft: typed,
        areaSource: typed === null ? "dims" : "typed",
      },
    });
  }

  for (const area of result.areas) {
    const points = cleanOutline(area.points, options.canvas);
    const label = area.label.trim().slice(0, LABEL_MAX);
    if (!points) {
      dropped += 1;
      continue;
    }
    shapes.push({
      id: newId(),
      kind: area.kind,
      points,
      origin: "detected",
      needsReview: true,
      label: label === "" ? null : label,
      plot: null,
    });
  }

  const detector = result.detector;
  const ms = result.stats.ms;
  const plots = shapes.filter((shape) => shape.kind === "plot");
  if (shapes.length > MAX_SHAPES || plots.length > MAX_PLOTS)
    return failedDetection("too_many_shapes", { detector, ms });

  const ranges = rangesOf(table.rows.map((row) => row.number));
  const scaleLine = foundScale(result.scale, options.canvas);
  const doc: MapDoc = {
    ...EMPTY_DOC,
    shapes,
    scaleLine,
    planTable: table.rows,
    expectedRanges: ranges.length <= MAX_EXPECTED_RANGES ? ranges : [],
  };
  const parsed = mapDocSchema.safeParse(doc);
  if (!parsed.success) return failedDetection("too_many_shapes", { detector, ms });
  if (new TextEncoder().encode(JSON.stringify(doc)).length > MAX_DOC_BYTES)
    return failedDetection("doc_too_large", { detector, ms });

  const outcome = shapes.length > 0 ? "found" : "none";
  const reason: DetectionReason | null =
    outcome === "found" ? null : result.stats.numbersRead === 0 ? "no_numbers" : "no_areas";
  return {
    doc: parsed.data,
    report: {
      schema: 1,
      detector,
      outcome,
      reason,
      method: result.method,
      ms,
      counts: {
        plots: plots.length,
        numbered: plots.filter((shape) => shape.plot?.number).length,
        sized: plots.filter((shape) => shape.plot?.widthFt && shape.plot.depthFt).length,
        areas: shapes.length - plots.length,
        tableRows: table.rows.length,
        tableRowsDropped: (result.table?.dropped ?? 0) + table.dropped,
        numbersRead: result.stats.numbersRead,
        dimsRead: result.stats.dimsRead,
        dimsUsed: result.stats.dimsUsed,
        shapesDropped: result.stats.shapesDropped + dropped,
      },
      scale: result.scale && scaleLine ? { votes: result.scale.votes, agreeing: result.scale.agreeing } : null,
      unplacedNumbers: result.stats.numbersUnplaced.slice(0, MAX_REPORT_NOTES),
      notes: notes.slice(0, MAX_REPORT_NOTES),
    },
  };
}
