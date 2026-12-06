import { describe, expect, it } from "vitest";

import type { Pt } from "./doc";
import {
  bearing,
  clampShift,
  measureOutline,
  mergeOutlines,
  overlapArea,
  polygonArea,
  rectangle,
  selfCrosses,
  longSideOf,
  smallestRectangle,
  splitByLine,
  splitIntoParts,
} from "./geometry";

// Spec 0007's geometry (AC-5, AC-7, AC-11): pure functions over background pixels, y pointing down.

const turn = (points: Pt[], degrees: number, [cx, cy]: Pt = [500, 500]): Pt[] => {
  const angle = (degrees * Math.PI) / 180;
  return points.map(([x, y]) => [
    x * Math.cos(angle) - y * Math.sin(angle) + cx,
    x * Math.sin(angle) + y * Math.cos(angle) + cy,
  ]);
};

describe("splitIntoParts (AC-5)", () => {
  it("cuts a 12 × 400 block into ten 12 × 40 plots along its longer sides", () => {
    const result = splitIntoParts(rectangle([100, 100], [112, 500]), 10);
    if (!result.ok) throw new Error(result.reason);

    expect(result.pieces).toHaveLength(10);
    for (const piece of result.pieces)
      expect(measureOutline(piece, 1)).toEqual({ widthFt: 12, depthFt: 40, areaSqft: 480 });
    // The block's own corners stay exactly where they were, so neighbours still share them.
    expect(result.pieces[0]).toEqual(
      expect.arrayContaining([
        [112, 100],
        [100, 100],
      ]),
    );
    expect(result.pieces[9]).toEqual(
      expect.arrayContaining([
        [112, 500],
        [100, 500],
      ]),
    );
  });

  it("refuses a shape that is not four sided, and a count outside 2 to 100", () => {
    expect(
      splitIntoParts(
        [
          [0, 0],
          [10, 0],
          [5, 10],
        ],
        2,
      ),
    ).toEqual({ ok: false, reason: "not_four_sided" });
    expect(splitIntoParts(rectangle([0, 0], [10, 10]), 1)).toEqual({ ok: false, reason: "split_count" });
    expect(splitIntoParts(rectangle([0, 0], [10, 10]), 101)).toEqual({ ok: false, reason: "split_count" });
  });

  it("treats a straight extra corner as no corner", () => {
    expect(
      splitIntoParts(
        [
          [0, 0],
          [5, 0],
          [10, 0],
          [10, 10],
          [0, 10],
        ],
        2,
      ).ok,
    ).toBe(true);
  });
});

describe("splitByLine (AC-5)", () => {
  it("gives pieces whose areas add up to the original within 0.1%", () => {
    const result = splitByLine(rectangle([0, 0], [100, 60]), [30, -10], [70, 70]);
    if (!result.ok) throw new Error(result.reason);
    const total = result.pieces.reduce((sum, piece) => sum + polygonArea(piece), 0);

    expect(result.pieces).toHaveLength(2);
    expect(Math.abs(total - 6000) / 6000).toBeLessThan(0.001);
  });

  it("refuses a line that does not reach the shape", () => {
    expect(splitByLine(rectangle([0, 0], [100, 60]), [200, 0], [200, 50])).toEqual({ ok: false, reason: "not_across" });
  });
});

describe("mergeOutlines (AC-5)", () => {
  it("joins touching shapes into one outline without the corners on the shared edge", () => {
    expect(mergeOutlines([rectangle([0, 0], [10, 10]), rectangle([10, 0], [20, 10])])).toEqual({
      ok: true,
      points: [
        [0, 0],
        [20, 0],
        [20, 10],
        [0, 10],
      ],
    });
  });

  it("refuses shapes apart, touching only at a corner, or leaving a hole", () => {
    expect(mergeOutlines([rectangle([0, 0], [10, 10]), rectangle([11, 0], [20, 10])])).toMatchObject({
      ok: false,
      reason: "apart",
    });
    expect(mergeOutlines([rectangle([0, 0], [10, 10]), rectangle([10, 10], [20, 20])])).toMatchObject({
      ok: false,
      reason: "apart",
    });
    const ring = [
      rectangle([0, 0], [30, 10]),
      rectangle([0, 20], [30, 30]),
      rectangle([0, 10], [10, 20]),
      rectangle([20, 10], [30, 20]),
    ];
    expect(mergeOutlines(ring)).toMatchObject({ ok: false, reason: "hole" });
  });
});

describe("measuring (AC-7)", () => {
  it("measures a turned plot the same as a straight one, width the shorter side, rounded to 0.5 ft", () => {
    const straight = rectangle([0, 0], [30.2, 50.1]);
    expect(measureOutline(turn(straight, 30), 1)).toEqual({ widthFt: 30, depthFt: 50, areaSqft: 1513.02 });
    expect(smallestRectangle(turn(straight, 30)).width).toBeCloseTo(30.2, 6);
  });

  it("measures nothing without a scale", () => {
    expect(measureOutline(rectangle([0, 0], [10, 10]), null)).toBeNull();
  });
});

describe("longSideOf (spec 0009, area names)", () => {
  it("points along a turned rectangle's long side", () => {
    // 40 wide and 400 long, turned 30 degrees: the long side runs at 30 + 90 degrees, either way along it.
    const [ux, uy] = longSideOf(turn(rectangle([0, 0], [40, 400]), 30));
    expect(Math.abs(ux * Math.cos((120 * Math.PI) / 180) + uy * Math.sin((120 * Math.PI) / 180))).toBeCloseTo(1, 9);
  });

  it("keeps the first edge found for a square", () => {
    expect(longSideOf(rectangle([0, 0], [10, 10]))).toEqual([1, 0]);
  });

  it("gives (1, 0) for an outline with no area", () => {
    expect(
      longSideOf([
        [0, 0],
        [10, 10],
      ]),
    ).toEqual([1, 0]);
    expect(
      longSideOf([
        [0, 0],
        [5, 5],
        [10, 10],
      ]),
    ).toEqual([1, 0]);
  });
});

describe("overlapArea and selfCrosses (AC-11)", () => {
  it("finds the shared area of two plots, and none for plots sharing only an edge", () => {
    expect(overlapArea(rectangle([0, 0], [10, 10]), rectangle([8, 0], [18, 10]))).toBeCloseTo(20, 6);
    expect(overlapArea(rectangle([0, 0], [10, 10]), rectangle([10, 0], [20, 10]))).toBeCloseTo(0, 6);
  });

  it("handles two outlines that both bend inward", () => {
    const ell: Pt[] = [
      [0, 0],
      [20, 0],
      [20, 5],
      [5, 5],
      [5, 20],
      [0, 20],
    ];
    expect(overlapArea(ell, ell)).toBeCloseTo(polygonArea(ell), 6);
  });

  it("finds a bow tie crossing itself, and a square not", () => {
    expect(
      selfCrosses([
        [0, 0],
        [10, 10],
        [10, 0],
        [0, 10],
      ]),
    ).toBe(true);
    expect(selfCrosses(rectangle([0, 0], [10, 10]))).toBe(false);
  });
});

describe("bearing and clampShift (AC-6, AC-4)", () => {
  it("reads north clockwise from the top of the plan", () => {
    expect([
      bearing([0, 0], [0, -10]),
      bearing([0, 0], [10, 0]),
      bearing([0, 0], [0, 10]),
      bearing([0, 0], [-10, 0]),
    ]).toEqual([0, 90, 180, 270]);
  });

  it("holds a move back at the plan's edge", () => {
    expect(clampShift([rectangle([90, 10], [100, 20])], 5, -15, { width: 100, height: 100 })).toEqual([0, -10]);
  });
});
