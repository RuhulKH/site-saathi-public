import { render } from "@testing-library/react";
import { createRef, useImperativeHandle, useRef, type Ref } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Size } from "./map-geometry";
import { useMapZoom, type MapMover } from "./use-map-zoom";
import { MAX_ZOOM_FACTOR } from "./viewer-rules";

const CANVAS: Size = { width: 400, height: 200 };

/** The hook on a 400 by 200 map, handing out its mover through a ref, as `SiteMap` hands out its controls. */
function Harness({ mover }: { mover: Ref<MapMover> }) {
  const svg = useRef<SVGSVGElement>(null);
  const layer = useRef<SVGGElement>(null);
  const zoom = useMapZoom(svg, layer, CANVAS);
  useImperativeHandle(mover, () => zoom.mover);
  return (
    <svg ref={svg} viewBox="0 0 400 200">
      <g ref={layer} data-testid="layer" />
    </svg>
  );
}

function renderMap() {
  const mover = createRef<MapMover>();
  const { getByTestId } = render(<Harness mover={mover} />);
  return {
    mover: () => mover.current!,
    /** The scale the layer is drawn at right now. */
    scale: () =>
      Number(
        getByTestId("layer")
          .getAttribute("transform")
          ?.match(/scale\(([\d.]+)\)/)?.[1] ?? Number.NaN,
      ),
  };
}

/** Past the button zoom's 250 ms animation, and a 300 ms move's. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

afterEach(() => {
  vi.unstubAllGlobals();
});

// The animated path: jsdom has no matchMedia, so motion is not reduced unless a test says so.
describe("useMapZoom presses (spec 0009, AC-4)", () => {
  it("adds quick presses up, even three within one frame", async () => {
    const map = renderMap();

    for (let press = 0; press < 3; press += 1) map.mover().zoomBy(1.5);
    await settle();

    expect(map.scale()).toBeCloseTo(3.375);
  });

  it("stops at 12 times however many quick presses come", async () => {
    const map = renderMap();

    for (let press = 0; press < 10; press += 1) map.mover().zoomBy(1.5);
    await settle();

    expect(map.scale()).toBeCloseTo(MAX_ZOOM_FACTOR);
  });

  it("builds a press on the target of a running fly to or Fit", async () => {
    const map = renderMap();

    map.mover().moveTo({ k: 4, x: 0, y: 0 }, 300);
    map.mover().zoomBy(1.5);
    await settle();

    expect(map.scale()).toBeCloseTo(6);
  });

  it("starts a press from where the map is after the arrow keys move it", async () => {
    const map = renderMap();

    map.mover().zoomBy(1.5);
    // The keys interrupt the zoom before it moved, so the next press starts from Fit again.
    map.mover().panBy(0.1, 0);
    map.mover().zoomBy(1.5);
    await settle();

    expect(map.scale()).toBeCloseTo(1.5);
  });

  it("jumps at once under reduced motion, still 1.5 times per press", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
    const map = renderMap();

    map.mover().zoomBy(1.5);
    expect(map.scale()).toBeCloseTo(1.5);
    map.mover().zoomBy(1.5);
    expect(map.scale()).toBeCloseTo(2.25);
  });
});
