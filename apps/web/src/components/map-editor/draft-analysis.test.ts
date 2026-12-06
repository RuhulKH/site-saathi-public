import { EMPTY_DOC, emptyPlotDetails, type MapDoc, type Shape } from "@site-saathi/api/modules/maps/doc";
import { describe, expect, it } from "vitest";

import { analyseDraft } from "./draft-analysis";

// Spec 0008: the checks Web Worker (and its main thread fallback) works out the Checks tab and the Review tab
// from one document. 1 px is 1 ft, so a 12 x 40 plot measures 480 sq ft.

let next = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`;
const context = { canvas: { width: 1000, height: 800 }, plots: null };

function plot(number: string | null, x: number): Shape {
  return {
    id: uuid(),
    kind: "plot",
    points: [
      [x, 0],
      [x + 12, 0],
      [x + 12, 40],
      [x, 40],
    ],
    origin: "detected",
    needsReview: true,
    label: null,
    plot: { ...emptyPlotDetails(), number, widthFt: 12, depthFt: 40 },
  };
}

describe("analyseDraft", () => {
  // covers: AC-5, AC-11
  it("works out the checks and the review groups from the same document", () => {
    const one = plot("1", 0);
    const doc: MapDoc = {
      ...EMPTY_DOC,
      shapes: [one],
      scaleLine: { a: [0, 0], b: [10, 0], lengthFt: 10, needsReview: true },
      planTable: [{ id: uuid(), number: "1", areaSqft: 480, box: null }],
    };

    const { report, review } = analyseDraft(doc, context, null);

    expect(report.errors.map((issue) => issue.code)).toEqual(["scale_not_confirmed", "not_reviewed"]);
    expect(review).toEqual({ scaleNeedsConfirm: true, matched: [one.id], needsLook: [], areas: [] });
  });

  it("names the numbers of an area that held several, from the detection report", () => {
    const shared = plot(null, 0);
    const notes = { notes: [{ shapeId: shared.id, code: "several_numbers" as const, numbers: ["153", "6"] }] };

    const { review } = analyseDraft({ ...EMPTY_DOC, shapes: [shared] }, context, notes);

    expect(review.needsLook[0]!.reasons).toContainEqual({ code: "several_numbers", numbers: ["153", "6"] });
  });

  // covers: AC-20 (a document in the old format is read through the one parser, so it has a plan table and a reviewed scale)
  it("upgrades a schema 1 document before checking it", () => {
    const { planTable: _planTable, ...withoutTable } = EMPTY_DOC;
    const old = {
      ...withoutTable,
      schema: 1,
      shapes: [plot("1", 0)],
      scaleLine: { a: [0, 0], b: [10, 0], lengthFt: 10 },
    } as unknown as MapDoc;

    const { report, review } = analyseDraft(old, context, null);

    expect(report.errors.map((issue) => issue.code)).not.toContain("scale_not_confirmed");
    expect(report.warnings.map((issue) => issue.code)).toContain("summary_missing");
    expect(review.scaleNeedsConfirm).toBe(false);
  });

  it("still checks a document that does not parse, as it stands", () => {
    const outside = {
      ...plot("1", 0),
      points: [
        [990, 0],
        [1012, 0],
        [1012, 40],
        [990, 40],
      ],
    } as Shape;

    const { report } = analyseDraft({ ...EMPTY_DOC, shapes: [outside] }, context, null);

    expect(report.errors.map((issue) => issue.code)).toContain("not_reviewed");
  });
});
