import { toast } from "@site-saathi/ui/components/sonner";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BoardViewer } from "@/lib/site-access";
import { HOLD_EXPIRES_AT, HOLDS_NOW, IDS } from "@/test/bookings";
import { FakeEventSource, fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { PlotsScreen } from "./plots-screen";
import { SHOW_PLAN_STORAGE_KEY, VIEW_STORAGE_KEY, type PlotsView } from "./plots-view";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

const SITE = IDS.site;
const MAP_ID = "01a17293-46c8-7292-99f1-495712c09901";

const plot = (id: string, number: string, details: { isCorner?: boolean } = {}) => ({
  id,
  number,
  sortOrder: Number(number),
  widthFt: 12,
  depthFt: 40,
  areaSqft: 480,
  facing: null,
  isCorner: false,
  roadWidthM: null,
  gardenFacing: false,
  mainRoad: false,
  tags: [],
  ...details,
});

const square = (x: number) => [
  [x, 0],
  [x + 100, 0],
  [x + 100, 100],
  [x, 100],
];

/** A published version: plot 1 and (unless left out) plot 2 side by side, with a road under them. */
function publishedMap({
  version = 1,
  withPlot2 = true,
  northDeg = null as number | null,
  planImage = null as { fileId: string } | null,
  planTableRows = 0,
} = {}) {
  return {
    layoutMapId: MAP_ID,
    version,
    planImage,
    planTableRows,
    canvasWidth: 400,
    canvasHeight: 200,
    northDeg,
    scaleFtPerUnit: 0.5,
    labels: [],
    shapes: [
      { id: "shape-1", kind: "plot", plotId: IDS.plot, label: null, points: square(0) },
      ...(withPlot2 ? [{ id: "shape-2", kind: "plot", plotId: IDS.otherPlot, label: null, points: square(100) }] : []),
      {
        id: "shape-road",
        kind: "road",
        plotId: null,
        label: "Main road",
        points: [
          [0, 120],
          [400, 120],
          [400, 160],
          [0, 160],
        ],
      },
    ],
  };
}

/** Plots 1 (Held) and 2 (Available) on the published map, plus any other procedures the test needs. */
function siteHandlers(others: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    "maps.published": () => publishedMap(),
    "plots.list": () => ({ plots: [plot(IDS.plot, "1"), plot(IDS.otherPlot, "2")] }),
    "plots.statusSnapshot": () => ({
      plots: [
        { id: IDS.plot, status: "held", statusVersion: 1 },
        { id: IDS.otherPlot, status: "available", statusVersion: 0 },
      ],
      at: new Date(),
    }),
    "holds.listActive": () => ({ holds: [], nextCursor: null, now: HOLDS_NOW }),
    ...others,
  };
}

function renderPlots(
  handlers: Record<string, Handler>,
  {
    viewer = "readonly",
    urlView = null,
    plotParam = null,
    canAllocate = false,
  }: { viewer?: BoardViewer; urlView?: PlotsView | null; plotParam?: string | null; canAllocate?: boolean } = {},
) {
  const api = fakeApi(handlers);
  renderWithApi(
    <PlotsScreen
      siteId={SITE}
      viewer={viewer}
      canViewHistory={false}
      canSetUpMap
      canViewBookings={false}
      canSetAside={false}
      canRequestForBuyer={false}
      canViewSetAside={false}
      canAllocate={canAllocate}
      canViewAllocations={canAllocate}
      urlView={urlView}
      plotParam={plotParam}
    />,
    api.link,
  );
  return api;
}

/** The customer's own active hold on plot 1, as `holds.listActive` lists it in customer mode. */
const ownHold = () => ({
  holds: [
    {
      id: IDS.hold,
      createdAt: new Date("2026-11-23T05:30:00.000Z"),
      expiresAt: HOLD_EXPIRES_AT,
      plot: { id: IDS.plot, number: "1" },
      customer: { id: "c1", name: "Asha Patel", mobile: "9876543210" },
      heldBy: { id: "u1", name: "Asha Patel" },
      heldByCustomer: true,
      token: null,
    },
  ],
  nextCursor: null,
  now: HOLDS_NOW,
});

const siteMap = () => screen.findByRole("region", { name: "Site map" });
const shapeOf = (plotId: string) => document.querySelector<SVGPathElement>(`path[data-plot-id="${plotId}"]`);
const panel = () => document.querySelector<HTMLElement>('[data-slot="sheet-content"]');
/** A tap on the map: a click, as the browser sends after a press that did not drag (d3-zoom reads the press's `view`, which jsdom leaves out). */
const tap = (element: Element | null) => fireEvent.click(element!);

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  window.history.replaceState(null, "", `/sites/${SITE}/plots`);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(toast).mockClear();
  window.localStorage.clear();
});

describe("Plots map (spec 0009)", () => {
  // covers: AC-2, AC-3
  it("opens on the Map, drawing each plot in its live status pattern with its number", async () => {
    renderPlots(siteHandlers());

    const map = await siteMap();
    expect(screen.getByRole("button", { name: "Map" })).toHaveAttribute("aria-pressed", "true");
    expect(shapeOf(IDS.plot)).toHaveAttribute("data-status", "held");
    expect(shapeOf(IDS.plot)).toHaveAttribute("fill", "url(#plot-pattern-held)");
    expect(shapeOf(IDS.otherPlot)).toHaveAttribute("data-status", "available");
    // Every status pattern the shapes fill with is on the page.
    expect(document.getElementById("plot-pattern-held")?.tagName).toBe("pattern");
    // Numbers only inside the shapes; the road keeps its own label.
    const labels = [...map.querySelectorAll('[data-layer="labels"] text')].map((text) => text.textContent);
    expect(labels).toEqual(["1", "2"]);
    expect(map.querySelector('[data-layer="area-labels"]')).toHaveTextContent("Main road");
  });

  // covers: AC-3 (plot numbers fit inside their plots at one size)
  it("draws every number at one size that fits its plot, capping a big plot's number and a garden's name", async () => {
    // Two 40 px plots, one 200 px plot, and a big garden beside them.
    const bigPlot = "01a17293-46c8-7292-99f1-495712c09303";
    const box = (x: number, side: number, height = side) => [
      [x, 0],
      [x + side, 0],
      [x + side, height],
      [x, height],
    ];
    renderPlots(
      siteHandlers({
        "maps.published": () => ({
          ...publishedMap(),
          canvasWidth: 600,
          canvasHeight: 300,
          shapes: [
            { id: "shape-1", kind: "plot", plotId: IDS.plot, label: null, points: box(0, 40) },
            { id: "shape-2", kind: "plot", plotId: IDS.otherPlot, label: null, points: box(50, 40) },
            { id: "shape-3", kind: "plot", plotId: bigPlot, label: null, points: box(100, 200) },
            { id: "shape-garden", kind: "garden", plotId: null, label: "Park", points: box(320, 280, 200) },
          ],
        }),
        "plots.list": () => ({ plots: [plot(IDS.plot, "1"), plot(IDS.otherPlot, "2"), plot(bigPlot, "3")] }),
      }),
    );

    const map = await siteMap();
    const sizeOf = (text: Element) => Number(text.getAttribute("font-size"));
    const numbers = [...map.querySelectorAll('[data-layer="labels"] text')];
    expect(numbers.map((text) => text.textContent)).toEqual(["1", "2", "3"]);
    const [small, , big] = numbers.map(sizeOf);
    // One size for all, set by the small plots: the big plot's number is not larger.
    expect(numbers.map(sizeOf)).toEqual([small, small, small]);
    expect(big).toBe(small);
    // The text box (0.75 of the size tall, 0.62 per character wide) fits inside a 40 px plot.
    expect(small! * 0.75).toBeLessThan(40);
    expect(small! * 0.62).toBeLessThan(40);
    // The garden's name never grows past the plot numbers.
    const park = map.querySelector('[data-layer="area-labels"] text');
    expect(park).toHaveTextContent("Park");
    expect(sizeOf(park!)).toBe(small);
  });

  // covers: AC-3 (a road's name runs along it)
  it("draws an upright road's name turned to read bottom to top", async () => {
    renderPlots(
      siteHandlers({
        "maps.published": () => ({
          ...publishedMap(),
          canvasHeight: 400,
          shapes: [
            { id: "shape-1", kind: "plot", plotId: IDS.plot, label: null, points: square(0) },
            { id: "shape-2", kind: "plot", plotId: IDS.otherPlot, label: null, points: square(100) },
            {
              id: "shape-road",
              kind: "road",
              plotId: null,
              label: "Side road",
              points: [
                [200, 0],
                [240, 0],
                [240, 400],
                [200, 400],
              ],
            },
          ],
        }),
      }),
    );

    const map = await siteMap();
    const name = map.querySelector('[data-layer="area-labels"] text');
    expect(name).toHaveTextContent("Side road");
    expect(name?.getAttribute("transform")).toMatch(/^rotate\(-90 220 200\)$/);
  });

  // covers: AC-3 (with no plot number drawn, a name keeps to its own shape's box size)
  it("caps the road's name at its own box size when no plot number is drawn", async () => {
    // The plots listed have no shape on this map, so no number is drawn.
    renderPlots(
      siteHandlers({
        "plots.list": () => ({ plots: [plot("01a17293-46c8-7292-99f1-495712c09309", "9")] }),
      }),
    );

    const map = await siteMap();
    expect(map.querySelectorAll('[data-layer="labels"] text')).toHaveLength(0);
    // The 400 by 40 road: half its height is 20, where a fit alone would allow 0.8 × 40 ÷ 0.75 = 42.7.
    const name = map.querySelector('[data-layer="area-labels"] text');
    expect(name).toHaveTextContent("Main road");
    expect(name).toHaveAttribute("font-size", "20");
  });

  // covers: AC-5
  it("opens the plot panel when a plot is tapped, and does nothing for a road", async () => {
    renderPlots(siteHandlers());
    const map = await siteMap();

    tap(map.querySelector('[data-layer="areas"] path'));
    expect(panel()).toBeNull();

    tap(shapeOf(IDS.otherPlot));
    expect(await within(await waitFor(() => panel()!)).findByText("Plot 2")).toBeInTheDocument();
    // The selected plot carries an outline on the map.
    expect(map.querySelectorAll('[data-layer="selection"] path')).toHaveLength(2);
  });

  // covers: AC-8
  it("shows a status change from the live stream on the map", async () => {
    renderPlots(siteHandlers());
    await siteMap();

    FakeEventSource.instances
      .at(-1)!
      .plotStatus({ siteId: SITE, plotId: IDS.otherPlot, status: "booked", statusVersion: 3 });

    await waitFor(() => expect(shapeOf(IDS.otherPlot)).toHaveAttribute("data-status", "booked"));
    expect(shapeOf(IDS.otherPlot)).toHaveAttribute("fill", "url(#plot-pattern-booked)");
  });

  // covers: AC-8
  it("closes the open panel with a notice when a republish takes its plot off the map", async () => {
    const state = { version: 1, withPlot2: true };
    renderPlots(siteHandlers({ "maps.published": () => publishedMap(state) }));
    await siteMap();
    tap(shapeOf(IDS.otherPlot));
    await waitFor(() => expect(panel()).not.toBeNull());

    Object.assign(state, { version: 2, withPlot2: false });
    FakeEventSource.instances.at(-1)!.mapPublished({ siteId: SITE, layoutMapId: MAP_ID, version: 2 });

    await waitFor(() => expect(toast).toHaveBeenCalledWith("Plot 2 is no longer on the map"));
    await waitFor(() => expect(panel()).toBeNull());
    expect(shapeOf(IDS.otherPlot)).toBeNull();
  });

  // covers: AC-8
  it("keeps the open panel when the republished map still draws its plot", async () => {
    const state = { version: 1 };
    renderPlots(siteHandlers({ "maps.published": () => publishedMap(state) }));
    await siteMap();
    tap(shapeOf(IDS.otherPlot));
    await waitFor(() => expect(panel()).not.toBeNull());

    state.version = 2;
    FakeEventSource.instances.at(-1)!.mapPublished({ siteId: SITE, layoutMapId: MAP_ID, version: 2 });

    await waitFor(() => expect(document.querySelectorAll('[data-layer="selection"] path')).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(panel()).not.toBeNull();
    expect(toast).not.toHaveBeenCalled();
  });

  // covers: AC-2
  it("opens on the List when no map is published, with the Map choice off and saying why", async () => {
    renderPlots(siteHandlers({ "maps.published": () => null }));

    expect(await screen.findByRole("button", { name: /^Plot 1, / })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Map" })).toBeDisabled();
    expect(screen.getByText("No map published yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Map setup" })).toHaveAttribute("href", `/sites/${SITE}/map`);
    expect(screen.queryByRole("region", { name: "Site map" })).not.toBeInTheDocument();
  });

  // covers: AC-1, AC-2, AC-6
  it("keeps the search across views, dims what it leaves out, and remembers the pick", async () => {
    const user = userEvent.setup();
    renderPlots(siteHandlers());
    await siteMap();

    await user.type(screen.getByRole("searchbox", { name: "Find a plot" }), "1");
    expect(shapeOf(IDS.otherPlot)).toHaveAttribute("opacity", "0.3");
    expect(shapeOf(IDS.plot)).not.toHaveAttribute("opacity");

    await user.click(screen.getByRole("button", { name: "List" }));
    expect(await screen.findByRole("button", { name: /^Plot 1, / })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Plot 2, / })).not.toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "Find a plot" })).toHaveValue("1");
    expect(window.localStorage.getItem(VIEW_STORAGE_KEY)).toBe("list");
    expect(window.location.search).toBe("?view=list");

    await user.click(screen.getByRole("button", { name: "Map" }));
    await siteMap();
    expect(window.localStorage.getItem(VIEW_STORAGE_KEY)).toBe("map");
  });

  // covers: AC-2
  it("opens the view this device last picked, unless the address names one", async () => {
    window.localStorage.setItem(VIEW_STORAGE_KEY, "list");
    renderPlots(siteHandlers());
    expect(await screen.findByRole("button", { name: /^Plot 1, / })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Site map" })).not.toBeInTheDocument();
  });

  // covers: AC-2
  it("lets the address win over the device's memory", async () => {
    window.localStorage.setItem(VIEW_STORAGE_KEY, "list");
    renderPlots(siteHandlers(), { urlView: "map" });
    expect(await siteMap()).toBeInTheDocument();
    // A fallback never writes the memory.
    expect(window.localStorage.getItem(VIEW_STORAGE_KEY)).toBe("list");
  });

  it("falls back to the List with a notice when the map cannot be drawn", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { ...publishedMap(), shapes: [{ id: "bad", kind: "plot", plotId: IDS.plot, label: null }] };
    renderPlots(siteHandlers({ "maps.published": () => broken }));

    expect(await screen.findByText("The map could not be shown, so the list is showing instead.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Plot 1, / })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Map" })).toBeDisabled();
    vi.mocked(console.error).mockRestore();
  });
});

/** A desktop that asks for reduced motion, so zooms and fly tos land at once. */
function reduceMotion() {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("reduce") || query.includes("min-width"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

const zoomOf = (map: HTMLElement) => map.querySelector('[data-layer="zoom"]')!.getAttribute("transform");

describe("Plots map navigation (spec 0009)", () => {
  beforeEach(reduceMotion);

  // covers: AC-4, AC-19
  it("pans with the arrow keys, zooms with plus and minus, and fits with 0", async () => {
    const user = userEvent.setup();
    renderPlots(siteHandlers());
    const map = await siteMap();
    await waitFor(() => expect(zoomOf(map)).toBe("translate(0,0) scale(1)"));

    map.focus();
    await user.keyboard("+");
    expect(zoomOf(map)).toBe("translate(-100,-50) scale(1.5)");
    await user.keyboard("{ArrowRight}");
    // 15% of the view (400 / 1.5 wide) to the right.
    expect(zoomOf(map)).toBe("translate(-160,-50) scale(1.5)");
    await user.keyboard("0");
    expect(zoomOf(map)).toBe("translate(0,0) scale(1)");
    // Fit is as far out as it goes.
    await user.keyboard("-");
    expect(zoomOf(map)).toBe("translate(0,0) scale(1)");
  });

  // covers: AC-3, AC-4
  it("zooms with the buttons, and the scale bar follows the zoom", async () => {
    const user = userEvent.setup();
    renderPlots(siteHandlers());
    await siteMap();
    // 0.5 ft per background pixel at Fit (1 px each): 50 ft is 100 px, the longest under 120.
    expect(screen.getByRole("img", { name: "Scale bar: 50 feet" })).toHaveTextContent("50 ft");

    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(await screen.findByRole("img", { name: "Scale bar: 20 feet" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Show the whole site" }));
    expect(await screen.findByRole("img", { name: "Scale bar: 50 feet" })).toBeInTheDocument();
  });

  // covers: AC-3, AC-19
  it("names north in words, and leaves the arrow out when the plan has none", async () => {
    renderPlots(siteHandlers({ "maps.published": () => publishedMap({ northDeg: 30 }) }));
    expect(await screen.findByRole("img", { name: "North is 30° clockwise from the top of the plan" })).toBeVisible();
  });

  it("shows no north arrow when north is not set", async () => {
    renderPlots(siteHandlers());
    await siteMap();
    expect(screen.queryByRole("img", { name: /^North/ })).not.toBeInTheDocument();
  });

  // covers: AC-6
  it("flies to a plot the search names exactly, opens it, and keeps typing in the search box", async () => {
    const user = userEvent.setup();
    renderPlots(siteHandlers());
    const map = await siteMap();
    const search = screen.getByRole("searchbox", { name: "Find a plot" });

    await user.type(search, "2");

    await waitFor(() => expect(within(panel()!).getByText("Plot 2")).toBeInTheDocument());
    expect(zoomOf(map)).not.toBe("translate(0,0) scale(1)");
    expect(search).toHaveFocus();
    await user.type(search, "1");
    expect(search).toHaveValue("21");
  });

  // covers: AC-6
  it("says when no plot has the number searched for", async () => {
    const user = userEvent.setup();
    renderPlots(siteHandlers());
    await siteMap();

    await user.type(screen.getByRole("searchbox", { name: "Find a plot" }), "9");

    expect(await screen.findByRole("status")).toHaveTextContent("No plot 9 on this site");
  });

  // covers: AC-6, AC-18
  it("says a searched plot is not on the map, and offers the List", async () => {
    const user = userEvent.setup();
    renderPlots(siteHandlers({ "maps.published": () => publishedMap({ withPlot2: false }) }));
    await siteMap();

    await user.type(screen.getByRole("searchbox", { name: "Find a plot" }), "2");
    expect(await screen.findByText("Plot 2 isn't on the map.")).toBeInTheDocument();
    await user.click(
      within(screen.getByText("Plot 2 isn't on the map.")).getByRole("button", { name: "Show in List" }),
    );

    expect(await screen.findByRole("button", { name: /^Plot 2, / })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "List" })).toHaveAttribute("aria-pressed", "true");
  });

  // covers: AC-7
  it("dims the plots a feature filter leaves out, and counts it on the phone's Filters button", async () => {
    const user = userEvent.setup();
    renderPlots(
      siteHandlers({
        "plots.list": () => ({ plots: [plot(IDS.plot, "1", { isCorner: true }), plot(IDS.otherPlot, "2")] }),
      }),
    );
    await siteMap();

    await user.click(screen.getByRole("button", { name: "Corner" }));

    expect(screen.getByRole("button", { name: "Corner" })).toHaveAttribute("aria-pressed", "true");
    expect(shapeOf(IDS.otherPlot)).toHaveAttribute("opacity", "0.3");
    expect(shapeOf(IDS.plot)).not.toHaveAttribute("opacity");
    // The visible "Filters 1" sits inside the name (AC-19, label in name).
    expect(screen.getByRole("button", { name: "Filters, 1 on" })).toHaveTextContent(/^Filters 1$/);
    expect(screen.getByText("1 plot shown of 2")).toBeInTheDocument();
  });

  // covers: AC-7, AC-19 (label in name on the phone Filters button)
  it("names the phone Filters button by its text alone with none on, and counts two filters in its text", async () => {
    const user = userEvent.setup();
    renderPlots(siteHandlers());
    await siteMap();

    expect(screen.getByRole("button", { name: "Filters" })).toHaveTextContent(/^Filters$/);

    await user.click(screen.getByRole("button", { name: "Corner" }));
    await user.click(screen.getByRole("button", { name: "Main road" }));

    expect(screen.getByRole("button", { name: "Filters, 2 on" })).toHaveTextContent(/^Filters 2$/);
  });

  // covers: AC-19
  it("puts focus back on the map when the plot panel closes", async () => {
    const user = userEvent.setup();
    renderPlots(siteHandlers());
    const map = await siteMap();
    tap(shapeOf(IDS.otherPlot));
    await waitFor(() => expect(panel()).not.toBeNull());

    await user.click(within(panel()!).getByRole("button", { name: "Close" }));

    await waitFor(() => expect(map).toHaveFocus());
  });
});

describe("Plots find and share (spec 0009)", () => {
  beforeEach(reduceMotion);

  // covers: AC-11
  it("opens the plot a link names on the Map, flown to it", async () => {
    renderPlots(siteHandlers(), { urlView: "map", plotParam: "2" });
    // The open panel hides the rest of the page from assistive tech.
    const map = await screen.findByRole("region", { name: "Site map", hidden: true });

    await waitFor(() => expect(within(panel()!).getByText("Plot 2")).toBeInTheDocument());
    await waitFor(() => expect(zoomOf(map)).not.toBe("translate(0,0) scale(1)"));
  });

  // covers: AC-11
  it("says when a link names no plot, and opens nothing", async () => {
    renderPlots(siteHandlers(), { urlView: "map", plotParam: "A-12" });
    await siteMap();

    expect(await screen.findByText("No plot A-12 on this site")).toBeInTheDocument();
    expect(panel()).toBeNull();
  });

  // covers: AC-11
  it("opens a linked plot on the List when no map is published", async () => {
    renderPlots(siteHandlers({ "maps.published": () => null }), { urlView: "map", plotParam: "1" });

    await waitFor(() => expect(within(panel()!).getByText("Plot 1")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "List", hidden: true })).toHaveAttribute("aria-pressed", "true");
  });

  // covers: AC-11
  it("copies the plot's own address, and says so", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    renderPlots(siteHandlers());
    await siteMap();
    tap(shapeOf(IDS.otherPlot));

    await user.click(await within(await waitFor(() => panel()!)).findByRole("button", { name: "Copy link" }));

    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/sites/${SITE}/plots?plot=2`);
    expect(toast).toHaveBeenCalledWith("Link copied");
  });

  // covers: AC-11
  it("shows the address to copy by hand when the browser refuses", async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new DOMException("denied", "NotAllowedError"));
    renderPlots(siteHandlers());
    await siteMap();
    tap(shapeOf(IDS.otherPlot));

    await user.click(await within(await waitFor(() => panel()!)).findByRole("button", { name: "Copy link" }));

    const dialog = await screen.findByRole("dialog", { name: "Copy this link" });
    expect(within(dialog).getByRole("textbox", { name: "Link to plot 2" })).toHaveValue(
      `${window.location.origin}/sites/${SITE}/plots?plot=2`,
    );
  });

  // covers: AC-10
  it("outlines and tags the customer's own hold, and Show on map opens it", async () => {
    const user = userEvent.setup();
    renderPlots(siteHandlers({ "holds.listActive": ownHold }), { viewer: "customer" });
    const map = await siteMap();

    await waitFor(() => expect(map.querySelector('[data-layer="own-hold"]')).toHaveTextContent("Your hold"));
    await user.click(screen.getByRole("button", { name: "Show on map" }));

    await waitFor(() => expect(within(panel()!).getByText("Plot 1")).toBeInTheDocument());
    await waitFor(() => expect(zoomOf(map)).not.toBe("translate(0,0) scale(1)"));
  });

  // covers: AC-10
  it("offers Show in List when the held plot has no shape on the map", async () => {
    const user = userEvent.setup();
    const noPlot1 = { ...publishedMap(), shapes: publishedMap().shapes.filter((shape) => shape.plotId !== IDS.plot) };
    renderPlots(siteHandlers({ "holds.listActive": ownHold, "maps.published": () => noPlot1 }), { viewer: "customer" });
    await siteMap();

    const banner = await screen.findByRole("status", { name: "You hold plot 1" });
    await user.click(within(banner).getByRole("button", { name: "Show in List" }));

    await waitFor(() => expect(within(panel()!).getByText("Plot 1")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "List", hidden: true })).toHaveAttribute("aria-pressed", "true");
  });

  // covers: AC-9
  it("says once, politely, when the open plot's status changes, and nothing for other plots", async () => {
    renderPlots(siteHandlers());
    await siteMap();
    tap(shapeOf(IDS.otherPlot));
    const sheet = await waitFor(() => panel()!);
    const region = sheet.querySelector('[aria-live="polite"]')!;
    expect(region).toHaveTextContent("");

    const stream = FakeEventSource.instances.at(-1)!;
    stream.plotStatus({ siteId: SITE, plotId: IDS.plot, status: "booked", statusVersion: 5 });
    await waitFor(() => expect(shapeOf(IDS.plot)).toHaveAttribute("data-status", "booked"));
    expect(region).toHaveTextContent("");

    stream.plotStatus({ siteId: SITE, plotId: IDS.otherPlot, status: "held", statusVersion: 1 });
    await waitFor(() => expect(region).toHaveTextContent("Plot 2 is now Held"));
  });

  // covers: AC-18
  it("counts the plots the map leaves out, and lists just them", async () => {
    const user = userEvent.setup();
    renderPlots(siteHandlers({ "maps.published": () => publishedMap({ withPlot2: false }) }));
    await siteMap();

    const note = screen.getByText("1 plot isn't on the map");
    await user.click(within(note).getByRole("button", { name: "Show in List" }));

    expect(await screen.findByRole("button", { name: /^Plot 2, / })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Plot 1, / })).not.toBeInTheDocument();
    // The filter shows, and comes off like any other.
    await user.click(screen.getByRole("button", { name: "Not on map" }));
    expect(await screen.findByRole("button", { name: /^Plot 1, / })).toBeInTheDocument();
  });
});

describe("Plots plan table and drawing (spec 0009)", () => {
  beforeEach(reduceMotion);
  const PREVIEW = "01a17293-46c8-7292-99f1-495712c09a01";

  // covers: AC-12
  it("lists the plan table, flies to a row's plot, and says which rows are not on the map", async () => {
    const user = userEvent.setup();
    const api = renderPlots(
      siteHandlers({
        "maps.published": () => publishedMap({ planTableRows: 3 }),
        "maps.planTable": () => ({
          version: 1,
          rows: [
            { number: "2", areaSqft: 1200 },
            { number: "1", areaSqft: null },
            { number: "99", areaSqft: 480 },
          ],
        }),
      }),
    );
    const map = await siteMap();
    // Loads only when opened.
    expect(api.inputsOf("maps.planTable")).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Plan table" }));
    const sheet = await screen.findByRole("dialog", { name: "Plan table" });
    expect(await within(sheet).findByRole("button", { name: "Plot 2, 1,200 sq ft on plan" })).toBeVisible();
    expect(within(sheet).getByRole("button", { name: "Plot 1, no area printed" })).toBeVisible();
    expect(within(sheet).getByText("Not on the map")).toBeVisible();
    expect(within(sheet).queryByRole("button", { name: /^Plot 99/ })).not.toBeInTheDocument();

    await user.click(within(sheet).getByRole("button", { name: "Plot 2, 1,200 sq ft on plan" }));

    // The plot panel opens over the table (which stays open on a wide screen), and the map flies there.
    expect(await screen.findByText("Plot 2")).toBeInTheDocument();
    expect(zoomOf(map)).not.toBe("translate(0,0) scale(1)");
  });

  it("offers no plan table when the published version has none", async () => {
    renderPlots(siteHandlers());
    await siteMap();
    expect(screen.queryByRole("button", { name: "Plan table" })).not.toBeInTheDocument();
  });

  // covers: AC-13
  it("draws the plan behind the shapes only once switched on, and remembers it on this device", async () => {
    const user = userEvent.setup();
    renderPlots(siteHandlers({ "maps.published": () => publishedMap({ planImage: { fileId: PREVIEW } }) }));
    const map = await siteMap();
    const toggle = screen.getByRole("switch", { name: "Show plan" });
    expect(toggle).not.toBeChecked();
    expect(map.querySelector('[data-layer="plan"]')).toBeNull();

    await user.click(toggle);

    const image = map.querySelector('[data-layer="plan"]')!;
    expect(image).toHaveAttribute("href", `/files/${PREVIEW}`);
    expect(map.querySelector('[data-layer="plots"]')).toHaveAttribute("fill-opacity", "0.55");
    expect(screen.getByRole("status", { name: "Loading the plan drawing…" })).toBeInTheDocument();
    fireEvent.load(image);
    await waitFor(() => expect(screen.queryByRole("status", { name: "Loading the plan drawing…" })).toBeNull());
    expect(window.localStorage.getItem(SHOW_PLAN_STORAGE_KEY)).toBe("on");
  });

  // covers: AC-13
  it("turns the drawing back off with a notice when it fails to download", async () => {
    const user = userEvent.setup();
    renderPlots(siteHandlers({ "maps.published": () => publishedMap({ planImage: { fileId: PREVIEW } }) }));
    const map = await siteMap();
    await user.click(screen.getByRole("switch", { name: "Show plan" }));

    fireEvent.error(map.querySelector('[data-layer="plan"]')!);

    await waitFor(() => expect(map.querySelector('[data-layer="plan"]')).toBeNull());
    expect(screen.getByRole("switch", { name: "Show plan" })).not.toBeChecked();
    expect(toast.error).toHaveBeenCalledWith("The plan drawing did not load, so it is off. Try again later.");
  });

  // covers: AC-13, AC-14
  it("offers no switch without a drawing, and drops the drawing quietly when the site turns it off", async () => {
    window.localStorage.setItem(SHOW_PLAN_STORAGE_KEY, "on");
    const state = { planImage: { fileId: PREVIEW } as { fileId: string } | null };
    renderPlots(siteHandlers({ "maps.published": () => publishedMap({ planImage: state.planImage }) }));
    const map = await siteMap();
    await waitFor(() => expect(map.querySelector('[data-layer="plan"]')).not.toBeNull());

    state.planImage = null;
    FakeEventSource.instances.at(-1)!.showPlanChanged(SITE);

    await waitFor(() => expect(map.querySelector('[data-layer="plan"]')).toBeNull());
    expect(screen.queryByRole("switch", { name: "Show plan" })).not.toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });
});

// Spec 0015, AC-5, AC-7: the broker's Yours badges, and the Lasso on the map in Select mode.
describe("Plots map allocations (spec 0015)", () => {
  it("marks a broker's own plots with a badge on the map", async () => {
    renderPlots(
      siteHandlers({
        "allocations.list": () => ({
          allocations: [{ plotId: IDS.otherPlot, brokerId: "b1", brokerName: null, exclusive: true, expiresAt: null }],
        }),
      }),
      { viewer: "broker" },
    );

    const map = await siteMap();
    await waitFor(() => expect(map.querySelector(`[data-mine-plot="${IDS.otherPlot}"]`)).not.toBeNull());
    expect(map.querySelector(`[data-mine-plot="${IDS.plot}"]`)).toBeNull();
  });

  it("turns Lasso on and off in Select mode, covering the map with its drawing area only while on", async () => {
    const user = userEvent.setup();
    renderPlots(
      siteHandlers({ "allocations.brokers": () => ({ brokers: [] }), "allocations.list": () => ({ allocations: [] }) }),
      { viewer: "staff", canAllocate: true },
    );
    await siteMap();

    await user.click(screen.getByRole("button", { name: "Select" }));
    const lasso = screen.getByRole("button", { name: "Lasso" });
    expect(lasso).toHaveAttribute("aria-pressed", "false");
    expect(document.querySelector('[data-layer="lasso"]')).toBeNull();

    await user.click(lasso);
    expect(lasso).toHaveAttribute("aria-pressed", "true");
    expect(document.querySelector('[data-layer="lasso"]')).not.toBeNull();

    await user.click(screen.getByRole("button", { name: "Select", pressed: true }));
    expect(document.querySelector('[data-layer="lasso"]')).toBeNull();
  });
});
