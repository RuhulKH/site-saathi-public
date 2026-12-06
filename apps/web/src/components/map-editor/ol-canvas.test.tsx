import { EMPTY_DOC, emptyPlotDetails, type Pt, type Shape } from "@site-saathi/api/modules/maps/doc";
import { render } from "@testing-library/react";
import type OlMap from "ol/Map.js";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OlCanvas, type CanvasControls } from "./ol-canvas";
import { createEditorStore, EditorStoreContext, type EditorStore } from "./store";

// Spec 0007, AC-4: a dragged corner ends under the pointer and snaps only to other shapes' corners and edges
// within 10 screen pixels; a corner shared by touching shapes moves in all of them; Alt plus click removes a
// corner. These drive OpenLayers' own pointer handling in jsdom: the map gets a size and a viewport box, the
// canvas a 2D context that draws nothing, and the view one plan pixel per screen pixel with the plan filling
// the 1000 × 800 viewport, so a point's screen position is its plan position.

// Styles play no part here, and Vite would run the app's PostCSS (Tailwind) pipeline on them.
vi.mock("ol/ol.css", () => ({}));
vi.mock("./map-editor.css", () => ({}));

const maps = vi.hoisted(() => [] as OlMap[]);
vi.mock("ol/Map.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ol/Map.js")>();
  class RecordedMap extends actual.default {
    constructor(...args: ConstructorParameters<typeof actual.default>) {
      super(...args);
      maps.push(this);
    }
  }
  return { default: RecordedMap };
});

const W = 1000;
const H = 800;

/** A 2D context that draws nothing: jsdom has none, and these tests read the document, never pixels. */
function blankContext(canvas: HTMLCanvasElement) {
  const assigned = new Map<PropertyKey, unknown>();
  const answers: Record<PropertyKey, unknown> = {
    canvas,
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    measureText: (text: string) => ({
      width: text.length * 7,
      actualBoundingBoxAscent: 7,
      actualBoundingBoxDescent: 2,
    }),
    getLineDash: () => [],
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    createPattern: () => ({}),
    isPointInPath: () => false,
  };
  return new Proxy(
    {},
    {
      get: (_, key) => (assigned.has(key) ? assigned.get(key) : key in answers ? answers[key] : () => undefined),
      set: (_, key, value) => {
        assigned.set(key, value);
        return true;
      },
    },
  );
}

class StillResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const plot = (id: string, points: Pt[]): Shape => ({
  id,
  kind: "plot",
  points,
  origin: "drawn",
  needsReview: false,
  label: null,
  plot: emptyPlotDetails(),
});

// Corners at least 40 px apart, away from the plan's edge.
const FIVE = plot("00000000-0000-4000-8000-000000000005", [
  [300, 200],
  [500, 150],
  [620, 300],
  [500, 450],
  [300, 420],
]);
// Two plots touching along x = 250, so the corners (250, 500) and (250, 650) are shared.
const LEFT = plot("00000000-0000-4000-8000-00000000000a", [
  [100, 500],
  [250, 500],
  [250, 650],
  [100, 650],
]);
const RIGHT = plot("00000000-0000-4000-8000-00000000000b", [
  [250, 500],
  [400, 500],
  [400, 650],
  [250, 650],
]);
const APART = plot("00000000-0000-4000-8000-00000000000c", [
  [700, 500],
  [850, 500],
  [850, 650],
  [700, 650],
]);

function setup(shapes: Shape[] = [FIVE, LEFT, RIGHT, APART]) {
  const store = createEditorStore({
    doc: { ...EMPTY_DOC, shapes },
    canvas: { width: W, height: H },
    revision: 0,
    readOnly: false,
  });
  render(
    <EditorStoreContext.Provider value={store}>
      <OlCanvas backgroundUrl="/files/plan" width={W} height={H} label="Plan" controls={createRef<CanvasControls>()} />
    </EditorStoreContext.Provider>,
  );
  const map = maps.at(-1);
  const viewport = map?.getViewport();
  if (!map || !viewport) throw new Error("OlCanvas made no map");
  viewport.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: W, height: H });
  map.setSize([W, H]);
  map.getView().setResolution(1);
  map.getView().setCenter([W / 2, H / 2]);
  map.renderSync();
  // That one frame gives OpenLayers the pixel transform its pointer handling needs; later frames would only
  // paint, through browser APIs jsdom lacks, so none is scheduled.
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  return { store, pointer: pointerOn(viewport) };
}

function pointerOn(viewport: HTMLElement) {
  const send = (type: string, [x, y]: Pt, init: PointerEventInit = {}) =>
    viewport.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        ...init,
      }),
    );
  const hover = (at: Pt) => {
    send("pointermove", [at[0] - 8, at[1]]);
    send("pointermove", at);
  };
  return {
    /** Rests on `from`, presses, moves there in `steps` equal moves, and lets go. */
    drag(from: Pt, to: Pt, steps: number) {
      hover(from);
      send("pointerdown", from, { button: 0, buttons: 1 });
      for (let i = 1; i <= steps; i++) {
        const at: Pt = [from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps];
        send("pointermove", at, { buttons: 1 });
      }
      send("pointerup", to, { button: 0, buttons: 0 });
    },
    /** Rests on `at` and clicks, then waits out the single click delay (OpenLayers waits 250 ms for a double click). */
    async click(at: Pt, init: PointerEventInit = {}) {
      hover(at);
      send("pointerdown", at, { button: 0, buttons: 1, ...init });
      send("pointerup", at, { button: 0, buttons: 0, ...init });
      await new Promise((resolve) => setTimeout(resolve, 300));
    },
  };
}

const pointsOf = (store: EditorStore, shape: Shape) =>
  store.getState().doc.shapes.find((candidate) => candidate.id === shape.id)!.points;
const near = (point: Pt | undefined, expected: Pt) =>
  point !== undefined && Math.abs(point[0] - expected[0]) < 0.01 && Math.abs(point[1] - expected[1]) < 0.01;

beforeEach(() => {
  maps.length = 0;
  vi.stubGlobal("ResizeObserver", StillResizeObserver);
  // OpenLayers checks fill styles with `instanceof` while it draws; jsdom defines neither class.
  vi.stubGlobal("CanvasPattern", class {});
  vi.stubGlobal("CanvasGradient", class {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return blankContext(this) as never;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("OlCanvas, dragging corners (AC-4)", () => {
  it("ends a corner dragged in small steps under the pointer", () => {
    const { store, pointer } = setup();

    // Ten moves of 3 px: before the fix, Snap pulled each one back onto the corner's own last position.
    pointer.drag([620, 300], [650, 300], 10);

    expect(pointsOf(store, FIVE)[2]).toEqual([650, 300]);
  });

  it("moves a shared corner in both plots and ends it under the pointer", () => {
    const { store, pointer } = setup();

    pointer.drag([250, 500], [250, 470], 12);

    expect(pointsOf(store, LEFT)[1]).toEqual([250, 470]);
    expect(pointsOf(store, RIGHT)[0]).toEqual([250, 470]);
  });

  it("leaves the other corners of the dragged plot where they were", () => {
    const { store, pointer } = setup();

    pointer.drag([620, 300], [650, 300], 10);

    expect(pointsOf(store, FIVE)).toEqual([
      [300, 200],
      [500, 150],
      [650, 300],
      [500, 450],
      [300, 420],
    ]);
  });

  it("snaps a dragged corner onto another plot's corner within 10 px", () => {
    const { store, pointer } = setup();

    pointer.drag([620, 300], [704, 503], 14);

    expect(pointsOf(store, FIVE)[2]).toEqual([700, 500]);
  });

  it("snaps to a plot where it now is, after that plot's own corner was dragged", () => {
    const { store, pointer } = setup();
    pointer.drag([700, 500], [720, 480], 6);

    pointer.drag([620, 300], [724, 484], 14);

    expect(pointsOf(store, FIVE)[2]).toEqual([720, 480]);
  });

  it("does not snap a corner dropped more than 10 px from any other shape", () => {
    const { store, pointer } = setup();

    pointer.drag([620, 300], [680, 470], 10);

    expect(pointsOf(store, FIVE)[2]).toEqual([680, 470]);
  });

  it("makes one drag one undo step", () => {
    const { store, pointer } = setup();
    pointer.drag([620, 300], [650, 300], 10);

    store.getState().undo();

    expect(pointsOf(store, FIVE)[2]).toEqual([620, 300]);
  });
});

describe("OlCanvas, Alt and click on a corner (AC-4)", () => {
  it("removes the corner clicked with Alt held", async () => {
    const { store, pointer } = setup();

    await pointer.click([500, 450], { altKey: true });

    const points = pointsOf(store, FIVE);
    expect(points).toHaveLength(4);
    expect(points.some((point) => near(point, [500, 450]))).toBe(false);
  });

  it("brings the removed corner back with one undo", async () => {
    const { store, pointer } = setup();
    await pointer.click([500, 450], { altKey: true });

    store.getState().undo();

    expect(pointsOf(store, FIVE)).toEqual(FIVE.points);
  });

  it("removes the clicked corner, not the one dragged just before", async () => {
    const { store, pointer } = setup();
    pointer.drag([620, 300], [650, 300], 10);

    await pointer.click([300, 420], { altKey: true });

    expect(pointsOf(store, FIVE)).toEqual([
      [300, 200],
      [500, 150],
      [650, 300],
      [500, 450],
    ]);
  });

  it("keeps all three corners of a triangle, the fewest a shape can have", async () => {
    const triangle = plot("00000000-0000-4000-8000-00000000000d", [
      [700, 150],
      [850, 150],
      [775, 260],
    ]);
    const { store, pointer } = setup([triangle]);

    await pointer.click([775, 260], { altKey: true });

    expect(pointsOf(store, triangle)).toEqual(triangle.points);
  });

  it("removes nothing on a click without Alt", async () => {
    const { store, pointer } = setup();

    await pointer.click([500, 450]);

    expect(pointsOf(store, FIVE)).toHaveLength(5);
  });

  it("removes nothing on Alt and Ctrl and click", async () => {
    const { store, pointer } = setup();

    await pointer.click([500, 450], { altKey: true, ctrlKey: true });

    expect(pointsOf(store, FIVE)).toHaveLength(5);
  });
});
