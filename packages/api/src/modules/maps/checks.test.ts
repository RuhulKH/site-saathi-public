import { describe, expect, it } from "vitest";

import { runChecks, type CheckReport } from "./checks";
import { EMPTY_DOC, type MapDoc, type Pt, type Shape } from "./doc";
import { rectangle } from "./geometry";
import type { LivePlot } from "./linking";
import { countPlotWrites } from "./publish-plan";

// Spec 0007's checks (AC-11 to AC-14): what blocks publishing and what needs a reason. 1 px is 1 ft.

let next = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`;
const canvas = { width: 100_000, height: 100_000 };

function plot(points: Pt[], number: string | null, details: Partial<NonNullable<Shape["plot"]>> = {}): Shape {
  return {
    id: uuid(),
    kind: "plot",
    points,
    origin: "drawn",
    needsReview: false,
    label: null,
    plot: {
      plotId: null,
      number,
      widthFt: 12,
      depthFt: 40,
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
const docOf = (shapes: Shape[], extra: Partial<MapDoc> = {}): MapDoc => ({
  ...EMPTY_DOC,
  shapes,
  scaleLine: { a: [0, 0], b: [10, 0], lengthFt: 10, needsReview: false },
  ...extra,
});
const codes = (report: CheckReport, kind: "errors" | "warnings") => report[kind].map((issue) => issue.code);
const row = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    plot(rectangle([index * 12, 0], [index * 12 + 12, 40]), String(index + 1)),
  );

describe("the scale found on the plan (spec 0008, AC-5)", () => {
  it("blocks publishing until the scale is confirmed", () => {
    const found = docOf(row(2), { scaleLine: { a: [0, 0], b: [10, 0], lengthFt: 10, needsReview: true } });
    expect(runChecks(found, { canvas, plots: null }).errors).toEqual([
      { checkId: "scale_not_confirmed", code: "scale_not_confirmed", kind: "error", shapeIds: [], detail: {} },
    ]);
    expect(codes(runChecks(docOf(row(2)), { canvas, plots: null }), "errors")).toEqual([]);
  });
});

describe("with a plan table (spec 0008, AC-17)", () => {
  const tableRow = (number: string, areaSqft: number | null) => ({ id: uuid(), number, areaSqft, box: null });

  it("quiets the summary and missing number warnings, but keeps numbers outside the ranges", () => {
    const doc = docOf(row(3), {
      planTable: [tableRow("1", 480), tableRow("2", 480), tableRow("3", 480)],
      expectedRanges: ["1 to 2"],
    });
    const report = runChecks(doc, { canvas, plots: null });
    expect(report.errors).toEqual([]);
    expect(codes(report, "warnings")).toEqual(["outside_ranges"]);
  });

  it("blocks a number the table lists more than once", () => {
    const doc = docOf(row(2), { planTable: [tableRow("1", 480), tableRow("01", 480), tableRow("2", 480)] });
    const report = runChecks(doc, { canvas, plots: null });
    expect(report.errors).toEqual([
      {
        checkId: "table_duplicate_row:1",
        code: "table_duplicate_row",
        kind: "error",
        shapeIds: [doc.shapes[0]!.id],
        detail: { number: "1", count: 2 },
      },
    ]);
  });

  it("warns for an area off its row by more than 5% of the row, a row with no plot, and a numbered plot with no row", () => {
    const shapes = [...row(3), plot(rectangle([100, 0], [112, 40]), null)];
    const doc = docOf(shapes, { planTable: [tableRow("1", 455), tableRow("2", 470), tableRow("9", 480)] });
    const report = runChecks(doc, { canvas, plots: null });

    expect(report.warnings.map((issue) => issue.checkId)).toEqual([
      `table_area_mismatch:${shapes[0]!.id}`,
      `table_plot_unlisted:${shapes[2]!.id}`,
      "table_row_unmatched:9",
    ]);
    expect(report.warnings[0]!.detail).toEqual({ number: "1", area: 480, inTable: 455 });
  });

  // covers: AC-17 ("differs from its row's area by more than MATCH_RATIO, relative to the row's area")
  it("measures an area gap against the row's area, not the plot's", () => {
    // Both plots enter 480 sq ft. 23 is 5.03% of 457 but 4.79% of 480; 25 is 4.95% of 505 but 5.2% of 480.
    const doc = docOf(row(2), { planTable: [tableRow("1", 457), tableRow("2", 505)] });
    const report = runChecks(doc, { canvas, plots: null });

    expect(report.warnings.map((issue) => issue.checkId)).toEqual([`table_area_mismatch:${doc.shapes[0]!.id}`]);
  });

  it("compares no area for a plot whose number the table lists twice, since the repeated row already blocks", () => {
    const doc = docOf(row(1), { planTable: [tableRow("1", 300), tableRow("1", 900)] });
    const report = runChecks(doc, { canvas, plots: null });

    expect(codes(report, "errors")).toEqual(["table_duplicate_row"]);
    expect(report.warnings).toEqual([]);
  });

  it("keys a row with no plot by its normalized number and shows it as printed", () => {
    const report = runChecks(docOf(row(1), { planTable: [tableRow("1", 480), tableRow("07", 480)] }), {
      canvas,
      plots: null,
    });

    expect(report.warnings).toEqual([
      {
        checkId: "table_row_unmatched:7",
        code: "table_row_unmatched",
        kind: "warning",
        shapeIds: [],
        detail: { number: "07" },
      },
    ]);
  });

  it("compares a listed plot with its row instead of its drawing, and a row with no area with nothing", () => {
    // 12 x 40 typed, drawn 24 x 40: size_mismatch only for the plot the table does not list.
    const wide = (index: number, number: string) => plot(rectangle([index * 30, 0], [index * 30 + 24, 40]), number);
    const doc = docOf([wide(0, "1"), wide(1, "2"), wide(2, "3")], {
      planTable: [tableRow("1", 480), tableRow("2", null)],
    });
    const report = runChecks(doc, { canvas, plots: null });
    expect(report.warnings.map((issue) => issue.checkId)).toEqual([
      `size_mismatch:${doc.shapes[2]!.id}`,
      `table_plot_unlisted:${doc.shapes[2]!.id}`,
    ]);
  });
});

describe("errors (AC-11)", () => {
  it("passes a clean row with a matching summary and range", () => {
    const report = runChecks(
      docOf(row(4), { summary: [{ count: 4, widthFt: 40, depthFt: 12 }], expectedRanges: ["1 to 4"] }),
      { canvas, plots: null },
    );
    expect(report).toEqual({ errors: [], warnings: [] });
  });

  it("blocks duplicates, missing numbers and sizes, no scale, and a crossing outline", () => {
    const doc = docOf(
      [
        plot(rectangle([0, 0], [12, 40]), "7"),
        plot(rectangle([20, 0], [32, 40]), "07"),
        plot(
          [
            [50, 0],
            [60, 10],
            [60, 0],
            [50, 10],
          ],
          null,
          { widthFt: null },
        ),
      ],
      {
        scaleLine: null,
      },
    );
    expect(codes(runChecks(doc, { canvas, plots: null }), "errors").toSorted()).toEqual(
      ["bad_outline", "duplicate_number", "no_number", "no_scale", "no_size"].toSorted(),
    );
  });

  it("counts an overlap over 1 sq ft, but not plots that only share an edge", () => {
    const touching = docOf([plot(rectangle([0, 0], [12, 40]), "1"), plot(rectangle([12, 0], [24, 40]), "2")]);
    const overlapping = docOf([
      plot(rectangle([0, 0], [12, 40]), "1"),
      plot(rectangle([11, 0], [23, 2]), "2", { depthFt: 2 }),
    ]);
    expect(codes(runChecks(touching, { canvas, plots: null }), "errors")).toEqual([]);
    expect(runChecks(overlapping, { canvas, plots: null }).errors).toEqual([
      expect.objectContaining({ code: "overlap", detail: { first: "1", second: "2" } }),
    ]);
  });

  it("blocks a detected shape until it is reviewed", () => {
    const detected = { ...plot(rectangle([0, 0], [12, 40]), "1"), origin: "detected" as const, needsReview: true };
    expect(codes(runChecks(docOf([detected]), { canvas, plots: null }), "errors")).toContain("not_reviewed");
  });
});

describe("republish errors (AC-14)", () => {
  const live = (id: string, number: string, status: string): LivePlot => ({
    id,
    number,
    widthFt: 12,
    depthFt: 40,
    areaSqft: 480,
    facing: null,
    isCorner: false,
    roadWidthM: null,
    gardenFacing: false,
    mainRoad: false,
    tags: [],
    status,
  });

  it("refuses a Held plot's resize, a Booked plot's removal, and a Reserved plot's removal", () => {
    const held = uuid();
    const doc = docOf([plot(rectangle([0, 0], [12, 40]), "1", { plotId: held, depthFt: 45 })]);
    const plots = [
      live(held, "1", "held"),
      live(uuid(), "2", "booked"),
      live(uuid(), "3", "reserved"),
      live(uuid(), "4", "available"),
    ];
    expect(codes(runChecks(doc, { canvas, plots }), "errors").filter((code) => code.startsWith("plot_"))).toEqual([
      "plot_locked_changed",
      "plot_locked_removed",
      "plot_kept_removed",
    ]);
  });

  it("links by id before number, and names two shapes on one plot", () => {
    const id = uuid();
    const doc = docOf([
      plot(rectangle([0, 0], [12, 40]), "1", { plotId: id }),
      plot(rectangle([20, 0], [32, 40]), "1"),
    ]);
    expect(codes(runChecks(doc, { canvas, plots: [live(id, "1", "available")] }), "errors")).toContain(
      "duplicate_number",
    );
    const renumbered = docOf([
      plot(rectangle([0, 0], [12, 40]), "9", { plotId: id }),
      plot(rectangle([20, 0], [32, 40]), "1"),
    ]);
    expect(codes(runChecks(renumbered, { canvas, plots: [live(id, "1", "available")] }), "errors")).toEqual([]);
  });

  it("counts what a publish creates, changes, and removes", () => {
    const kept = uuid();
    const doc = docOf([
      plot(rectangle([0, 0], [12, 40]), "1", { plotId: kept, facing: "e" }),
      plot(rectangle([20, 0], [32, 40]), "2"),
    ]);
    expect(countPlotWrites(doc, [live(kept, "1", "available"), live(uuid(), "9", "available")])).toEqual({
      created: 1,
      updated: 1,
      removed: 1,
    });
  });
});

describe("warnings (AC-12)", () => {
  it("asks for a reason for gaps, a summary mismatch, and an area 6% off the drawing", () => {
    const shapes = [
      plot(rectangle([0, 0], [13, 48]), "1", { widthFt: 13, depthFt: 48 }),
      plot(rectangle([13, 0], [26, 48]), "2", { widthFt: 13, depthFt: 48 }),
      plot(rectangle([26, 0], [39, 48]), "4", { widthFt: 13, depthFt: 51 }),
    ];
    const report = runChecks(docOf(shapes, { summary: [{ count: 3, widthFt: 12, depthFt: 40 }] }), {
      canvas,
      plots: null,
    });

    expect(report.errors).toEqual([]);
    expect(report.warnings.map((issue) => issue.checkId.split(":")[0])).toEqual([
      "missing_numbers",
      "summary_mismatch",
      "summary_mismatch",
      "summary_mismatch",
      "size_mismatch",
    ]);
    expect(report.warnings[0]!.detail).toEqual({ numbers: "3", count: 1, rest: 0 });
    expect(report.warnings.find((issue) => issue.code === "size_mismatch")!.detail).toEqual({
      number: "4",
      area: 663,
      measured: 624,
    });
  });

  it("warns once when no summary table is entered", () => {
    expect(codes(runChecks(docOf(row(2)), { canvas, plots: null }), "warnings")).toEqual(["summary_missing"]);
  });

  it("checks 2000 plots in well under a second (AC-24)", () => {
    const grid = Array.from({ length: 2000 }, (_, index) => {
      const x = (index % 50) * 12;
      const y = Math.floor(index / 50) * 40;
      return plot(rectangle([x, y], [x + 12, y + 40]), String(index + 1));
    });
    const doc = docOf(grid, { summary: [{ count: 2000, widthFt: 12, depthFt: 40 }], expectedRanges: ["1 to 2000"] });
    const started = performance.now();
    const report = runChecks(doc, { canvas, plots: null });

    expect(report).toEqual({ errors: [], warnings: [] });
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
