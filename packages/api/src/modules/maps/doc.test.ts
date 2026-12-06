import { describe, expect, it } from "vitest";

import {
  EMPTY_DOC,
  emptyPlotDetails,
  parseMapDoc,
  type Label,
  type MapDoc,
  type PlanRow,
  type Pt,
  type Shape,
} from "./doc";
import { rectangle } from "./geometry";
import { MAX_DOC_BYTES, MAX_LABELS, MAX_PLAN_ROWS, MAX_POINTS, MAX_SHAPES } from "./rules";

// Spec 0007's draft caps (AC-24): what the server refuses before it stores a draft.

let next = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`;
const canvas = { width: 100_000, height: 100_000 };

const road = (points: Pt[]): Shape => ({
  id: uuid(),
  kind: "road",
  points,
  origin: "drawn",
  needsReview: false,
  label: null,
  plot: null,
});
const plot = (index: number): Shape => ({
  id: uuid(),
  kind: "plot",
  points: rectangle([index * 12, 0], [index * 12 + 12, 40]),
  origin: "drawn",
  needsReview: false,
  label: null,
  plot: { ...emptyPlotDetails(), number: String(index + 1), widthFt: 12, depthFt: 40 },
});
const label = (index: number): Label => ({
  id: uuid(),
  text: `Label ${index}`,
  at: [10, 10],
  sizePx: 24,
  rotationDeg: 0,
});
const square = (index: number) => road(rectangle([index * 10, 100], [index * 10 + 10, 110]));
/** A closed ring of `count` points around a centre. */
const ring = (count: number): Pt[] =>
  Array.from({ length: count }, (_, index) => {
    const turn = (2 * Math.PI * index) / count;
    return [50_000.123456 + 1000 * Math.cos(turn), 50_000.123456 + 1000 * Math.sin(turn)];
  });

const docOf = (extra: Partial<MapDoc>): MapDoc => ({ ...EMPTY_DOC, ...extra });
const issuePaths = (result: ReturnType<typeof parseMapDoc>) =>
  !result.ok && result.problem.kind === "invalid" ? result.problem.issues.map((issue) => issue.path) : [];

describe("parseMapDoc caps (AC-24)", () => {
  it("takes 2000 plots and 300 labels at once", () => {
    const result = parseMapDoc(
      docOf({
        shapes: Array.from({ length: 2000 }, (_, index) => plot(index)),
        labels: Array.from({ length: MAX_LABELS }, (_, index) => label(index)),
      }),
      canvas,
    );
    expect(result.ok).toBe(true);
  });

  it(`refuses more than ${MAX_SHAPES} shapes`, () => {
    const shapes = Array.from({ length: MAX_SHAPES + 1 }, (_, index) => square(index));
    expect(issuePaths(parseMapDoc(docOf({ shapes }), canvas))).toContain("shapes");
  });

  it(`refuses more than ${MAX_LABELS} labels`, () => {
    const labels = Array.from({ length: MAX_LABELS + 1 }, (_, index) => label(index));
    expect(issuePaths(parseMapDoc(docOf({ labels }), canvas))).toContain("labels");
  });

  it(`takes a shape of ${MAX_POINTS} points and refuses one of ${MAX_POINTS + 1}`, () => {
    expect(parseMapDoc(docOf({ shapes: [road(ring(MAX_POINTS))] }), canvas).ok).toBe(true);
    expect(issuePaths(parseMapDoc(docOf({ shapes: [road(ring(MAX_POINTS + 1))] }), canvas))).toEqual([
      "shapes.0.points",
    ]);
  });

  it("refuses a 3 MB document as too large, naming its size", () => {
    const shapes = Array.from({ length: 800 }, () => road(ring(MAX_POINTS)));
    const result = parseMapDoc(docOf({ shapes }), canvas);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problem.kind).toBe("too_large");
    expect(result.problem.kind === "too_large" && result.problem.bytes).toBeGreaterThan(MAX_DOC_BYTES);
  });
});

describe("document format 2 (spec 0008, AC-20)", () => {
  const row = (number: string, box: PlanRow["box"] = null): PlanRow => ({ id: uuid(), number, areaSqft: 752, box });

  it("reads a schema 1 document as schema 2, with an empty plan table and its scale already reviewed", () => {
    const { planTable: _planTable, ...withoutTable } = docOf({ shapes: [plot(0)] });
    const old = { ...withoutTable, schema: 1, scaleLine: { a: [0, 0], b: [40, 0], lengthFt: 12 } };
    const before = JSON.stringify(old);

    const result = parseMapDoc(old, canvas);

    expect(result.ok && result.doc).toMatchObject({
      schema: 2,
      planTable: [],
      scaleLine: { a: [0, 0], b: [40, 0], lengthFt: 12, needsReview: false },
      shapes: [{ kind: "plot" }],
    });
    expect(JSON.stringify(old)).toBe(before);
  });

  it("reads a schema 1 document with no scale", () => {
    const { planTable: _planTable, ...withoutTable } = EMPTY_DOC;
    expect(parseMapDoc({ ...withoutTable, schema: 1 }, canvas)).toMatchObject({
      ok: true,
      doc: { schema: 2, scaleLine: null },
    });
  });

  it("refuses a schema it does not know", () => {
    expect(issuePaths(parseMapDoc({ ...EMPTY_DOC, schema: 3 }, canvas))).toContain("schema");
  });

  it("keeps plan table rows and refuses a box outside the plan, a repeated row id, and a bad number", () => {
    expect(parseMapDoc(docOf({ planTable: [row("1", [10, 10, 40, 12]), row("A-2")] }), canvas).ok).toBe(true);
    expect(issuePaths(parseMapDoc(docOf({ planTable: [row("1", [99_990, 10, 40, 12])] }), canvas))).toEqual([
      "planTable.0.box",
    ]);
    const twin = row("1");
    expect(issuePaths(parseMapDoc(docOf({ planTable: [twin, { ...twin, number: "2" }] }), canvas))).toContain(
      "planTable",
    );
    expect(issuePaths(parseMapDoc(docOf({ planTable: [row("#1")] }), canvas))).toEqual(["planTable.0.number"]);
  });

  it(`refuses more than ${MAX_PLAN_ROWS} plan table rows`, () => {
    const planTable = Array.from({ length: MAX_PLAN_ROWS + 1 }, (_, index) => row(String(index + 1)));
    expect(issuePaths(parseMapDoc(docOf({ planTable }), canvas))).toContain("planTable");
  });
});
