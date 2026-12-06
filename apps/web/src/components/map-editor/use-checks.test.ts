import type { CheckContext } from "@site-saathi/api/modules/maps/checks";
import { EMPTY_DOC, emptyPlotDetails, type MapDoc } from "@site-saathi/api/modules/maps/doc";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChecksRequest } from "./checks.worker";
import { analyseDraft, type DraftAnalysis } from "./draft-analysis";
import { CHECKS_DEBOUNCE_MS, useDraftAnalysis } from "./use-checks";

// Spec 0008, AC-11: the Review and Checks tabs update within 1 second of each change. The analysis runs in a Web
// Worker, which jsdom does not have: these tests drive a fake one, and the main thread fallback without it.

const context: CheckContext = { canvas: { width: 1000, height: 800 }, plots: null };
const empty: MapDoc = EMPTY_DOC;
const onePlot: MapDoc = {
  ...EMPTY_DOC,
  shapes: [
    {
      id: "00000000-0000-4000-8000-000000000001",
      kind: "plot",
      points: [
        [0, 0],
        [12, 0],
        [12, 40],
        [0, 40],
      ],
      origin: "detected",
      needsReview: true,
      label: null,
      plot: { ...emptyPlotDetails(), number: "1", widthFt: 12, depthFt: 40 },
    },
  ],
};
const errorsOf = (analysis: DraftAnalysis) => analysis.report.errors.map((issue) => issue.code);

/** Stands in for the checks Web Worker: keeps what it is sent, and answers only when a test says so. */
class FakeWorker {
  onmessage: ((event: { data: { id: number; analysis: DraftAnalysis } }) => void) | null = null;
  onerror: (() => void) | null = null;
  posted: ChecksRequest[] = [];
  terminated = false;
  postMessage(message: ChecksRequest) {
    this.posted.push(message);
  }
  terminate() {
    this.terminated = true;
  }
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useDraftAnalysis without a Web Worker", () => {
  beforeEach(() => {
    vi.stubGlobal("Worker", undefined);
  });

  it("answers at once on the first render", () => {
    const { result } = renderHook(() => useDraftAnalysis(onePlot, context, null));
    expect(errorsOf(result.current)).toContain("not_reviewed");
  });

  // covers: AC-11 (groups update within 1 second of each change)
  it(`runs again ${CHECKS_DEBOUNCE_MS} ms after the last of several quick changes`, () => {
    const { result, rerender } = renderHook(({ doc }) => useDraftAnalysis(doc, context, null), {
      initialProps: { doc: empty },
    });

    rerender({ doc: onePlot });
    act(() => vi.advanceTimersByTime(CHECKS_DEBOUNCE_MS - 100));
    rerender({ doc: { ...onePlot } });
    act(() => vi.advanceTimersByTime(CHECKS_DEBOUNCE_MS - 1));
    expect(errorsOf(result.current)).toContain("no_plots");

    act(() => vi.advanceTimersByTime(1));
    expect(errorsOf(result.current)).not.toContain("no_plots");
    expect(errorsOf(result.current)).toContain("not_reviewed");
    expect(CHECKS_DEBOUNCE_MS).toBeLessThan(1000);
  });
});

describe("useDraftAnalysis with a Web Worker", () => {
  let workers: FakeWorker[];

  beforeEach(() => {
    workers = [];
    vi.stubGlobal(
      "Worker",
      class extends FakeWorker {
        constructor() {
          super();
          workers.push(this);
        }
      },
    );
  });

  it("sends the document, the live plots, and the report notes, and keeps only the newest answer", () => {
    const notes = { notes: [] };
    const { result, rerender } = renderHook(({ doc }) => useDraftAnalysis(doc, context, notes), {
      initialProps: { doc: empty },
    });
    act(() => vi.advanceTimersByTime(CHECKS_DEBOUNCE_MS));
    rerender({ doc: onePlot });
    act(() => vi.advanceTimersByTime(CHECKS_DEBOUNCE_MS));
    const [worker] = workers;
    expect(worker!.posted).toEqual([
      { id: 1, doc: empty, context, notes },
      { id: 2, doc: onePlot, context, notes },
    ]);

    const stale = analyseDraft(empty, context, notes);
    const fresh = analyseDraft(onePlot, context, notes);
    act(() => worker!.onmessage!({ data: { id: 1, analysis: stale } }));
    expect(result.current).not.toBe(stale);
    act(() => worker!.onmessage!({ data: { id: 2, analysis: fresh } }));
    expect(result.current).toBe(fresh);
  });

  it("falls back to the main thread when the worker fails, starting with the request it never answered", () => {
    const { result, rerender } = renderHook(({ doc }) => useDraftAnalysis(doc, context, null), {
      initialProps: { doc: empty },
    });
    rerender({ doc: onePlot });
    act(() => vi.advanceTimersByTime(CHECKS_DEBOUNCE_MS));
    const [worker] = workers;

    act(() => worker!.onerror!());

    expect(worker!.terminated).toBe(true);
    expect(result.current).toEqual(analyseDraft(onePlot, context, null));

    rerender({ doc: empty });
    act(() => vi.advanceTimersByTime(CHECKS_DEBOUNCE_MS));
    expect(worker!.posted).toHaveLength(1);
    expect(errorsOf(result.current)).toContain("no_plots");
  });

  it("stops the worker when the editor closes", () => {
    const { unmount } = renderHook(() => useDraftAnalysis(empty, context, null));
    unmount();
    expect(workers[0]!.terminated).toBe(true);
  });
});
