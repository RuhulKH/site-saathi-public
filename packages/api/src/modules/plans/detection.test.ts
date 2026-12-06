import { describe, expect, it } from "vitest";

import { MAX_AREA_SQFT, type Pt } from "../maps/doc";
import { MAX_PLAN_ROWS, MAX_PLOTS, MAX_POINTS, MAX_REPORT_NOTES, MAX_SHAPES } from "../maps/rules";
import {
  buildDetectedDoc,
  detectionReportSchema,
  failedDetection,
  sizeFromSides,
  type DetectResult,
} from "./detection";

// Spec 0008's draft builder (build step 2's thin thread: plots and their numbers) and the report it writes.

let next = 0;
const newId = () => `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`;
const canvas = { width: 1000, height: 800 };
const square = (x: number, y = 0, size = 10): Pt[] => [
  [x, y],
  [x + size, y],
  [x + size, y + size],
  [x, y + size],
];

function answer(extra: Partial<DetectResult> = {}): DetectResult {
  return {
    schema: 1,
    detector: "1",
    method: "vector",
    plots: [],
    areas: [],
    table: null,
    scale: null,
    stats: { numbersRead: 0, numbersUnplaced: [], dimsRead: 0, dimsUsed: 0, shapesDropped: 0, ms: 12 },
    ...extra,
  };
}

describe("buildDetectedDoc (AC-2, AC-3, AC-10)", () => {
  it("makes one reviewable plot shape per detected plot, carrying its single number", () => {
    const { doc, report } = buildDetectedDoc(
      answer({
        plots: [{ points: square(0), numbers: ["45"], sides: [] }],
        stats: { ...answer().stats, numbersRead: 1 },
      }),
      { canvas, newId },
    );

    expect(doc.schema).toBe(2);
    expect(doc.shapes).toHaveLength(1);
    expect(doc.shapes[0]).toMatchObject({
      kind: "plot",
      origin: "detected",
      needsReview: true,
      label: null,
      plot: {
        number: "45",
        plotId: null,
        widthFt: null,
        depthFt: null,
        areaSource: "dims",
        facing: null,
        isCorner: false,
        tags: [],
      },
    });
    expect(report).toMatchObject({
      outcome: "found",
      reason: null,
      method: "vector",
      counts: { plots: 1, numbered: 1, numbersRead: 1 },
    });
    expect(detectionReportSchema.safeParse(report).success).toBe(true);
  });

  it("leaves a plot with several numbers unnumbered and notes them, and counts a number failing the stored rule as unread", () => {
    const { doc, report } = buildDetectedDoc(
      answer({
        plots: [
          { points: square(0), numbers: ["63", "64"], sides: [] },
          { points: square(20), numbers: ["#7"], sides: [] },
        ],
      }),
      { canvas, newId },
    );

    expect(doc.shapes.map((shape) => shape.plot?.number)).toEqual([null, null]);
    expect(report.notes).toEqual([{ shapeId: doc.shapes[0]!.id, code: "several_numbers", numbers: ["63", "64"] }]);
    expect(report.counts).toMatchObject({ plots: 2, numbered: 0 });
  });

  it("rounds points to 0.1, clamps them to the canvas, and drops outlines that collapse or cross themselves", () => {
    const { doc, report } = buildDetectedDoc(
      answer({
        plots: [
          {
            points: [
              [990.04, 10],
              [1010, 10],
              [1010, 20.06],
              [990.04, 20.06],
            ],
            numbers: ["1"],
            sides: [],
          },
          {
            points: [
              [1200, 0],
              [1300, 0],
              [1300, 10],
              [1200, 10],
            ],
            numbers: ["2"],
            sides: [],
          },
          {
            points: [
              [0, 0],
              [10, 10],
              [10, 0],
              [0, 10],
            ],
            numbers: ["3"],
            sides: [],
          },
          {
            points: [
              [5, 5],
              [5, 5],
              [6, 6],
            ],
            numbers: ["4"],
            sides: [],
          },
        ],
        stats: { ...answer().stats, shapesDropped: 2 },
      }),
      { canvas, newId },
    );

    expect(doc.shapes.map((shape) => shape.points)).toEqual([
      [
        [990, 10],
        [1000, 10],
        [1000, 20.1],
        [990, 20.1],
      ],
    ]);
    expect(report.counts.shapesDropped).toBe(5);
  });

  it("carries roads, gardens, and amenities as reviewable labelled shapes", () => {
    const { doc, report } = buildDetectedDoc(
      answer({ areas: [{ kind: "road", points: square(0, 100, 50), label: "12.0 MT WIDE ROAD" }] }),
      { canvas, newId },
    );

    expect(doc.shapes).toMatchObject([
      { kind: "road", origin: "detected", needsReview: true, label: "12.0 MT WIDE ROAD", plot: null },
    ]);
    expect(report.counts).toMatchObject({ plots: 0, areas: 1 });
  });

  it("reports none, saying whether numbers were read at all, when nothing is found", () => {
    expect(buildDetectedDoc(answer(), { canvas, newId }).report).toMatchObject({
      outcome: "none",
      reason: "no_numbers",
    });
    const unplaced = answer({ stats: { ...answer().stats, numbersRead: 3, numbersUnplaced: ["1", "2", "3"] } });
    expect(buildDetectedDoc(unplaced, { canvas, newId }).report).toMatchObject({
      outcome: "none",
      reason: "no_areas",
      unplacedNumbers: ["1", "2", "3"],
    });
  });

  it(`fails with too_many_shapes past ${MAX_SHAPES} shapes, leaving an empty draft`, () => {
    const plots = Array.from({ length: MAX_SHAPES + 1 }, (_, index) => ({
      points: square((index % 90) * 11, Math.floor(index / 90) * 11),
      numbers: [],
      sides: [],
    }));
    const { doc, report } = buildDetectedDoc(answer({ plots }), { canvas, newId });

    expect(doc.shapes).toEqual([]);
    expect(report).toMatchObject({ outcome: "failed", reason: "too_many_shapes", counts: { plots: 0 } });
  });

  // covers: AC-9 (a result over the draft caps: 2000 plots)
  it(`fails with too_many_shapes past ${MAX_PLOTS} plots, even under the shape cap`, () => {
    const plots = Array.from({ length: MAX_PLOTS + 1 }, (_, index) => ({
      points: square((index % 90) * 11, Math.floor(index / 90) * 11),
      numbers: [],
      sides: [],
    }));

    expect(buildDetectedDoc(answer({ plots }), { canvas, newId }).report).toMatchObject({
      outcome: "failed",
      reason: "too_many_shapes",
    });
  });

  // covers: AC-9 (a result over the draft caps: 2 MB)
  it("fails with doc_too_large when what it found would not fit in 2 MB", () => {
    const wide = { width: 100_000, height: 100_000 };
    // 700 areas of 200 corners each come to about 2.6 MB, well under the shape cap.
    const ring = (index: number): Pt[] =>
      Array.from({ length: MAX_POINTS }, (_, corner) => {
        const turn = (2 * Math.PI * corner) / MAX_POINTS;
        return [
          10_000 + (index % 25) * 3000 + 1000 * Math.cos(turn),
          10_000 + Math.floor(index / 25) * 3000 + 1000 * Math.sin(turn),
        ];
      });
    const areas = Array.from({ length: 700 }, (_, index) => ({
      kind: "road" as const,
      points: ring(index),
      label: "9 M WIDE ROAD",
    }));

    const { doc, report } = buildDetectedDoc(answer({ areas }), { canvas: wide, newId });

    expect(doc.shapes).toEqual([]);
    expect(report).toMatchObject({ outcome: "failed", reason: "doc_too_large" });
  });

  it(`keeps at most ${MAX_REPORT_NOTES} unplaced numbers in the report`, () => {
    const numbersUnplaced = Array.from({ length: MAX_REPORT_NOTES + 100 }, (_, index) => String(index + 1));
    const { report } = buildDetectedDoc(
      answer({ stats: { ...answer().stats, numbersRead: numbersUnplaced.length, numbersUnplaced } }),
      { canvas, newId },
    );

    expect(report.unplacedNumbers).toEqual(numbersUnplaced.slice(0, MAX_REPORT_NOTES));
    expect(detectionReportSchema.safeParse(report).success).toBe(true);
  });

  it("gives an area with a blank label no label", () => {
    const { doc } = buildDetectedDoc(
      answer({ areas: [{ kind: "garden", points: square(0, 100, 50), label: "   " }] }),
      { canvas, newId },
    );
    expect(doc.shapes[0]).toMatchObject({ kind: "garden", label: null });
  });
});

describe("sizeFromSides (AC-4)", () => {
  // A 140 x 360 px plot: edges 0 and 2 are the short pair, 1 and 3 the long pair.
  const plot: Pt[] = [
    [0, 0],
    [140, 0],
    [140, 360],
    [0, 360],
  ];

  it("takes width from the shorter pair and depth from the longer, as means to 2 decimals", () => {
    expect(
      sizeFromSides(plot, [
        { edge: 0, lengthFt: 14 },
        { edge: 2, lengthFt: 14.5 },
        { edge: 3, lengthFt: 36 },
      ]),
    ).toEqual({ widthFt: 14.25, depthFt: 36 });
    const turned: Pt[] = [
      [0, 0],
      [360, 0],
      [360, 140],
      [0, 140],
    ];
    expect(
      sizeFromSides(turned, [
        { edge: 0, lengthFt: 36 },
        { edge: 1, lengthFt: 14 },
      ]),
    ).toEqual({ widthFt: 14, depthFt: 36 });
  });

  it("on a tie, the pair holding edge 0 gives the width", () => {
    const square: Pt[] = [
      [0, 0],
      [100, 0],
      [100, 100],
      [0, 100],
    ];
    expect(
      sizeFromSides(square, [
        { edge: 1, lengthFt: 21 },
        { edge: 2, lengthFt: 20 },
      ]),
    ).toEqual({ widthFt: 20, depthFt: 21 });
  });

  it("leaves both empty when a pair has no printed length, or the plot has other than four sides", () => {
    expect(
      sizeFromSides(plot, [
        { edge: 0, lengthFt: 14 },
        { edge: 2, lengthFt: 14 },
      ]),
    ).toEqual({ widthFt: null, depthFt: null });
    const five: Pt[] = [
      [0, 0],
      [140, 0],
      [140, 360],
      [70, 380],
      [0, 360],
    ];
    expect(
      sizeFromSides(five, [
        { edge: 0, lengthFt: 14 },
        { edge: 1, lengthFt: 36 },
      ]),
    ).toEqual({ widthFt: null, depthFt: null });
  });
});

describe("buildDetectedDoc with sizes, a plan table, and a scale (AC-4, AC-5, AC-7, AC-8)", () => {
  const plotAt = (x: number, numbers: string[]) => ({
    points: [
      [x, 0],
      [x + 14, 0],
      [x + 14, 36],
      [x, 36],
    ] as Pt[],
    numbers,
    sides: [
      { edge: 0, lengthFt: 14 },
      { edge: 1, lengthFt: 36 },
    ],
  });
  const row = (
    number: string,
    areaSqft: number | null,
    y = 10,
  ): NonNullable<DetectResult["table"]>["rows"][number] => ({
    number,
    areaSqft,
    box: [900, y, 60, 8],
  });

  it("sizes plots from their printed sides and counts them as sized", () => {
    const { doc, report } = buildDetectedDoc(answer({ plots: [plotAt(0, ["5"])] }), { canvas, newId });

    expect(doc.shapes[0]!.plot).toMatchObject({ widthFt: 14, depthFt: 36, areaSqft: null, areaSource: "dims" });
    expect(report.counts.sized).toBe(1);
  });

  it("names a plot as its one matching table row prints it, with the row's area typed", () => {
    const table = { rows: [row("1", 752), row("2", null, 20), row("3", 504, 30), row("3", 510, 40)], dropped: 2 };
    const { doc, report } = buildDetectedDoc(
      answer({ plots: [plotAt(0, ["01"]), plotAt(20, ["2"]), plotAt(40, ["3"]), plotAt(60, ["7"])], table }),
      { canvas, newId },
    );

    expect(doc.shapes.map((shape) => [shape.plot?.number, shape.plot?.areaSqft, shape.plot?.areaSource])).toEqual([
      ["1", 752, "typed"],
      ["2", null, "dims"],
      ["3", null, "dims"],
      ["7", null, "dims"],
    ]);
    expect(doc.planTable).toEqual([
      { id: expect.any(String), number: "1", areaSqft: 752, box: [900, 10, 60, 8] },
      { id: expect.any(String), number: "2", areaSqft: null, box: [900, 20, 60, 8] },
      { id: expect.any(String), number: "3", areaSqft: 504, box: [900, 30, 60, 8] },
      { id: expect.any(String), number: "3", areaSqft: 510, box: [900, 40, 60, 8] },
    ]);
    expect(new Set(doc.planTable.map((planRow) => planRow.id)).size).toBe(4);
    expect(report.counts).toMatchObject({ tableRows: 4, tableRowsDropped: 2 });
  });

  it("drops rows whose number fails the stored rule, and clamps their boxes to the canvas", () => {
    const table = {
      rows: [row("#1", 10), { number: "9", areaSqft: 20, box: [980, 790, 60, 30] as [number, number, number, number] }],
      dropped: 0,
    };
    const { doc, report } = buildDetectedDoc(answer({ table }), { canvas, newId });

    expect(doc.planTable).toEqual([{ id: expect.any(String), number: "9", areaSqft: 20, box: [980, 790, 20, 10] }]);
    expect(report.counts).toMatchObject({ tableRows: 1, tableRowsDropped: 1 });
  });

  it("fills expected ranges from the table as runs per prefix, and leaves them empty past 50 ranges", () => {
    const numbers = ["1", "2", "3", "5", "A-1", "A-2", "4"];
    const { doc } = buildDetectedDoc(
      answer({ table: { rows: numbers.map((number) => row(number, 500)), dropped: 0 } }),
      { canvas, newId },
    );
    expect(doc.expectedRanges).toEqual(["1 to 5", "A-1 to A-2"]);

    const scattered = Array.from({ length: 51 }, (_, index) => row(String(index * 2 + 1), 500));
    expect(
      buildDetectedDoc(answer({ table: { rows: scattered, dropped: 0 } }), { canvas, newId }).doc.expectedRanges,
    ).toEqual([]);
  });

  it("keeps the drawing's numbers and no ranges without a table", () => {
    const { doc } = buildDetectedDoc(answer({ plots: [plotAt(0, ["01"])] }), { canvas, newId });
    expect(doc.shapes[0]!.plot).toMatchObject({ number: "01", areaSource: "dims" });
    expect(doc).toMatchObject({ planTable: [], expectedRanges: [] });
  });

  it("sets the scale found on the plan as needing review, and reports its votes", () => {
    const scale = { a: [10.04, 20] as Pt, b: [10.04, 380.06] as Pt, lengthFt: 36, votes: 412, agreeing: 405 };
    const { doc, report } = buildDetectedDoc(answer({ plots: [plotAt(0, ["5"])], scale }), { canvas, newId });

    expect(doc.scaleLine).toEqual({ a: [10, 20], b: [10, 380.1], lengthFt: 36, needsReview: true });
    expect(report.scale).toEqual({ votes: 412, agreeing: 405 });
  });

  it("sets no scale, and reports no votes, when its line collapses on the canvas edge or its length is out of bounds", () => {
    const offCanvas = { a: [1200, 900] as Pt, b: [1300, 950] as Pt, lengthFt: 36, votes: 9, agreeing: 9 };
    const tooLong = { a: [0, 0] as Pt, b: [10, 0] as Pt, lengthFt: 100_001, votes: 9, agreeing: 9 };

    for (const scale of [offCanvas, tooLong]) {
      const { doc, report } = buildDetectedDoc(answer({ plots: [plotAt(0, ["5"])], scale }), { canvas, newId });
      expect(doc.scaleLine).toBeNull();
      expect(report.scale).toBeNull();
    }
  });

  it(`keeps the first ${MAX_PLAN_ROWS} table rows and counts the rest as dropped`, () => {
    const rows = Array.from({ length: MAX_PLAN_ROWS + 1 }, (_, index) => row(String(index + 1), 500, index % 700));
    const { doc, report } = buildDetectedDoc(answer({ table: { rows, dropped: 0 } }), { canvas, newId });

    expect(doc.planTable).toHaveLength(MAX_PLAN_ROWS);
    expect(doc.planTable.at(-1)!.number).toBe(String(MAX_PLAN_ROWS));
    expect(report.counts).toMatchObject({ tableRows: MAX_PLAN_ROWS, tableRowsDropped: 1 });
  });

  it("keeps a row whose area is past the largest allowed, with no area", () => {
    const { doc } = buildDetectedDoc(answer({ table: { rows: [row("1", MAX_AREA_SQFT + 1)], dropped: 0 } }), {
      canvas,
      newId,
    });
    expect(doc.planTable).toEqual([{ id: expect.any(String), number: "1", areaSqft: null, box: [900, 10, 60, 8] }]);
  });
});

describe("failedDetection (AC-9)", () => {
  it("is an empty schema 2 draft with the reason and no counts", () => {
    const { doc, report } = failedDetection("timeout", { detector: "1", ms: 200_000 });

    expect(doc).toMatchObject({ schema: 2, shapes: [], planTable: [], scaleLine: null });
    expect(report).toMatchObject({
      outcome: "failed",
      reason: "timeout",
      method: null,
      ms: 200_000,
      counts: { plots: 0 },
    });
    expect(detectionReportSchema.safeParse(report).success).toBe(true);
  });
});
