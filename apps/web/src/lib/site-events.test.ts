import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { REOPEN_DELAY_MAX_MS, REOPEN_DELAY_MS, useSiteEvents } from "./site-events";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));

/** The browser's EventSource, driven by the test. */
class FakeEventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];

  readyState: number = FakeEventSource.CONNECTING;
  close = vi.fn(() => {
    this.readyState = FakeEventSource.CLOSED;
  });

  constructor(readonly url: string) {
    super();
    FakeEventSource.instances.push(this);
  }

  fire(type: string, data?: string) {
    this.dispatchEvent(new MessageEvent(type, { data }));
  }
}

const SITE_A = "01a17293-46c8-7292-99f1-495712c09227";
const SITE_B = "01a17293-46c8-7292-99f1-495712c09228";

function handlers() {
  return { onEvent: vi.fn(), onSync: vi.fn() };
}

const latest = () => FakeEventSource.instances.at(-1)!;

/** The stream route's answer to the hook's one `fetch` after a stream stops; a status, or no answer at all. */
function answer(status: number | "none") {
  const fetch = vi.fn(async () => {
    if (status === "none") throw new TypeError("Failed to fetch");
    return { status } as Response;
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

/** Stops the latest stream for good, as `EventSource` does on any answer but a 200. */
function refuse() {
  latest().readyState = FakeEventSource.CLOSED;
  latest().fire("error");
}

beforeEach(() => {
  FakeEventSource.instances = [];
  router.refresh.mockReset();
  vi.stubGlobal("EventSource", FakeEventSource);
  answer(503);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useSiteEvents", () => {
  it("opens the site's stream on the app origin, and nothing without a site", () => {
    renderHook(() => useSiteEvents(null, handlers()));
    expect(FakeEventSource.instances).toHaveLength(0);

    renderHook(() => useSiteEvents(SITE_A, handlers()));
    expect(latest().url).toBe(`/events/sites/${SITE_A}`);
  });

  it("escapes the site id in the stream's path", () => {
    renderHook(() => useSiteEvents("a/../b", handlers()));

    expect(latest().url).toBe("/events/sites/a%2F..%2Fb");
  });

  it("refetches the snapshot on every ready, which also covers reconnects, and on resync", () => {
    const on = handlers();
    renderHook(() => useSiteEvents(SITE_A, on));

    latest().fire("ready", JSON.stringify({ siteId: SITE_A }));
    latest().fire("ready", JSON.stringify({ siteId: SITE_A }));
    latest().fire("resync", "{}");

    expect(on.onSync).toHaveBeenCalledTimes(3);
  });

  it("hands each status change to onEvent", () => {
    const on = handlers();
    renderHook(() => useSiteEvents(SITE_A, on));
    const event = {
      type: "plot.status",
      siteId: SITE_A,
      plotId: "p1",
      status: "held",
      statusVersion: 4,
      at: "2026-10-25T10:00:00Z",
    };

    latest().fire("message", JSON.stringify(event));

    expect(on.onEvent).toHaveBeenCalledWith(event);
  });

  // covers: AC-14, AC-22
  it.each([401, 403, 404])("loads access again on the server when the stream answers %i", async (status) => {
    const fetch = answer(status);
    renderHook(() => useSiteEvents(SITE_A, handlers()));

    refuse();

    await vi.waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
    expect(fetch).toHaveBeenCalledWith(`/events/sites/${SITE_A}`, expect.anything());
  });

  // covers: AC-14 (spec 0004 UI step 1: a refresh while the server is down threw, and the error page replaced the board)
  it.each([502, 503, "none" as const])(
    "keeps the screen and opens a new stream when the stream answers %s, as while the server restarts",
    async (status) => {
      vi.useFakeTimers();
      answer(status);
      renderHook(() => useSiteEvents(SITE_A, handlers()));

      refuse();
      await vi.advanceTimersByTimeAsync(REOPEN_DELAY_MS);

      expect(router.refresh).not.toHaveBeenCalled();
      expect(FakeEventSource.instances).toHaveLength(2);
    },
  );

  it("opens a new stream after a pause while the screen stays up, doubling the pause up to 30 seconds", async () => {
    vi.useFakeTimers();
    renderHook(() => useSiteEvents(SITE_A, handlers()));
    const pauses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const before = FakeEventSource.instances.length;
      refuse();
      let waited = 0;
      while (FakeEventSource.instances.length === before) {
        await vi.advanceTimersByTimeAsync(1_000);
        waited += 1_000;
      }
      pauses.push(waited);
    }

    expect(pauses).toEqual([REOPEN_DELAY_MS, 4_000, 8_000, 16_000, REOPEN_DELAY_MAX_MS, REOPEN_DELAY_MAX_MS]);
    expect(latest().url).toBe(`/events/sites/${SITE_A}`);
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("goes back to the short pause once a new stream is ready", () => {
    vi.useFakeTimers();
    const on = handlers();
    renderHook(() => useSiteEvents(SITE_A, on));
    for (const pause of [REOPEN_DELAY_MS, 4_000]) {
      latest().readyState = FakeEventSource.CLOSED;
      latest().fire("error");
      vi.advanceTimersByTime(pause);
    }
    latest().fire("ready", JSON.stringify({ siteId: SITE_A }));
    const before = FakeEventSource.instances.length;

    latest().readyState = FakeEventSource.CLOSED;
    latest().fire("error");
    vi.advanceTimersByTime(REOPEN_DELAY_MS);

    expect(FakeEventSource.instances).toHaveLength(before + 1);
    expect(on.onSync).toHaveBeenCalledTimes(1);
  });

  it("opens no new stream once the screen unmounts, as when the forbidden view replaces it", () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() => useSiteEvents(SITE_A, handlers()));
    refuse();

    unmount();
    vi.advanceTimersByTime(REOPEN_DELAY_MAX_MS);

    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("does not load access again when the answer comes after the screen unmounts", async () => {
    let respond: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (respond = resolve))),
    );
    const { unmount } = renderHook(() => useSiteEvents(SITE_A, handlers()));
    refuse();

    unmount();
    respond({ status: 403 } as Response);
    await Promise.resolve();
    await Promise.resolve();

    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("lets the browser retry a dropped connection without reloading", () => {
    renderHook(() => useSiteEvents(SITE_A, handlers()));

    latest().readyState = FakeEventSource.CONNECTING;
    latest().fire("error");

    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("refetches every 30 seconds while the screen is visible, and not while it is hidden", () => {
    vi.useFakeTimers();
    const on = handlers();
    renderHook(() => useSiteEvents(SITE_A, on));

    vi.advanceTimersByTime(30_000);
    expect(on.onSync).toHaveBeenCalledTimes(1);

    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    vi.advanceTimersByTime(60_000);
    expect(on.onSync).toHaveBeenCalledTimes(1);
  });

  it("uses the latest handlers without opening the stream again", () => {
    const first = handlers();
    const second = handlers();
    const { rerender } = renderHook(({ on }) => useSiteEvents(SITE_A, on), { initialProps: { on: first } });

    rerender({ on: second });
    latest().fire("resync", "{}");

    expect(FakeEventSource.instances).toHaveLength(1);
    expect(first.onSync).not.toHaveBeenCalled();
    expect(second.onSync).toHaveBeenCalledTimes(1);
  });

  it("swaps streams when the site changes, and closes the stream and its timer on unmount", () => {
    vi.useFakeTimers();
    const on = handlers();
    const { rerender, unmount } = renderHook(({ siteId }) => useSiteEvents(siteId, on), {
      initialProps: { siteId: SITE_A },
    });
    const onA = latest();

    rerender({ siteId: SITE_B });
    expect(onA.close).toHaveBeenCalled();
    expect(latest().url).toBe(`/events/sites/${SITE_B}`);

    unmount();
    vi.advanceTimersByTime(60_000);
    expect(latest().close).toHaveBeenCalled();
    expect(on.onSync).not.toHaveBeenCalled();
  });
});
