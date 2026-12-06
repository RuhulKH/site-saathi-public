import { describe, expect, it } from "vitest";

import { EMPTY_DOC, type MapDoc, type PlanRow, type Pt, type Shape } from "./doc";
import { rectangle } from "./geometry";
import { reviewGroups, rowForShape, rowStates } from "./review";

// Spec 0008, AC-11 and AC-14: review groups and plan table row statuses. 1 px is 1 ft, so a 12 x 40 plot measures 480 sq ft.

let next = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`;
const at = (index: number): Pt[] => rectangle([index * 20, 0], [index * 20 + 12, 40]);

function plot(
  index: number,
  number: string | null,
  details: Partial<NonNullable<Shape["plot"]>> = {},
  needsReview = true,
): Shape {
  return {
    id: uuid(),
    kind: "plot",
    points: at(index),
    origin: "detected",
    needsReview,
    label: null,
    plot: {
      plotId: null,
      number,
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
      ...details,
    },
  };
}
const row = (number: string, areaSqft: number | null): PlanRow => ({ id: uuid(), number, areaSqft, box: null });
const docOf = (shapes: Shape[], planTable: PlanRow[] = [], extra: Partial<MapDoc> = {}): MapDoc => ({
  ...EMPTY_DOC,
  shapes,
  planTable,
  scaleLine: { a: [0, 0], b: [10, 0], lengthFt: 10, needsReview: false },
  ...extra,
});
const reasonsOf = (
  doc: MapDoc,
  id: string,
  notes: { shapeId: string; code: "several_numbers"; numbers: string[] }[] = [],
) =>
  reviewGroups(doc, { notes })
    .needsLook.find((item) => item.shapeId === id)
    ?.reasons.map((reason) => reason.code);

describe("reviewGroups with a plan table (AC-11)", () => {
  it("matches a plot whose one row's area is within 5% of its measured area", () => {
    const exact = plot(0, "1");
    const close = plot(1, "2");
    const far = plot(2, "3");
    const doc = docOf([exact, close, far], [row("1", 480), row("2", 500), row("3", 510)]);

    const groups = reviewGroups(doc, null);

    expect(groups.matched).toEqual([exact.id, close.id]);
    expect(groups.needsLook).toEqual([
      { shapeId: far.id, number: "3", reasons: [{ code: "area_differs", percent: 6 }] },
    ]);
  });

  it("says why every other plot needs a look", () => {
    const unlisted = plot(0, "4");
    const twoRows = plot(1, "5");
    const noArea = plot(2, "6");
    const twice = [plot(3, "7"), plot(4, "07")];
    const shared = plot(5, null);
    const blank = plot(6, null);
    const doc = docOf(
      [unlisted, twoRows, noArea, ...twice, shared, blank],
      [row("5", 480), row("5", 480), row("6", null), row("7", 480)],
    );
    const notes = [{ shapeId: shared.id, code: "several_numbers" as const, numbers: ["153", "6"] }];

    expect(reasonsOf(doc, unlisted.id)).toEqual(["no_row"]);
    expect(reasonsOf(doc, twoRows.id)).toEqual(["several_rows"]);
    expect(reasonsOf(doc, noArea.id)).toEqual(["row_no_area"]);
    expect(reasonsOf(doc, twice[0]!.id)).toEqual(["number_used_twice"]);
    expect(reasonsOf(doc, shared.id, notes)).toEqual(["no_number", "several_numbers"]);
    expect(reviewGroups(doc, { notes }).needsLook.find((item) => item.shapeId === shared.id)?.reasons[1]).toEqual({
      code: "several_numbers",
      numbers: ["153", "6"],
    });
    expect(reasonsOf(doc, blank.id)).toEqual(["no_number"]);
  });

  it("matches nothing until a scale is set, confirmed or not", () => {
    const one = plot(0, "1");
    expect(reasonsOf(docOf([one], [row("1", 480)], { scaleLine: null }), one.id)).toEqual(["no_scale"]);
    const found = docOf([one], [row("1", 480)], {
      scaleLine: { a: [0, 0], b: [10, 0], lengthFt: 10, needsReview: true },
    });
    expect(reviewGroups(found, null)).toMatchObject({ matched: [one.id], scaleNeedsConfirm: true });
  });

  it("orders items by number, unnumbered last, and leaves reviewed shapes out", () => {
    const shapes = [plot(0, null), plot(1, "10"), plot(2, "9"), plot(3, "2", {}, false)];
    const groups = reviewGroups(docOf(shapes, [row("1", 480)]), null);
    expect(groups.needsLook.map((item) => item.number)).toEqual(["9", "10", null]);
  });

  it("groups roads and other shapes needing review apart from plots", () => {
    const road: Shape = {
      id: uuid(),
      kind: "road",
      points: at(9),
      origin: "detected",
      needsReview: true,
      label: "9 M WIDE ROAD",
      plot: null,
    };
    expect(reviewGroups(docOf([road]), null)).toMatchObject({ areas: [road.id], matched: [], needsLook: [] });
  });

  // covers: AC-11 (|row area − measured| ÷ measured ≤ MATCH_RATIO, so exactly 5% still matches)
  it("matches a row exactly 5% off the measured area, and not one just past it", () => {
    const edge = plot(0, "1");
    const past = plot(1, "2");
    const groups = reviewGroups(docOf([edge, past], [row("1", 504), row("2", 505)]), null);

    expect(groups.matched).toEqual([edge.id]);
    expect(groups.needsLook).toEqual([
      { shapeId: past.id, number: "2", reasons: [{ code: "area_differs", percent: 5 }] },
    ]);
  });

  // covers: AC-11 (several numbers come from the report note, shown only while the plot has no number)
  it("drops the several numbers reason once the admin gives the plot a number", () => {
    const named = plot(0, "153");
    const notes = [{ shapeId: named.id, code: "several_numbers" as const, numbers: ["153", "6"] }];

    expect(reviewGroups(docOf([named], [row("153", 480)]), { notes }).matched).toEqual([named.id]);
  });
});

describe("reviewGroups without a plan table (AC-11)", () => {
  it("compares width × depth with the measured area instead", () => {
    const agrees = plot(0, "1", { widthFt: 12, depthFt: 40 });
    const differs = plot(1, "2", { widthFt: 13, depthFt: 40 });
    const unsized = plot(2, "3");
    const groups = reviewGroups(docOf([agrees, differs, unsized]), null);

    expect(groups.matched).toEqual([agrees.id]);
    expect(groups.needsLook.map((item) => item.reasons)).toEqual([
      [{ code: "area_differs", percent: 8 }],
      [{ code: "no_size" }],
    ]);
  });

  it("waits only on the scale for a sized plot, and lists every reason for a bare one, in a fixed order", () => {
    const sized = plot(0, "1", { widthFt: 12, depthFt: 40 });
    const bare = plot(1, null);
    const doc = docOf([sized, bare], [], { scaleLine: null });

    expect(reasonsOf(doc, sized.id)).toEqual(["no_scale"]);
    expect(reasonsOf(doc, bare.id)).toEqual(["no_number", "no_size", "no_scale"]);
  });
});

describe("rowStates (AC-14)", () => {
  it("gives each row the first status that applies", () => {
    const one = plot(0, "1");
    const far = plot(1, "2");
    const twins = [plot(2, "3"), plot(3, "3")];
    const noArea = plot(4, "4");
    const rows = [
      row("1", 490),
      row("2", 600),
      row("3", 480),
      row("4", null),
      row("5", 480),
      row("6", 480),
      row("06", 480),
    ];
    const states = rowStates(docOf([one, far, ...twins, noArea], rows));

    expect(rows.map((planRow) => states.get(planRow.id)?.status)).toEqual([
      "matched",
      "area_differs",
      "duplicate",
      "no_area",
      "no_plot",
      "duplicate",
      "duplicate",
    ]);
    expect(states.get(rows[0]!.id)).toEqual({ status: "matched", shapeId: one.id, percent: 2 });
    expect(states.get(rows[1]!.id)).toEqual({ status: "area_differs", shapeId: far.id, percent: 25 });
  });

  it("does not check areas while no scale is set", () => {
    const rows = [row("1", 900)];
    expect(rowStates(docOf([plot(0, "1")], rows, { scaleLine: null })).get(rows[0]!.id)?.status).toBe("not_checked");
  });

  it("calls a row exactly 5% off its plot matched, as the Review tab does", () => {
    const one = plot(0, "1");
    const rows = [row("1", 504)];
    expect(rowStates(docOf([one], rows)).get(rows[0]!.id)).toEqual({ status: "matched", shapeId: one.id, percent: 5 });
  });
});

describe("rowForShape (AC-14)", () => {
  it("finds the first row sharing a plot's normalized number", () => {
    const shape = plot(0, "01");
    const rows = [row("2", 480), row("1", 480), row("1", 500)];
    expect(rowForShape(docOf([shape], rows), shape.id)).toBe(rows[1]);
    expect(rowForShape(docOf([plot(1, null)], rows), "missing")).toBeNull();
  });

  it("points nowhere for a road, an unnumbered plot, or a number the table does not list", () => {
    const road: Shape = {
      id: uuid(),
      kind: "road",
      points: at(0),
      origin: "detected",
      needsReview: true,
      label: null,
      plot: null,
    };
    const unnumbered = plot(1, null);
    const unlisted = plot(2, "9");
    const doc = docOf([road, unnumbered, unlisted], [row("1", 480)]);

    expect([road, unnumbered, unlisted].map((shape) => rowForShape(doc, shape.id))).toEqual([null, null, null]);
  });
});
