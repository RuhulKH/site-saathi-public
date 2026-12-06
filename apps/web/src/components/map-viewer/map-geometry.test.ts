import type { Pt } from "@site-saathi/api/modules/maps/doc";
import { containsPoint, segmentsMeet } from "@site-saathi/api/modules/maps/geometry";
import { describe, expect, it } from "vitest";

import {
  areaLabelsOf,
  FIT_VIEW,
  fitScaleOf,
  flyViewOf,
  labelShows,
  labelSizesOf,
  labelSpotOf,
  plotsInLoop,
  scaleBarOf,
  shapePath,
  typicalSize,
  zoomTarget,
  type AreaLabel,
} from "./map-geometry";
import { LABEL_MIN_PX, MAX_ZOOM_FACTOR } from "./viewer-rules";

describe("shapePath", () => {
  it("closes the outline with coordinates rounded to 1 decimal", () => {
    expect(
      shapePath([
        [10.04, 20],
        [40.06, 20],
        [40.06, 60.25],
      ]),
    ).toBe("M10 20 40.1 20 40.1 60.3Z");
  });
});

// A thin L whose corner average and box centre both land in its empty inside corner.
const bend: Pt[] = [
  [0, 0],
  [100, 0],
  [100, 10],
  [10, 10],
  [10, 100],
  [0, 100],
];

const square = (left: number, top: number, side: number): Pt[] => [
  [left, top],
  [left + side, top],
  [left + side, top + side],
  [left, top + side],
];

describe("labelSpotOf (spec 0009, Map view)", () => {
  it("centres a label on a rectangle", () => {
    const spot = labelSpotOf(
      [
        [0, 0],
        [100, 0],
        [100, 40],
        [0, 40],
      ],
      "12",
    );
    expect([spot.x, spot.y]).toEqual([50, 20]);
  });

  it("uses the box centre when the corner average falls outside the shape", () => {
    const spot = labelSpotOf(bend, "7");
    expect([spot.x, spot.y]).toEqual([50, 50]);
  });

  // The box rule caps an area's name when no plot number is drawn (areaLabelsOf).
  it("gives a shape's own box size: half its height, or its width on one line", () => {
    const wide: Pt[] = [
      [0, 0],
      [400, 0],
      [400, 40],
      [0, 40],
    ];
    const narrow: Pt[] = [
      [0, 0],
      [31, 0],
      [31, 200],
      [0, 200],
    ];
    // 40 / 2 = 20, under 400 / (0.62 × 4); and 31 / (0.62 × 5) = 10, under 200 / 2.
    expect(labelSpotOf(wide, "Road").size).toBe(20);
    expect(labelSpotOf(narrow, "A-120").size).toBe(10);
  });
});

describe("labelSizesOf (AC-3)", () => {
  // The spec's text box: 0.62 of the size per character wide (GLYPH_WIDTH), 0.75 of it tall (GLYPH_HEIGHT).
  const textBox = (points: readonly Pt[], text: string, size: number) => {
    const { x, y } = labelSpotOf(points, text);
    const halfWidth = (0.62 * text.length * size) / 2;
    const halfHeight = (0.75 * size) / 2;
    return { minX: x - halfWidth, minY: y - halfHeight, maxX: x + halfWidth, maxY: y + halfHeight };
  };

  it("keeps every number inside its plot along a tilted row, with no two touching", () => {
    // Seven plots 30 wide and 60 deep, side by side, the row turned 8 degrees like Zam Zam's rows.
    const turn = (8 * Math.PI) / 180;
    const tilt = ([x, y]: Pt): Pt => [
      200 + x * Math.cos(turn) - y * Math.sin(turn),
      100 + x * Math.sin(turn) + y * Math.cos(turn),
    ];
    const row = Array.from({ length: 7 }, (_, index) => ({
      plotId: `p${index}`,
      text: String(141 + index),
      points: square(index * 30, 0, 30)
        .map(([x, y]): Pt => [x, y === 30 ? 60 : y])
        .map(tilt),
    }));
    const sizes = labelSizesOf(row);
    const boxes = row.map((plot) => {
      const size = sizes.get(plot.plotId)!;
      // The old box rule gave about 20, which is wider than the plot.
      expect(size).toBeGreaterThan(10);
      expect(size).toBeLessThan(15);
      const box = textBox(plot.points, plot.text, size);
      const corners: Pt[] = [
        [box.minX, box.minY],
        [box.maxX, box.minY],
        [box.maxX, box.maxY],
        [box.minX, box.maxY],
      ];
      // The plots are convex, so a box with every corner inside lies wholly inside.
      expect(corners.every((corner) => containsPoint(plot.points, corner))).toBe(true);
      return box;
    });
    const touching = boxes.flatMap((box, index) =>
      boxes
        .slice(index + 1)
        .filter(
          (other) =>
            box.minX <= other.maxX && other.minX <= box.maxX && box.minY <= other.maxY && other.minY <= box.maxY,
        ),
    );
    expect(touching).toEqual([]);
  });

  it("caps a plot far larger than the rest at the median", () => {
    // A 30 px square fits "1" up to 40 px tall (30 / 0.75), and 0.8 of that is 32.
    const sizes = labelSizesOf([
      { plotId: "a", text: "1", points: square(0, 0, 30) },
      { plotId: "b", text: "2", points: square(40, 0, 30) },
      { plotId: "c", text: "3", points: square(80, 0, 30) },
      { plotId: "big", text: "4", points: square(0, 100, 300) },
    ]);
    expect([...sizes.values()]).toEqual([32, 32, 32, 32]);
  });

  it("shrinks a long number to fit a narrow plot's width", () => {
    // "A-120" is 0.62 × 5 = 3.1 sizes wide, so it fits a 31 px plot up to 10; 0.8 of that is 8.
    const sizes = labelSizesOf([
      { plotId: "a", text: "A-120", points: square(0, 0, 31).map(([x, y]): Pt => [x, y * 6]) },
    ]);
    expect(sizes.get("a")).toBe(8);
  });

  it("keeps a small plot's own smaller size instead of raising it to the median", () => {
    // A 10 px square fits "4" up to 13.3 px tall; 0.8 of that rounds to 10.7.
    const sizes = labelSizesOf([
      { plotId: "a", text: "1", points: square(0, 0, 30) },
      { plotId: "b", text: "2", points: square(40, 0, 30) },
      { plotId: "c", text: "3", points: square(80, 0, 30) },
      { plotId: "small", text: "4", points: square(120, 0, 10) },
    ]);
    expect(sizes.get("small")).toBe(10.7);
    expect(sizes.get("a")).toBe(32);
  });

  it("caps at the mean of the middle two sizes when the count is even", () => {
    // Fitted: 32 for the 30 px square, 42.7 for the 40 px one; the median is their mean, 37.3.
    const sizes = labelSizesOf([
      { plotId: "a", text: "1", points: square(0, 0, 30) },
      { plotId: "b", text: "2", points: square(40, 0, 40) },
    ]);
    expect([sizes.get("a"), sizes.get("b")]).toEqual([32, 37.3]);
  });

  it("gives a plot with no room at its label point the median", () => {
    const sizes = labelSizesOf([
      { plotId: "a", text: "1", points: square(0, 0, 30) },
      { plotId: "b", text: "2", points: square(40, 0, 30) },
      { plotId: "bend", text: "3", points: bend },
    ]);
    expect(sizes.get("bend")).toBe(32);
  });

  it("gives a plot whose room rounds to nothing the median, not an invisible number", () => {
    // A strip 0.12 tall: its label point (y 200.1) sits 0.02 from the top, so a box fits only at a size that rounds to 0.
    const sliver: Pt[] = [
      [0, 200],
      [100, 200],
      [100, 200.12],
      [0, 200.12],
    ];
    const sizes = labelSizesOf([
      { plotId: "a", text: "1", points: square(0, 0, 30) },
      { plotId: "b", text: "2", points: square(40, 0, 30) },
      { plotId: "sliver", text: "3", points: sliver },
    ]);
    expect(sizes.get("sliver")).toBe(32);
  });

  it("draws no numbers with no plots, or when no plot has room", () => {
    expect(labelSizesOf([]).size).toBe(0);
    expect(labelSizesOf([{ plotId: "bend", text: "3", points: bend }]).size).toBe(0);
  });
});

describe("areaLabelsOf (AC-3)", () => {
  // The drawn name's box: 0.62 of the size per character by 0.75 of it, turned by its angle about (x, y).
  const nameBox = (label: AreaLabel): Pt[] => {
    const turn = (label.angle * Math.PI) / 180;
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const [halfWidth, halfHeight] = [(0.62 * label.text.length * label.size) / 2, (0.75 * label.size) / 2];
    return (
      [
        [-halfWidth, -halfHeight],
        [halfWidth, -halfHeight],
        [halfWidth, halfHeight],
        [-halfWidth, halfHeight],
      ] as Pt[]
    ).map(([u, v]): Pt => [label.x + u * cos - v * sin, label.y + u * sin + v * cos]);
  };
  const crosses = (a: Pt[], b: Pt[]) =>
    a.some((corner, i) =>
      b.some((point, j) => segmentsMeet(corner, a[(i + 1) % a.length]!, point, b[(j + 1) % b.length]!)),
    );
  const liesInside = (outline: Pt[], box: Pt[]) =>
    box.every((corner) => containsPoint(outline, corner)) && !crosses(box, outline);
  const touches = (a: Pt[], b: Pt[]) =>
    a.some((corner) => containsPoint(b, corner)) || b.some((corner) => containsPoint(a, corner)) || crosses(a, b);
  const rect = (minX: number, minY: number, maxX: number, maxY: number): Pt[] => [
    [minX, minY],
    [maxX, minY],
    [maxX, maxY],
    [minX, maxY],
  ];
  /** A 400 by 40 strip turned `degrees` about its centre. */
  const strip = (degrees: number): Pt[] => {
    const turn = (degrees * Math.PI) / 180;
    return rect(-200, -20, 200, 20).map(([x, y]): Pt => [
      500 + x * Math.cos(turn) - y * Math.sin(turn),
      500 + x * Math.sin(turn) + y * Math.cos(turn),
    ]);
  };

  it("writes an upright road's name bottom to top, inside the road and clear of every plot number", () => {
    // A road 40 wide between two columns of plots, like Zam Zam's 6.00 MT road.
    const road = rect(100, 0, 140, 400);
    const plots = Array.from({ length: 16 }, (_, index) => {
      const [left, row] = [index < 8 ? 0 : 140, index % 8];
      return { plotId: `p${index}`, text: String(index + 1), points: rect(left, row * 50, left + 100, row * 50 + 50) };
    });
    const sizes = labelSizesOf(plots);

    const [name] = areaLabelsOf(
      [{ id: "road", kind: "road", points: road, text: "6.00 MT WIDE ROAD" }],
      Math.max(...sizes.values()),
    );

    expect(name!.angle).toBe(-90);
    expect(liesInside(road, nameBox(name!))).toBe(true);
    const numberBoxes = plots.map(({ plotId, points, text }) =>
      nameBox({ id: plotId, text, ...labelSpotOf(points, text), size: sizes.get(plotId)!, angle: 0 }),
    );
    expect(numberBoxes.filter((box) => touches(box, nameBox(name!)))).toEqual([]);
  });

  it("finds room in one arm when an L shaped road's label point has none", () => {
    const [name] = areaLabelsOf([{ id: "road", kind: "road", points: bend, text: "ROAD" }], 50);

    expect([name!.x, name!.y]).not.toEqual([50, 50]);
    expect(liesInside(bend, nameBox(name!))).toBe(true);
  });

  it("lays a garden's name flat, even along a long tilted garden", () => {
    const garden = strip(30);

    const [name] = areaLabelsOf([{ id: "garden", kind: "garden", points: garden, text: "GARDEN" }], 50);

    expect(name!.angle).toBe(0);
    expect(liesInside(garden, nameBox(name!))).toBe(true);
  });

  it("turns a road at 100 degrees to read at -80, never upside down", () => {
    const [name] = areaLabelsOf([{ id: "road", kind: "road", points: strip(100), text: "ROAD" }], 50);

    expect(name!.angle).toBe(-80);
  });

  it("moves a name from a cramped label point to a roomier spot", () => {
    // Two 100 px blocks joined by a 10 px neck: the centroid sits in the neck, where only a small name fits.
    const dumbbell: Pt[] = [
      [0, 0],
      [100, 0],
      [100, 45],
      [200, 45],
      [200, 0],
      [300, 0],
      [300, 100],
      [200, 100],
      [200, 55],
      [100, 55],
      [100, 100],
      [0, 100],
    ];
    expect(labelSpotOf(dumbbell, "PARK").x).toBe(150);

    const [name] = areaLabelsOf([{ id: "garden", kind: "garden", points: dumbbell, text: "PARK" }], 50);

    expect(name!.x < 100 || name!.x > 200).toBe(true);
    // Far larger than the 10 px neck allows (0.8 × 10 ÷ 0.75 = 10.7).
    expect(name!.size).toBeGreaterThan(20);
    expect(liesInside(dumbbell, nameBox(name!))).toBe(true);
  });

  it("fits a one letter name, whose box is narrower than it is tall", () => {
    const parking = rect(0, 0, 30, 30);

    const [name] = areaLabelsOf([{ id: "parking", kind: "amenity", points: parking, text: "P" }], 50);

    // 30 ÷ 0.75 = 40 tall at most, and 0.8 of that is 32.
    expect(name!.size).toBe(32);
    expect(liesInside(parking, nameBox(name!))).toBe(true);
  });

  it("gives no name to a shape too thin for any text", () => {
    expect(areaLabelsOf([{ id: "road", kind: "road", points: rect(0, 0, 400, 0.03), text: "ROAD" }], 50)).toEqual([]);
  });

  it("never grows a name past the plot numbers' size", () => {
    const [name] = areaLabelsOf([{ id: "garden", kind: "garden", points: rect(0, 0, 400, 200), text: "PARK" }], 20);

    expect(name!.size).toBe(20);
  });

  it("caps a name at its own box size when no plot number is drawn", () => {
    // Half of 40 is 20; the fit alone would allow 0.8 × 40 ÷ 0.75 = 42.7.
    const [name] = areaLabelsOf([{ id: "garden", kind: "garden", points: rect(0, 0, 400, 40), text: "PARK" }], null);

    expect(name!.size).toBe(20);
  });
});

describe("zoomTarget (AC-4)", () => {
  it("builds on where a running zoom is heading, so quick presses add up", () => {
    let pending: number | null = null;
    for (let press = 0; press < 3; press += 1) pending = zoomTarget({ pending, current: 1, factor: 1.5 });

    expect(pending).toBeCloseTo(3.375);
  });

  it("starts from the current scale when nothing is moving", () => {
    expect(zoomTarget({ pending: null, current: 2, factor: 1.5 })).toBe(3);
  });

  it("stays between Fit and 12 times", () => {
    expect(zoomTarget({ pending: 10, current: 1, factor: 1.5 })).toBe(MAX_ZOOM_FACTOR);
    expect(zoomTarget({ pending: 1.2, current: 1, factor: 1 / 1.5 })).toBe(1);
  });
});

describe("typicalSize", () => {
  it("takes the median plot number size", () => {
    expect(typicalSize([30, 10, 20])).toBe(20);
    expect(typicalSize([10, 20, 30, 40])).toBe(25);
    expect(typicalSize([])).toBeNull();
  });
});

describe("labelShows (AC-4)", () => {
  it("shows text only while it is at least 9 CSS px tall on screen", () => {
    expect(labelShows(30, LABEL_MIN_PX / 30)).toBe(true);
    expect(labelShows(30, (LABEL_MIN_PX - 0.1) / 30)).toBe(false);
  });
});

describe("fitScaleOf", () => {
  it("fits the whole canvas by its tighter side, as the meet viewBox does", () => {
    expect(fitScaleOf({ width: 400, height: 400 }, { width: 2000, height: 1000 })).toBe(0.2);
    expect(fitScaleOf({ width: 400, height: 100 }, { width: 2000, height: 1000 })).toBe(0.1);
  });
});

describe("flyViewOf (spec 0009, Pan and zoom)", () => {
  // A 1000 × 500 canvas in a 400 × 400 map: Fit is 0.4 px per background pixel, centred with 100 px above and below.
  const canvas = { width: 1000, height: 500 };
  const viewport = { width: 400, height: 400 };
  const box = { minX: 480, minY: 230, maxX: 520, maxY: 270 };
  const screenOf = (view: { k: number; x: number; y: number }, [x, y]: [number, number]) => {
    const fit = fitScaleOf(viewport, canvas);
    return [(view.x + view.k * x) * fit + (viewport.width - canvas.width * fit) / 2, (view.y + view.k * y) * fit + 100];
  };

  it("zooms until the plot's box fills 40% of the map's shorter side, and centres it", () => {
    const view = flyViewOf({ box, viewport, canvas, current: FIT_VIEW, phone: false });
    // 40 background pixels at 0.4 × k should fill 160 of the 400 px.
    expect(view.k).toBeCloseTo(10);
    expect(screenOf(view, [500, 250])).toEqual([200, 200]);
  });

  it("puts the plot in the upper 40% of the map on a phone, above the bottom sheet", () => {
    const view = flyViewOf({ box, viewport, canvas, current: FIT_VIEW, phone: true });
    expect(screenOf(view, [500, 250])[1]).toBeCloseTo(80);
  });

  it("never zooms out to fly, and never past the limit", () => {
    expect(flyViewOf({ box, viewport, canvas, current: { k: 11, x: 0, y: 0 }, phone: false }).k).toBe(11);
    const tiny = { minX: 500, minY: 250, maxX: 501, maxY: 251 };
    expect(flyViewOf({ box: tiny, viewport, canvas, current: FIT_VIEW, phone: false }).k).toBe(MAX_ZOOM_FACTOR);
  });

  it("only moves when asked not to zoom", () => {
    const view = flyViewOf({ box, viewport, canvas, current: { k: 2, x: 0, y: 0 }, phone: true, zoom: false });
    expect(view.k).toBe(2);
    expect(screenOf(view, [500, 250])[1]).toBeCloseTo(80);
  });
});

describe("scaleBarOf (AC-3)", () => {
  it("shows the longest step that fits in 120 px", () => {
    // 2 px per foot: 50 ft is 100 px, 100 ft would be 200.
    expect(scaleBarOf(1, 0.5)).toEqual({ feet: 50, px: 100 });
    expect(scaleBarOf(0.01, 0.5)).toEqual({ feet: 1000, px: 20 });
  });

  it("falls back to 10 ft when even that is longer than the bar", () => {
    expect(scaleBarOf(10, 0.5).feet).toBe(10);
  });
});

describe("plotsInLoop (spec 0015, AC-5)", () => {
  const spots = [
    { plotId: "a", x: 10, y: 10 },
    { plotId: "b", x: 50, y: 10 },
    { plotId: "c", x: 90, y: 90 },
  ];

  it("picks the plots whose label point lies inside a freehand loop, concave ones included", () => {
    // An L shaped loop around a and b, leaving c out.
    const loop: [number, number][] = [
      [0, 0],
      [60, 0],
      [60, 20],
      [20, 20],
      [20, 100],
      [0, 100],
    ];
    expect(plotsInLoop(spots, loop)).toEqual(["a", "b"]);
  });

  it("picks nothing from a loop of fewer than three points", () => {
    expect(
      plotsInLoop(spots, [
        [0, 0],
        [100, 100],
      ]),
    ).toEqual([]);
  });
});
