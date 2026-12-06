// No server dependencies: the web app, the checks Web Worker, and the server all import this (spec 0007).

import { z } from "zod";

import {
  LABEL_MAX,
  MAX_DOC_BYTES,
  MAX_EXPECTED_RANGES,
  MAX_LABELS,
  MAX_PLAN_ROWS,
  MAX_PLOTS,
  MAX_POINTS,
  MAX_SHAPES,
  MAX_SUMMARY_ROWS,
} from "./rules";

export const SHAPE_KINDS = ["plot", "road", "garden", "amenity", "other"] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number];

export const FACINGS = ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const;
export type Facing = (typeof FACINGS)[number];

/** As printed on the plan: 45, A-12, 12 B. Stored as typed, trimmed. */
export const PLOT_NUMBER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 /-]{0,19}$/;

/** Bounds that keep every value inside its plot column (spec 0003's decimals). */
export const MAX_SIDE_FT = 10_000;
export const MAX_AREA_SQFT = 100_000_000;
export const MAX_ROAD_WIDTH_M = 999;
export const MAX_TAGS = 20;
export const TAG_MAX = 40;

const coordinate = z.number().finite();
export const pointSchema = z.tuple([coordinate, coordinate]);
export type Pt = z.infer<typeof pointSchema>;

const positive = (max: number) => z.number().finite().positive().max(max);

export const plotDetailsSchema = z.object({
  plotId: z.uuid().nullable(),
  number: z.string().trim().regex(PLOT_NUMBER_PATTERN).nullable(),
  widthFt: positive(MAX_SIDE_FT).nullable(),
  depthFt: positive(MAX_SIDE_FT).nullable(),
  areaSqft: positive(MAX_AREA_SQFT).nullable(),
  /** Which area wins: width × depth, or the area typed for an odd shape (AC-7). */
  areaSource: z.enum(["dims", "typed"]),
  facing: z.enum(FACINGS).nullable(),
  isCorner: z.boolean(),
  roadWidthM: positive(MAX_ROAD_WIDTH_M).nullable(),
  gardenFacing: z.boolean(),
  mainRoad: z.boolean(),
  tags: z.array(z.string().trim().min(1).max(TAG_MAX)).max(MAX_TAGS),
});
export type PlotDetails = z.infer<typeof plotDetailsSchema>;

export const shapeSchema = z
  .object({
    /** Made in the browser, stable across saves. */
    id: z.uuid(),
    kind: z.enum(SHAPE_KINDS),
    points: z.array(pointSchema).min(3).max(MAX_POINTS),
    origin: z.enum(["drawn", "detected"]),
    needsReview: z.boolean(),
    label: z.string().trim().min(1).max(LABEL_MAX).nullable(),
    plot: plotDetailsSchema.nullable(),
  })
  .refine((shape) => (shape.kind === "plot") === (shape.plot !== null), {
    message: "A plot shape carries plot details, and only a plot shape does.",
    path: ["plot"],
  })
  .refine((shape) => shape.kind !== "plot" || shape.label === null, {
    message: "A plot shows its number, not a label.",
    path: ["label"],
  });
export type Shape = z.infer<typeof shapeSchema>;
export type PlotShape = Shape & { kind: "plot"; plot: PlotDetails };

export const labelSchema = z.object({
  id: z.uuid(),
  text: z.string().trim().min(1).max(LABEL_MAX),
  at: pointSchema,
  sizePx: positive(2000),
  rotationDeg: z.number().finite().min(-360).max(360),
});
export type Label = z.infer<typeof labelSchema>;

export const scaleLineSchema = z
  .object({
    a: pointSchema,
    b: pointSchema,
    lengthFt: positive(100_000),
    /** True for a scale found on the plan (spec 0008, AC-5) until the admin confirms it or draws one. */
    needsReview: z.boolean(),
  })
  .refine((line) => line.a[0] !== line.b[0] || line.a[1] !== line.b[1], {
    message: "The scale line needs two different points.",
  });
export type ScaleLine = z.infer<typeof scaleLineSchema>;

/** One row of the plan's own area table (spec 0008); linked to a plot only by normalized number, on read. */
export const planRowSchema = z.object({
  /** Stable across saves. */
  id: z.uuid(),
  /** As printed in the table. */
  number: z.string().trim().regex(PLOT_NUMBER_PATTERN),
  areaSqft: positive(MAX_AREA_SQFT).nullable(),
  /** The row's number and area cells on the plan picture, in background pixels; null when typed or pasted. */
  box: z.tuple([coordinate, coordinate, z.number().finite().positive(), z.number().finite().positive()]).nullable(),
});
export type PlanRow = z.infer<typeof planRowSchema>;

export const summaryRowSchema = z.object({
  count: z.number().int().min(1).max(MAX_PLOTS),
  widthFt: positive(MAX_SIDE_FT),
  depthFt: positive(MAX_SIDE_FT),
});
export type SummaryRow = z.infer<typeof summaryRowSchema>;

export const mapDocSchema = z
  .object({
    schema: z.literal(2),
    shapes: z.array(shapeSchema).max(MAX_SHAPES),
    labels: z.array(labelSchema).max(MAX_LABELS),
    scaleLine: scaleLineSchema.nullable(),
    northDeg: z.number().finite().min(0).lt(360).nullable(),
    summary: z.array(summaryRowSchema).max(MAX_SUMMARY_ROWS),
    expectedRanges: z.array(z.string().trim().min(1).max(50)).max(MAX_EXPECTED_RANGES),
    planTable: z.array(planRowSchema).max(MAX_PLAN_ROWS),
  })
  .refine((doc) => doc.shapes.filter((shape) => shape.kind === "plot").length <= MAX_PLOTS, {
    message: `A map holds at most ${MAX_PLOTS} plots.`,
    path: ["shapes"],
  })
  .refine((doc) => new Set(doc.shapes.map((shape) => shape.id)).size === doc.shapes.length, {
    message: "Every shape needs its own id.",
    path: ["shapes"],
  })
  .refine((doc) => new Set(doc.planTable.map((row) => row.id)).size === doc.planTable.length, {
    message: "Every plan table row needs its own id.",
    path: ["planTable"],
  });
export type MapDoc = z.infer<typeof mapDocSchema>;

export const EMPTY_DOC: MapDoc = {
  schema: 2,
  shapes: [],
  labels: [],
  scaleLine: null,
  northDeg: null,
  summary: [],
  expectedRanges: [],
  planTable: [],
};

/**
 * Spec 0008, AC-20: a document saved in the schema 1 format (before the plan table) reads as schema 2,
 * with an empty plan table and its scale already reviewed. Anything else passes through for the schema
 * to judge; the input is never mutated.
 */
function upgradeMapDoc(input: unknown): unknown {
  if (typeof input !== "object" || input === null || !("schema" in input) || input.schema !== 1) return input;
  const scaleLine = "scaleLine" in input ? input.scaleLine : null;
  return {
    ...input,
    schema: 2,
    planTable: [],
    scaleLine: typeof scaleLine === "object" && scaleLine !== null ? { ...scaleLine, needsReview: false } : scaleLine,
  };
}

/** A new plot's details: no link, number, or size yet, every flag off. */
export function emptyPlotDetails(): PlotDetails {
  return {
    plotId: null,
    number: null,
    widthFt: null,
    depthFt: null,
    areaSqft: null,
    areaSource: "dims",
    facing: null,
    isCorner: false,
    roadWidthM: null,
    gardenFacing: false,
    mainRoad: false,
    tags: [],
  };
}

export function isPlotShape(shape: Shape): shape is PlotShape {
  return shape.kind === "plot" && shape.plot !== null;
}

export type Canvas = { width: number; height: number };

export type DocProblem =
  { kind: "too_large"; bytes: number } | { kind: "invalid"; issues: { path: string; message: string }[] };

/**
 * Validates a draft document before it is stored or used (spec 0007, Security model): the schema, its caps,
 * every point and plan table box inside the canvas, and the 2 MB limit on the serialized document. A schema 1
 * document is upgraded to schema 2 first (spec 0008, AC-20), so every reader (server, publish, the checks
 * Web Worker, the browser backup restore) sees one format.
 */
export function parseMapDoc(
  input: unknown,
  canvas: Canvas,
): { ok: true; doc: MapDoc } | { ok: false; problem: DocProblem } {
  const upgraded = upgradeMapDoc(input);
  const bytes = new TextEncoder().encode(JSON.stringify(upgraded ?? null)).length;
  if (bytes > MAX_DOC_BYTES) return { ok: false, problem: { kind: "too_large", bytes } };

  const parsed = mapDocSchema.safeParse(upgraded);
  if (!parsed.success) {
    return {
      ok: false,
      problem: {
        kind: "invalid",
        issues: parsed.error.issues
          .slice(0, 20)
          .map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      },
    };
  }

  const inside = ([x, y]: Pt) => x >= 0 && y >= 0 && x <= canvas.width && y <= canvas.height;
  const outside: { path: string; message: string }[] = [];
  parsed.data.shapes.forEach((shape, index) => {
    if (!shape.points.every(inside))
      outside.push({ path: `shapes.${index}.points`, message: "A point lies outside the plan." });
  });
  parsed.data.labels.forEach((label, index) => {
    if (!inside(label.at)) outside.push({ path: `labels.${index}.at`, message: "A label lies outside the plan." });
  });
  const line = parsed.data.scaleLine;
  if (line && !(inside(line.a) && inside(line.b)))
    outside.push({ path: "scaleLine", message: "The scale line lies outside the plan." });
  parsed.data.planTable.forEach((row, index) => {
    if (row.box && !(inside([row.box[0], row.box[1]]) && inside([row.box[0] + row.box[2], row.box[1] + row.box[3]]))) {
      outside.push({ path: `planTable.${index}.box`, message: "A table row's box lies outside the plan." });
    }
  });
  if (outside.length > 0) return { ok: false, problem: { kind: "invalid", issues: outside.slice(0, 20) } };

  return { ok: true, doc: parsed.data };
}
