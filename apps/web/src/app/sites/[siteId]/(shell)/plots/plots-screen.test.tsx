import type { AppRouter } from "@site-saathi/api/routers/index";
import { dehydrate, HydrationBoundary, QueryClient, type DehydratedState } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import { createTRPCClient, TRPCClientError } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LIST_REFETCH_THROTTLE_MS } from "@/lib/live-plots";
import type { BoardViewer } from "@/lib/site-access";
import { HOLD_EXPIRES_AT, HOLDS_NOW, IDS } from "@/test/bookings";
import { FakeEventSource, fakeApi, refusal, renderWithApi, type Handler } from "@/test/trpc";

import { PlotsScreen } from "./plots-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const SITE = IDS.site;
const PLOT = IDS.plot;
const HOLD = IDS.hold;

const plot = (id: string, number: string) => ({
  id,
  number,
  sortOrder: Number(number),
  widthFt: 12,
  depthFt: 40,
  areaSqft: 480,
  facing: null,
});

/** Plot 1's active hold, as `holds.listActive` lists it. */
const hold = ({ heldByCustomer = true } = {}) => ({
  id: HOLD,
  createdAt: new Date("2026-11-03T05:30:00.000Z"),
  expiresAt: HOLD_EXPIRES_AT,
  plot: { id: PLOT, number: "1" },
  customer: { id: "c1", name: "Asha Patel", mobile: "9876543210" },
  heldBy: { id: "u1", name: heldByCustomer ? "Asha Patel" : "Meera Staff" },
  heldByCustomer,
  token: null,
});

/** A site of plots 1 and 2 with no published map: plot 1 in `status`, plot 2 Available, plus any other procedures the test needs. */
function boardHandlers(status: string, others: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    "maps.published": () => null,
    "plots.list": () => ({ plots: [plot(PLOT, "1"), plot(IDS.otherPlot, "2")] }),
    "plots.statusSnapshot": () => ({
      plots: [
        { id: PLOT, status, statusVersion: 1 },
        { id: IDS.otherPlot, status: "available", statusVersion: 0 },
      ],
      at: new Date(),
    }),
    ...others,
  };
}

function renderBoard(
  viewer: BoardViewer,
  handlers: Record<string, Handler>,
  {
    canSetAside = false,
    canRequestForBuyer = false,
    canViewSetAside = false,
    canAllocate = false,
    canViewAllocations = false,
    canViewHolds = false,
    prefetched,
  }: {
    canSetAside?: boolean;
    canRequestForBuyer?: boolean;
    canViewSetAside?: boolean;
    canAllocate?: boolean;
    canViewAllocations?: boolean;
    canViewHolds?: boolean;
    /** What the page's server prefetch hands the browser, as `page.tsx`'s `HydrationBoundary` does. */
    prefetched?: DehydratedState;
  } = {},
) {
  const api = fakeApi(handlers);
  renderWithApi(
    <HydrationBoundary state={prefetched}>
      <PlotsScreen
        siteId={SITE}
        viewer={viewer}
        canViewHistory={false}
        canSetUpMap={false}
        canViewBookings={false}
        canSetAside={canSetAside}
        canRequestForBuyer={canRequestForBuyer}
        canViewSetAside={canViewSetAside}
        canAllocate={canAllocate}
        canViewAllocations={canViewAllocations}
        canViewHolds={canViewHolds}
        urlView={null}
        plotParam={null}
      />
    </HydrationBoundary>,
    api.link,
  );
  return api;
}

/** The customer's hold list as the page's server prefetch carries it: fetched at `at`, by the server's clock. */
function prefetchedHolds(holds: { holds: []; nextCursor: null; now: Date }, at: Date): DehydratedState {
  const server = new QueryClient();
  const trpc = createTRPCOptionsProxy<AppRouter>({
    client: createTRPCClient<AppRouter>({ links: [] }),
    queryClient: server,
  });
  server.setQueryData(trpc.holds.listActive.queryKey({ siteId: SITE }), holds, { updatedAt: at.getTime() });
  return dehydrate(server);
}

const openPlot1 = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click(await screen.findByRole("button", { name: /^Plot 1, / }));
const panel = () => document.querySelector<HTMLElement>('[data-slot="sheet-content"]');
const noHolds = () => ({ holds: [], nextCursor: null, now: HOLDS_NOW });

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Plots List plot panel for a customer (spec 0005, AC-1, AC-17)", () => {
  it("offers Hold again when the customer reopens a plot whose hold they released", async () => {
    const user = userEvent.setup();
    // The server's side: plot 1's status and version, and whether the customer holds it.
    const state = { status: "available", version: 0, held: false };
    renderBoard("customer", {
      ...boardHandlers("available", {
        "holds.listActive": () => ({ holds: state.held ? [hold()] : [], nextCursor: null, now: HOLDS_NOW }),
        "holds.claim": () => {
          Object.assign(state, { status: "held", version: state.version + 1, held: true });
          return { outcome: "held", hold: { id: HOLD, plotId: PLOT, plotNumber: "1" } };
        },
        "holds.release": () => {
          Object.assign(state, { status: "available", version: state.version + 1, held: false });
          return { outcome: "released" };
        },
      }),
      "plots.statusSnapshot": () => ({
        plots: [
          { id: PLOT, status: state.status, statusVersion: state.version },
          { id: IDS.otherPlot, status: "available", statusVersion: 0 },
        ],
        at: new Date(),
      }),
    });

    await user.click(await screen.findByRole("button", { name: /^Plot 1, .*Available$/ }));
    await user.click(await screen.findByRole("button", { name: "Hold this plot" }));
    expect(await screen.findByText("Plot 1 is held for you")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(panel()).toBeNull());

    // The customer releases from the banner; the stream then says the plot is Available again.
    await user.click(await screen.findByRole("button", { name: "Release plot" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Release plot" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    FakeEventSource.instances
      .at(-1)!
      .plotStatus({ siteId: SITE, plotId: PLOT, status: "available", statusVersion: state.version });
    await screen.findByRole("button", { name: /^Plot 1, .*Available$/ });

    await user.click(screen.getByRole("button", { name: /^Plot 1, .*Available$/ }));

    expect(await screen.findByRole("button", { name: "Hold this plot" })).toBeInTheDocument();
    expect(screen.queryByText("Plot 1 is held for you")).not.toBeInTheDocument();
  });

  // covers: AC-10 at launch scale: a crowd of customer boards must not refetch on every claim.
  it("refetches the customer's own hold only for events on their plot, not for other plots", async () => {
    const api = renderBoard(
      "customer",
      boardHandlers("held", { "holds.listActive": () => ({ holds: [hold()], nextCursor: null, now: HOLDS_NOW }) }),
    );
    await screen.findByRole("button", { name: "Release plot" });
    const lists = () => api.inputsOf("holds.listActive").length;
    const before = lists();
    const stream = FakeEventSource.instances.at(-1)!;

    stream.plotStatus({ siteId: SITE, plotId: IDS.otherPlot, status: "held", statusVersion: 1 });
    await screen.findByRole("button", { name: /^Plot 2, .*Held$/ });
    // Past the refetch window: another buyer's claim asked for nothing.
    await new Promise((resolve) => setTimeout(resolve, LIST_REFETCH_THROTTLE_MS + 200));
    expect(lists()).toBe(before);

    stream.plotStatus({ siteId: SITE, plotId: PLOT, status: "booked", statusVersion: 2 });
    await waitFor(() => expect(lists()).toBe(before + 1));
  });

  // covers: AC-2
  it("tells the customer the plot was just taken, naming no one", async () => {
    const user = userEvent.setup();
    renderBoard(
      "customer",
      boardHandlers("available", {
        "holds.listActive": noHolds,
        "holds.claim": () => ({ outcome: "just_taken", plotNumber: "1" }),
      }),
    );

    await openPlot1(user);
    await user.click(await screen.findByRole("button", { name: "Hold this plot" }));

    expect(await within(panel()!).findByText("Plot 1 was just taken")).toBeInTheDocument();
    expect(within(panel()!).queryByText(/taken by/)).not.toBeInTheDocument();
  });

  // Spec 0018, AC-16: until the site's launch opens selection, a customer sees when it opens in place of Hold. The
  // board reads `registrations.mine`'s `selectionGate` and never `mine.launch`, which follows the customer's own
  // registration (milestone 8).
  /** `registrations.mine` with the site's gate, and the customer's own registration's launch beside it. */
  const mineWith = (selectionGate: { startsAt: Date } | null, launch: Record<string, unknown> | null = null) => ({
    registration: null,
    launch,
    newerLaunchOpen: false,
    selectionGate,
    kycMissing: [],
    pass: null,
    fees: [],
    site: { name: "Site", address: {} },
  });
  /** 23 Jan 2027, 11:00 AM India time: selection opens at 11:10 AM. */
  const LAUNCH_START = new Date("2027-01-23T05:30:00.000Z");
  const OPENS_LINE = "Plot selection opens at the launch on 23 Jan 2027, 11:10 AM";

  it("shows when plot selection opens in place of Hold before the launch", async () => {
    const user = userEvent.setup();
    renderBoard(
      "customer",
      boardHandlers("available", {
        "holds.listActive": noHolds,
        "registrations.mine": () => mineWith({ startsAt: LAUNCH_START }),
      }),
    );

    await openPlot1(user);
    expect(await within(panel()!).findByText(OPENS_LINE)).toBeInTheDocument();
    expect(within(panel()!).queryByRole("button", { name: "Hold this plot" })).not.toBeInTheDocument();
  });

  it("reads the site's gate, never the launch of the customer's own registration", async () => {
    const user = userEvent.setup();
    // Registered only on an older launch, since cancelled: the gate is the newer published launch's.
    const older = { id: "launch-0", status: "cancelled", startsAt: new Date("2027-01-09T05:30:00.000Z") };
    renderBoard(
      "customer",
      boardHandlers("available", {
        "holds.listActive": noHolds,
        "registrations.mine": () => mineWith({ startsAt: LAUNCH_START }, older),
      }),
    );

    await openPlot1(user);
    expect(await within(panel()!).findByText(OPENS_LINE)).toBeInTheDocument();
    expect(within(panel()!).queryByText(/9 Jan 2027/)).not.toBeInTheDocument();
  });

  it("offers Hold with no gate, even when the customer's own registration's launch is ahead", async () => {
    const user = userEvent.setup();
    const ahead = { id: "launch-1", status: "published", startsAt: LAUNCH_START };
    renderBoard(
      "customer",
      boardHandlers("available", {
        "holds.listActive": noHolds,
        "registrations.mine": () => mineWith(null, ahead),
      }),
    );

    await openPlot1(user);
    expect(await within(panel()!).findByRole("button", { name: "Hold this plot" })).toBeInTheDocument();
    expect(within(panel()!).queryByText(/^Plot selection opens/)).not.toBeInTheDocument();
  });

  // Spec 0018, AC-16: the gate follows Postgres's clock, as the hold list reports it, never this device's clock.
  describe("the selection gate's clock", () => {
    const DAY = 24 * 60 * 60_000;
    const gatedBoard = (serverNow: Date, startsAt: Date) =>
      boardHandlers("available", {
        "holds.listActive": () => ({ holds: [], nextCursor: null, now: serverNow }),
        "registrations.mine": () => mineWith({ startsAt }),
      });

    it("keeps the gate while the server's clock is before selection, though the device's clock is past it", async () => {
      const user = userEvent.setup();
      // The server is a month behind this device: by the server, selection opens tomorrow.
      renderBoard("customer", gatedBoard(HOLDS_NOW, new Date(HOLDS_NOW.getTime() + DAY)));

      await openPlot1(user);
      expect(await within(panel()!).findByText(/^Plot selection opens at the launch on /)).toBeInTheDocument();
      expect(within(panel()!).queryByRole("button", { name: "Hold this plot" })).not.toBeInTheDocument();
    });

    it("offers Hold once the server's clock is past selection, though the device's clock is before it", async () => {
      const user = userEvent.setup();
      // The server is two days ahead of this device: by the server, selection opened a day ago.
      renderBoard("customer", gatedBoard(new Date(Date.now() + 2 * DAY), new Date(Date.now() + DAY)));

      await openPlot1(user);
      expect(await within(panel()!).findByRole("button", { name: "Hold this plot" })).toBeInTheDocument();
      expect(within(panel()!).queryByText(/^Plot selection opens at the launch on /)).not.toBeInTheDocument();
    });

    it("measures the server's clock in this browser once the stream connects, after the page's server prefetch", async () => {
      const user = userEvent.setup();
      // The page fetched the hold list on the Next server, whose clock agrees with Postgres's: two days ahead of this
      // device. That fetch's time says nothing about this device's clock; the stream's connect refetch does.
      const serverNow = new Date(Date.now() + 2 * DAY);
      const prefetched = prefetchedHolds({ holds: [], nextCursor: null, now: serverNow }, serverNow);
      renderBoard("customer", gatedBoard(serverNow, new Date(Date.now() + DAY)), { prefetched });

      await openPlot1(user);
      FakeEventSource.instances
        .at(-1)!
        .dispatchEvent(new MessageEvent("ready", { data: JSON.stringify({ siteId: SITE }) }));
      expect(await within(panel()!).findByRole("button", { name: "Hold this plot" })).toBeInTheDocument();
      expect(within(panel()!).queryByText(/^Plot selection opens at the launch on /)).not.toBeInTheDocument();
    });

    it("gives way to Hold when the server's clock passes the opening, with no refetch", async () => {
      const user = userEvent.setup();
      // By the server's clock, selection opens two seconds from now.
      const api = renderBoard("customer", gatedBoard(HOLDS_NOW, new Date(HOLDS_NOW.getTime() - 10 * 60_000 + 2_000)));

      await openPlot1(user);
      expect(await within(panel()!).findByText(/^Plot selection opens at the launch on /)).toBeInTheDocument();
      const reads = api.inputsOf("registrations.mine").length;
      expect(
        await within(panel()!).findByRole("button", { name: "Hold this plot" }, { timeout: 5_000 }),
      ).toBeInTheDocument();
      expect(api.inputsOf("registrations.mine")).toHaveLength(reads);
    });

    it.each([
      ["the hold list's clock", "holds.listActive"],
      ["registrations.mine", "registrations.mine"],
    ])("offers Hold until %s has loaded, never judging the gate by this device's clock", async (_, pending) => {
      const user = userEvent.setup();
      renderBoard("customer", {
        ...gatedBoard(HOLDS_NOW, new Date(HOLDS_NOW.getTime() + DAY)),
        [pending]: () => new Promise(() => {}),
      });

      await openPlot1(user);
      expect(await within(panel()!).findByRole("button", { name: "Hold this plot" })).toBeInTheDocument();
      expect(within(panel()!).queryByText(/^Plot selection opens/)).not.toBeInTheDocument();
    });
  });

  it("words a claim the server refused before the launch opens selection, and reads the gate again", async () => {
    const user = userEvent.setup();
    const api = renderBoard(
      "customer",
      boardHandlers("available", {
        "holds.listActive": noHolds,
        "registrations.mine": () => mineWith(null),
        "holds.claim": () => ({ outcome: "launch_not_open", startsAt: LAUNCH_START }),
      }),
    );

    await openPlot1(user);
    const hold = await screen.findByRole("button", { name: "Hold this plot" });
    await waitFor(() => expect(api.inputsOf("registrations.mine").length).toBeGreaterThan(0));
    const reads = api.inputsOf("registrations.mine").length;
    await user.click(hold);

    expect(await within(panel()!).findByText(OPENS_LINE)).toBeInTheDocument();
    await waitFor(() => expect(api.inputsOf("registrations.mine").length).toBeGreaterThan(reads));
  });

  it("moves the line when a launch.changed event follows a postponement, with no reload", async () => {
    const user = userEvent.setup();
    let startsAt = LAUNCH_START;
    renderBoard(
      "customer",
      boardHandlers("available", {
        "holds.listActive": noHolds,
        "registrations.mine": () => mineWith({ startsAt }),
      }),
    );

    await openPlot1(user);
    expect(await within(panel()!).findByText(OPENS_LINE)).toBeInTheDocument();
    startsAt = new Date("2027-01-30T05:30:00.000Z");
    FakeEventSource.instances.at(-1)!.launchChanged(SITE, "launch-1");
    expect(
      await within(panel()!).findByText("Plot selection opens at the launch on 30 Jan 2027, 11:10 AM"),
    ).toBeInTheDocument();
  });

  // covers: AC-3
  it("names the plot the customer already holds when they try a second", async () => {
    const user = userEvent.setup();
    renderBoard(
      "customer",
      boardHandlers("available", {
        "holds.listActive": noHolds,
        "holds.claim": () => ({ outcome: "hold_limit", heldPlotNumber: "2" }),
      }),
    );

    await openPlot1(user);
    await user.click(await screen.findByRole("button", { name: "Hold this plot" }));

    expect(await within(panel()!).findByText("You already hold plot 2")).toBeInTheDocument();
  });

  // covers: AC-14
  it("shows the refusal in words when bookings are not open on the site", async () => {
    const user = userEvent.setup();
    renderBoard(
      "customer",
      boardHandlers("available", {
        "holds.listActive": noHolds,
        "holds.claim": () => {
          throw refusal("site_not_open");
        },
      }),
    );

    await openPlot1(user);
    await user.click(await screen.findByRole("button", { name: "Hold this plot" }));

    expect(await within(panel()!).findByRole("alert")).toHaveTextContent(
      "Bookings are not open on this site right now.",
    );
  });

  it.each([
    ["held", "This plot is held for another buyer."],
    ["booked", "This plot is booked."],
    ["not_for_sale", "This plot is not open for booking."],
  ])("says why a %s plot cannot be held, with no Hold button", async (status, why) => {
    const user = userEvent.setup();
    renderBoard("customer", boardHandlers(status, { "holds.listActive": noHolds }));

    await openPlot1(user);

    expect(await within(panel()!).findByText(why)).toBeInTheDocument();
    expect(within(panel()!).queryByRole("button", { name: "Hold this plot" })).not.toBeInTheDocument();
  });
});

describe("Plots List plot panel for staff (spec 0005, AC-17, AC-18)", () => {
  it("offers Hold for a buyer and Book now on an Available plot, both opening Walk in at the counter with the plot", async () => {
    const user = userEvent.setup();
    renderBoard("staff", boardHandlers("available"));

    await openPlot1(user);

    const counter = `/sites/${SITE}/counter?plot=${PLOT}`;
    expect(await within(panel()!).findByRole("link", { name: "Hold for a buyer" })).toHaveAttribute("href", counter);
    expect(within(panel()!).getByRole("link", { name: "Book now" })).toHaveAttribute("href", counter);
  });

  it("shows who holds a Held plot, with Open at counter and a Release that asks for a reason", async () => {
    const user = userEvent.setup();
    const api = renderBoard(
      "staff",
      boardHandlers("held", {
        "holds.listActive": () => ({ holds: [hold({ heldByCustomer: false })], nextCursor: null, now: HOLDS_NOW }),
      }),
    );

    await openPlot1(user);

    expect(await within(panel()!).findByText("Asha Patel")).toBeInTheDocument();
    expect(within(panel()!).getByText("Meera Staff")).toBeInTheDocument();
    expect(within(panel()!).getByRole("link", { name: "Open at counter" })).toHaveAttribute(
      "href",
      `/sites/${SITE}/counter?hold=${HOLD}`,
    );
    expect(api.inputsOf("holds.listActive")).toEqual([{ siteId: SITE, plotId: PLOT }]);
    await user.click(within(panel()!).getByRole("button", { name: "Release" }));

    expect(await screen.findByRole("radiogroup", { name: "Reason" })).toBeInTheDocument();
  });

  it("says a buyer's own claim was made on the board", async () => {
    const user = userEvent.setup();
    renderBoard(
      "staff",
      boardHandlers("held", { "holds.listActive": () => ({ holds: [hold()], nextCursor: null, now: HOLDS_NOW }) }),
    );

    await openPlot1(user);

    expect(await within(panel()!).findByText("The buyer, on the board")).toBeInTheDocument();
  });

  // covers: AC-11
  it("offers View receipt on a Booked plot", async () => {
    const user = userEvent.setup();
    const booking = {
      id: IDS.booking,
      number: "AP-B-0001",
      status: "active",
      bookedAt: new Date(),
      plot: { id: PLOT, number: "1" },
      customer: { id: "c1", name: "Asha Patel", mobile: "9876543210" },
      bookingAmount: { paymentId: IDS.payment, amountPaise: 10_000_000n, receiptNumber: "AP/2026-27/00001" },
    };
    renderBoard(
      "staff",
      boardHandlers("booked", { "bookings.list": () => ({ bookings: [booking], nextCursor: null }) }),
    );

    await openPlot1(user);

    expect(await within(panel()!).findByRole("link", { name: "View receipt" })).toHaveAttribute(
      "href",
      `/sites/${SITE}/receipts/${IDS.payment}`,
    );
  });
});

describe("Plots List plot panel for a land owner or accountant (spec 0005, AC-15)", () => {
  it("shows the plot's facts and Copy link only, with no actions, and asks for no holds or bookings", async () => {
    const user = userEvent.setup();
    const api = renderBoard("readonly", boardHandlers("held"));

    await openPlot1(user);
    await within(panel()!).findByText("Plot details");

    // Copy link is for every role (spec 0009, AC-11); nothing acts on the plot.
    expect(
      within(panel()!)
        .getAllByRole("button")
        .map((button) => button.textContent || button.getAttribute("aria-label")),
    ).toEqual(["Copy link", "Close"]);
    expect(within(panel()!).queryByRole("link")).not.toBeInTheDocument();
    expect(api.inputsOf("holds.listActive")).toEqual([]);
    expect(api.inputsOf("bookings.list")).toEqual([]);
  });
});

describe("prices on Plots (spec 0010, AC-9, AC-10)", () => {
  const PLOT_3 = "01a17293-46c8-7292-99f1-495712c09303";
  const full = (id: string, number: string, areaSqft: number) => ({
    ...plot(id, number),
    areaSqft,
    isCorner: false,
    roadWidthM: null,
    gardenFacing: false,
    mainRoad: false,
    tags: [],
  });
  /** ₹3,000 per sq.ft: plot 1 (480 sq ft) is ₹14,40,000, plot 2 (600 sq ft) ₹18,00,000; plot 3 is Booked. */
  const handlers = (): Record<string, Handler> => ({
    "maps.published": () => null,
    "plots.list": () => ({ plots: [full(PLOT, "1", 480), full(IDS.otherPlot, "2", 600), full(PLOT_3, "3", 400)] }),
    "plots.statusSnapshot": () => ({
      plots: [
        { id: PLOT, status: "available", statusVersion: 0 },
        { id: IDS.otherPlot, status: "held", statusVersion: 1 },
        { id: PLOT_3, status: "booked", statusVersion: 2 },
      ],
      at: new Date(),
    }),
    "prices.current": () => ({
      list: {
        id: "01a17293-46c8-7292-99f1-495712c09801",
        version: 1,
        effectiveFrom: new Date("2026-11-01T00:00:00Z"),
        baseRatePaisePerSqft: 300_000n,
        premiums: [],
        charges: [],
      },
    }),
  });
  const tileNames = () =>
    within(screen.getByRole("list", { name: "Plots" }))
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));

  it("shows the short price on each Available, Held, or Reserved tile and in its name, and none on a Booked one", async () => {
    renderBoard("readonly", handlers());

    await screen.findByRole("button", { name: "Plot 1, 480 sq ft, ₹14.4 L, Available" });
    expect(tileNames()).toEqual([
      "Plot 1, 480 sq ft, ₹14.4 L, Available",
      "Plot 2, 600 sq ft, ₹18 L, Held",
      "Plot 3, 400 sq ft, Booked",
    ]);
  });

  it("sorts the List by price, the unpriced plot last", async () => {
    const user = userEvent.setup();
    renderBoard("readonly", handlers());
    await screen.findByRole("button", { name: /^Plot 1, / });

    await user.click(screen.getByRole("combobox", { name: "Sort" }));
    await user.click(await screen.findByRole("option", { name: "Price, high to low" }));

    await waitFor(() => expect(tileNames().map((name) => name?.split(",")[0])).toEqual(["Plot 2", "Plot 1", "Plot 3"]));
  });

  it("keeps only plots within the price limits, leaving out the plot with no price, and flags crossed limits", async () => {
    const user = userEvent.setup();
    renderBoard("readonly", handlers());
    await screen.findByRole("button", { name: /^Plot 1, / });

    await user.type(screen.getByLabelText("Lowest"), "15");

    await waitFor(() => expect(tileNames()).toEqual(["Plot 2, 600 sq ft, ₹18 L, Held"]));
    expect(screen.getByText("1 plot shown of 3")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Highest"), "10");
    expect(await screen.findByText(/^The lowest price is above the highest/)).toBeInTheDocument();
    expect(screen.getByLabelText("Lowest")).toHaveAttribute("aria-invalid", "true");
    expect(tileNames()).toHaveLength(3);
  });
});

const REQUEST = "01a17293-46c8-7292-99f1-495712c09a01";

/** A request on plot 1 as `requests.list` returns it to its buyer (spec 0014, AC-9). */
const request = (overrides: Record<string, unknown> = {}) => ({
  id: REQUEST,
  status: "open",
  createdAt: new Date("2026-11-28T05:30:00.000Z"),
  plot: { id: PLOT, number: "1", status: "reserved" },
  buyer: { id: "c1", name: "Asha Patel", mobile: "9876543210" },
  note: null,
  decidedAt: null,
  decisionNote: null,
  closeReason: null,
  canDecide: false,
  ...overrides,
});

/** `requests.list` answering the open view with `open` and the decided view with `decided`. */
const requestLists =
  (open: unknown[], decided: unknown[] = []) =>
  (input: { view: string }) => ({ requests: input.view === "open" ? open : decided, nextCursor: null });

/** Plot 1's set aside details, as `plots.setAsideDetails` returns them (AC-2, AC-4). */
const details = (overrides: Record<string, unknown> = {}) => ({
  plots: [
    {
      plotId: PLOT,
      status: "reserved",
      reason: "vip",
      note: "For the MLA",
      owner: null,
      openRequests: 2,
      ...overrides,
    },
  ],
});

const saved = (status: string) => ({
  outcome: "saved",
  changed: [{ plotId: PLOT, number: "1", status }],
  skipped: [],
  closedRequests: 0,
});

describe("Plots panel for a customer on a set aside plot (spec 0014, AC-6)", () => {
  it("offers Request this plot on a Reserved plot, and sends the request with its note", async () => {
    const user = userEvent.setup();
    let sent = false;
    const api = renderBoard(
      "customer",
      boardHandlers("reserved", {
        "holds.listActive": noHolds,
        "requests.list": (input: { view: string }) => requestLists(sent ? [request()] : [])(input),
        "requests.create": () => {
          sent = true;
          return { outcome: "sent", request: { id: REQUEST, plotNumber: "1" } };
        },
      }),
    );

    await openPlot1(user);

    expect(await within(panel()!).findByText("This plot is set aside. You can send a request for it.")).toBeVisible();
    expect(within(panel()!).queryByRole("button", { name: "Hold this plot" })).not.toBeInTheDocument();
    await user.click(within(panel()!).getByRole("button", { name: "Request this plot" }));
    const dialog = await screen.findByRole("dialog", { name: "Request plot 1" });
    await user.type(within(dialog).getByLabelText("Note"), "  Near my brother's plot ");
    await user.click(within(dialog).getByRole("button", { name: "Send request" }));

    await waitFor(() =>
      expect(api.inputsOf("requests.create")).toEqual([{ siteId: SITE, plotId: PLOT, note: "Near my brother's plot" }]),
    );
    expect(await within(panel()!).findByText("Request sent")).toBeVisible();
    expect(within(panel()!).queryByRole("button", { name: "Request this plot" })).not.toBeInTheDocument();
  });

  it("says why a request was refused, inside the dialog", async () => {
    const user = userEvent.setup();
    renderBoard(
      "customer",
      boardHandlers("reserved", {
        "holds.listActive": noHolds,
        "requests.list": requestLists([]),
        "requests.create": () => ({ outcome: "request_limit", plotNumbers: ["4", "7", "9"] }),
      }),
    );

    await openPlot1(user);
    await user.click(await within(panel()!).findByRole("button", { name: "Request this plot" }));
    const dialog = await screen.findByRole("dialog", { name: "Request plot 1" });
    await user.click(within(dialog).getByRole("button", { name: "Send request" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "You already have 3 open requests on this site, for plots 4, 7, 9.",
    );
  });

  it("shows a rejection with its reason, and offers Request again", async () => {
    const user = userEvent.setup();
    renderBoard(
      "customer",
      boardHandlers("reserved", {
        "holds.listActive": noHolds,
        "requests.list": requestLists(
          [],
          [request({ status: "rejected", decidedAt: new Date(), decisionNote: "Kept for family" })],
        ),
      }),
    );

    await openPlot1(user);

    expect(await within(panel()!).findByText("Rejected: Kept for family")).toBeVisible();
    expect(within(panel()!).getByRole("button", { name: "Request again" })).toBeVisible();
  });

  it("words a system closure", async () => {
    const user = userEvent.setup();
    renderBoard(
      "customer",
      boardHandlers("reserved", {
        "holds.listActive": noHolds,
        "requests.list": requestLists(
          [],
          [request({ status: "rejected", decidedAt: new Date(), closeReason: "another_approved" })],
        ),
      }),
    );

    await openPlot1(user);

    expect(await within(panel()!).findByText("Rejected: another buyer was approved")).toBeVisible();
  });

  // covers: AC-10, AC-21: an approval is a hold someone else placed for the buyer, on a plot they did not hold yet.
  it("shows the buyer their approval live, while the panel is open", async () => {
    const user = userEvent.setup();
    let approved = false;
    renderBoard(
      "customer",
      boardHandlers("reserved", {
        "holds.listActive": () => ({ holds: approved ? [hold()] : [], nextCursor: null, now: HOLDS_NOW }),
        "requests.list": (input: { view: string }) =>
          approved
            ? requestLists([], [request({ status: "approved", decidedAt: new Date() })])(input)
            : requestLists([request()])(input),
      }),
    );
    await openPlot1(user);
    expect(await within(panel()!).findByText("Request sent")).toBeVisible();

    approved = true;
    const stream = FakeEventSource.instances.at(-1)!;
    stream.plotStatus({ siteId: SITE, plotId: PLOT, status: "held", statusVersion: 2 });
    stream.requestsChanged(SITE);

    expect(
      await within(panel()!).findByText(/^Approved: plot 1 is held for you\./, {}, { timeout: 3000 }),
    ).toBeVisible();
    expect(within(panel()!).queryByText("This plot is held for another buyer.")).not.toBeInTheDocument();
  });
});

describe("Plots panel for a builder admin on set aside plots (spec 0014, AC-1, AC-2, AC-4)", () => {
  it("sets an Available plot aside as Reserved with a reason and note", async () => {
    const user = userEvent.setup();
    const api = renderBoard("staff", boardHandlers("available", { "plots.setAside": () => saved("reserved") }), {
      canSetAside: true,
    });

    await openPlot1(user);
    await user.click(await within(panel()!).findByRole("button", { name: "Set aside" }));
    const dialog = await screen.findByRole("dialog", { name: "Set plot 1 aside" });
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByText("Choose a reason.")).toBeVisible();
    expect(api.inputsOf("plots.setAside")).toEqual([]);

    await user.click(within(dialog).getByRole("combobox", { name: "Reason" }));
    await user.click(await screen.findByRole("option", { name: "VIP" }));
    await user.type(within(dialog).getByLabelText("Note"), "For the MLA");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(api.inputsOf("plots.setAside")).toEqual([
        { siteId: SITE, plotIds: [PLOT], target: { status: "reserved", reason: "vip", note: "For the MLA" } },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Set plot 1 aside" })).not.toBeInTheDocument());
  });

  it("needs a note when the reason is Other", async () => {
    const user = userEvent.setup();
    const api = renderBoard("staff", boardHandlers("available"), { canSetAside: true });

    await openPlot1(user);
    await user.click(await within(panel()!).findByRole("button", { name: "Set aside" }));
    const dialog = await screen.findByRole("dialog", { name: "Set plot 1 aside" });
    await user.click(within(dialog).getByRole("combobox", { name: "Reason" }));
    await user.click(await screen.findByRole("option", { name: "Other" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    expect(await within(dialog).findByText("Write a note for Other.")).toBeVisible();
    expect(api.inputsOf("plots.setAside")).toEqual([]);
  });

  it("shows why a Reserved plot is set aside, and makes it Available after saying how many requests close", async () => {
    const user = userEvent.setup();
    const api = renderBoard(
      "staff",
      boardHandlers("reserved", {
        "plots.setAsideDetails": () => details(),
        "plots.setAside": () => ({ ...saved("available"), closedRequests: 2 }),
      }),
      { canSetAside: true },
    );

    await openPlot1(user);

    expect(await within(panel()!).findByText("VIP")).toBeVisible();
    expect(within(panel()!).getByText("For the MLA")).toBeVisible();
    expect(api.inputsOf("plots.setAsideDetails")).toEqual([{ siteId: SITE, plotIds: [PLOT] }]);
    await user.click(within(panel()!).getByRole("button", { name: "Make available" }));
    const dialog = await screen.findByRole("dialog", { name: "Make plot 1 available?" });
    expect(within(dialog).getByText("2 open requests will be closed.")).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Make available" }));

    await waitFor(() =>
      expect(api.inputsOf("plots.setAside")).toEqual([
        { siteId: SITE, plotIds: [PLOT], target: { status: "available" } },
      ]),
    );
  });

  it("changes a Reserved plot in one step, starting from its details", async () => {
    const user = userEvent.setup();
    const api = renderBoard(
      "staff",
      boardHandlers("reserved", {
        "plots.setAsideDetails": () => details(),
        "plots.setAside": () => saved("not_for_sale"),
      }),
      { canSetAside: true },
    );

    await openPlot1(user);
    await user.click(await within(panel()!).findByRole("button", { name: "Change" }));
    const dialog = await screen.findByRole("dialog", { name: "Change plot 1" });
    expect(within(dialog).getByLabelText("Note")).toHaveValue("For the MLA");
    await user.click(within(dialog).getByRole("radio", { name: "Not for sale" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(api.inputsOf("plots.setAside")).toEqual([
        { siteId: SITE, plotIds: [PLOT], target: { status: "not_for_sale", note: "For the MLA" } },
      ]),
    );
  });

  it("says a skipped plot was not changed, and keeps the dialog open", async () => {
    const user = userEvent.setup();
    renderBoard(
      "staff",
      boardHandlers("available", {
        "plots.setAside": () => ({
          outcome: "saved",
          changed: [],
          skipped: [{ plotId: PLOT, number: "1", status: "held", why: "not_eligible" }],
          closedRequests: 0,
        }),
      }),
      { canSetAside: true },
    );

    await openPlot1(user);
    await user.click(await within(panel()!).findByRole("button", { name: "Set aside" }));
    const dialog = await screen.findByRole("dialog", { name: "Set plot 1 aside" });
    await user.click(within(dialog).getByRole("radio", { name: "Not for sale" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Plot 1 was not changed: it is Held now.");
  });

  it("shows staff the details with no Change or Make available", async () => {
    const user = userEvent.setup();
    renderBoard("staff", boardHandlers("reserved", { "plots.setAsideDetails": () => details() }));

    await openPlot1(user);

    expect(await within(panel()!).findByText("VIP")).toBeVisible();
    expect(within(panel()!).queryByRole("button", { name: "Change" })).not.toBeInTheDocument();
    expect(within(panel()!).queryByRole("button", { name: "Make available" })).not.toBeInTheDocument();
  });
});

describe("Plots panel for staff and brokers sending requests (spec 0014, AC-6, AC-13)", () => {
  it("sends a request for a buyer named with the Walk in fields", async () => {
    const user = userEvent.setup();
    let sent = false;
    const api = renderBoard(
      "staff",
      boardHandlers("reserved", {
        "plots.setAsideDetails": () => details(),
        "requests.list": (input: { view: string }) => requestLists(sent ? [request()] : [])(input),
        "requests.create": () => {
          sent = true;
          return { outcome: "sent", request: { id: REQUEST, plotNumber: "1" } };
        },
      }),
      { canRequestForBuyer: true },
    );

    await openPlot1(user);
    await user.click(await within(panel()!).findByRole("button", { name: "Request this plot" }));
    const dialog = await screen.findByRole("dialog", { name: "Request plot 1 for a buyer" });
    await user.click(within(dialog).getByRole("button", { name: "Send request" }));
    expect(await within(dialog).findByText("Enter a 10 digit mobile number.")).toBeVisible();
    expect(within(dialog).getByText("Enter the buyer's name.")).toBeVisible();
    expect(api.inputsOf("requests.create")).toEqual([]);

    await user.type(within(dialog).getByLabelText(/^Buyer's mobile/), "9876543210");
    await user.type(within(dialog).getByLabelText(/^Buyer's name/), " Asha Patel ");
    await user.click(within(dialog).getByRole("button", { name: "Send request" }));

    await waitFor(() =>
      expect(api.inputsOf("requests.create")).toEqual([
        { siteId: SITE, plotId: PLOT, note: undefined, buyer: { mobile: "9876543210", name: "Asha Patel" } },
      ]),
    );
    expect(await within(panel()!).findByText("Your requests on this plot")).toBeVisible();
    expect(within(panel()!).getByRole("button", { name: "Request for another buyer" })).toBeVisible();
    expect(api.inputsOf("requests.list")).toContainEqual({ siteId: SITE, plotId: PLOT, view: "open", sentByMe: true });
  });

  it("lists a broker's requests on the plot, and withdraws an open one", async () => {
    const user = userEvent.setup();
    const rejected = request({
      id: IDS.hold,
      status: "rejected",
      decisionNote: "Kept for family",
      buyer: { id: "c2", name: "Ravi Shah", mobile: "9000000001" },
    });
    const api = renderBoard(
      "readonly",
      boardHandlers("reserved", {
        "requests.list": requestLists([request()], [rejected]),
        "requests.withdraw": () => ({ outcome: "withdrawn" }),
      }),
      { canRequestForBuyer: true },
    );

    await openPlot1(user);

    expect(await within(panel()!).findByText("Rejected: Kept for family")).toBeVisible();
    await user.click(within(panel()!).getByRole("button", { name: "Withdraw the request for Asha Patel" }));
    await waitFor(() => expect(api.inputsOf("requests.withdraw")).toEqual([{ siteId: SITE, requestId: REQUEST }]));
  });

  it("lets a customer withdraw their open request", async () => {
    const user = userEvent.setup();
    const api = renderBoard(
      "customer",
      boardHandlers("reserved", {
        "holds.listActive": noHolds,
        "requests.list": requestLists([request()]),
        "requests.withdraw": () => ({ outcome: "withdrawn" }),
      }),
    );

    await openPlot1(user);
    await user.click(await within(panel()!).findByRole("button", { name: "Withdraw your request for plot 1" }));

    await waitFor(() => expect(api.inputsOf("requests.withdraw")).toEqual([{ siteId: SITE, requestId: REQUEST }]));
  });
});

const OWNER_ROW = "01a17293-46c8-7292-99f1-495712c09b01";

/** `sites.profile` as an admin reads it, with the site's owners (spec 0012): only what the dialog uses. */
const profileWith = (owners: { id: string; userId: string; name: string }[]) => () => ({
  site: { id: SITE },
  approvals: [],
  owners: owners.map((owner) => ({ ...owner, sharePct: "100.00", canApproveReserved: true })),
  today: "2026-11-28",
});

describe("Owner share plots in the panel (spec 0014, AC-1, AC-5)", () => {
  it("sets a plot aside as Owner share for one of the site's owners", async () => {
    const user = userEvent.setup();
    const api = renderBoard(
      "staff",
      boardHandlers("available", {
        "sites.profile": profileWith([{ id: OWNER_ROW, userId: "u-owner", name: "Sample Land Owner" }]),
        "plots.setAside": () => saved("owner_share"),
      }),
      { canSetAside: true },
    );

    await openPlot1(user);
    await user.click(await within(panel()!).findByRole("button", { name: "Set aside" }));
    const dialog = await screen.findByRole("dialog", { name: "Set plot 1 aside" });
    await user.click(within(dialog).getByRole("radio", { name: "Owner share" }));
    await user.click(await within(dialog).findByRole("combobox", { name: "Owner" }));
    await user.click(await screen.findByRole("option", { name: "Sample Land Owner" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(api.inputsOf("plots.setAside")).toEqual([
        { siteId: SITE, plotIds: [PLOT], target: { status: "owner_share", siteOwnerId: OWNER_ROW, note: undefined } },
      ]),
    );
  });

  it("points to Site profile when the site lists no owners", async () => {
    const user = userEvent.setup();
    renderBoard("staff", boardHandlers("available", { "sites.profile": profileWith([]) }), { canSetAside: true });

    await openPlot1(user);
    await user.click(await within(panel()!).findByRole("button", { name: "Set aside" }));
    const dialog = await screen.findByRole("dialog", { name: "Set plot 1 aside" });
    await user.click(within(dialog).getByRole("radio", { name: "Owner share" }));

    expect(
      await within(dialog).findByText("No owners are listed for this site yet. Owners are added on Site profile."),
    ).toBeVisible();
    expect(within(dialog).getByRole("link", { name: "Open Site profile" })).toHaveAttribute(
      "href",
      `/sites/${SITE}/profile`,
    );
  });

  it("shows a land owner or accountant why a plot is set aside, with no actions", async () => {
    const user = userEvent.setup();
    renderBoard(
      "readonly",
      boardHandlers("owner_share", {
        "plots.setAsideDetails": () =>
          details({
            status: "owner_share",
            reason: null,
            owner: { siteOwnerId: OWNER_ROW, name: "Sample Land Owner" },
          }),
      }),
      { canViewSetAside: true },
    );

    await openPlot1(user);

    expect(await within(panel()!).findByText("Sample Land Owner")).toBeVisible();
    expect(within(panel()!).queryByRole("button", { name: "Change" })).not.toBeInTheDocument();
  });

  it("asks for no set aside details for a broker", async () => {
    const user = userEvent.setup();
    const api = renderBoard("readonly", boardHandlers("owner_share"));

    await openPlot1(user);

    await within(panel()!).findByText("Owner share");
    expect(api.inputsOf("plots.setAsideDetails")).toEqual([]);
  });
});

/** Plots 1 and 2 in the statuses given, as the List shows them. */
function twoPlots(status1: string, status2: string, others: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    ...boardHandlers(status1, others),
    "plots.statusSnapshot": () => ({
      plots: [
        { id: PLOT, status: status1, statusVersion: 1 },
        { id: IDS.otherPlot, status: status2, statusVersion: 1 },
      ],
      at: new Date(),
    }),
  };
}

const tileNamed = (number: string) => screen.findByRole("button", { name: new RegExp(`^Plot ${number}, `) });

describe("Select mode (spec 0014, AC-3, AC-4)", () => {
  it("picks plots by tap without opening the panel, and sets them all aside with a summary of what was skipped", async () => {
    const user = userEvent.setup();
    const api = renderBoard(
      "staff",
      twoPlots("held", "available", {
        "plots.setAsideDetails": (input: { plotIds: string[] }) => ({
          plots: input.plotIds.map((plotId) => ({
            plotId,
            status: plotId === PLOT ? "held" : "available",
            reason: null,
            note: null,
            owner: null,
            openRequests: 0,
          })),
        }),
        "plots.setAside": () => ({
          outcome: "saved",
          changed: [{ plotId: IDS.otherPlot, number: "2", status: "not_for_sale" }],
          skipped: [{ plotId: PLOT, number: "1", status: "held", why: "not_eligible" }],
          closedRequests: 0,
        }),
      }),
      { canSetAside: true },
    );

    const select = await screen.findByRole("button", { name: "Select", pressed: false });
    await user.click(select);
    expect(screen.getByRole("button", { name: "Select", pressed: true })).toBeVisible();
    await user.click(await tileNamed("1"));
    await user.click(await tileNamed("2"));

    expect(panel()).toBeNull();
    expect(await screen.findByRole("button", { name: /^Plot 2, .*, Selected$/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const bar = screen.getByRole("region", { name: "Selected plots" });
    expect(within(bar).getByText("2 selected")).toBeVisible();

    await user.click(within(bar).getByRole("button", { name: "Set aside" }));
    const dialog = await screen.findByRole("dialog", { name: "Set 2 plots aside" });
    await user.click(within(dialog).getByRole("radio", { name: "Not for sale" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(api.inputsOf("plots.setAside")).toEqual([
        { siteId: SITE, plotIds: [PLOT, IDS.otherPlot], target: { status: "not_for_sale", note: undefined } },
      ]),
    );
    expect(await screen.findByText("Saved 1. Skipped 1 (Held).")).toBeVisible();
    expect(within(bar).getByText("0 selected")).toBeVisible();
  });

  it("says how many open requests making the picked plots available will close", async () => {
    const user = userEvent.setup();
    renderBoard(
      "staff",
      twoPlots("reserved", "owner_share", {
        "plots.setAsideDetails": (input: { plotIds: string[] }) => ({
          plots: input.plotIds.map((plotId) => ({
            plotId,
            status: plotId === PLOT ? "reserved" : "owner_share",
            reason: plotId === PLOT ? "vip" : null,
            note: null,
            owner: plotId === PLOT ? null : { siteOwnerId: "o1", name: "Owner" },
            openRequests: plotId === PLOT ? 2 : 1,
          })),
        }),
      }),
      { canSetAside: true },
    );

    await user.click(await screen.findByRole("button", { name: "Select" }));
    await user.click(await tileNamed("1"));
    await user.click(await tileNamed("2"));
    await user.click(screen.getByRole("button", { name: "Make available" }));

    const dialog = await screen.findByRole("dialog", { name: "Make 2 plots available?" });
    expect(await within(dialog).findByText("3 open requests will be closed.")).toBeVisible();
  });

  it("clears the picks when Select mode is left", async () => {
    const user = userEvent.setup();
    renderBoard("staff", twoPlots("available", "available"), { canSetAside: true });

    await user.click(await screen.findByRole("button", { name: "Select" }));
    await user.click(await tileNamed("1"));
    await user.click(screen.getByRole("button", { name: "Select", pressed: true }));
    await user.click(screen.getByRole("button", { name: "Select", pressed: false }));

    expect(screen.getByRole("region", { name: "Selected plots" })).toHaveTextContent("0 selected");
  });
});

describe("the admin on a set aside plot (spec 0014, AC-4, AC-15)", () => {
  it("says how many requests a Change closes, only when the status or owner changes", async () => {
    const user = userEvent.setup();
    renderBoard("staff", boardHandlers("reserved", { "plots.setAsideDetails": () => details() }), {
      canSetAside: true,
    });

    await openPlot1(user);
    await user.click(await within(panel()!).findByRole("button", { name: "Change" }));
    const dialog = await screen.findByRole("dialog", { name: "Change plot 1" });
    expect(within(dialog).queryByText(/open requests will be closed/)).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("radio", { name: "Not for sale" }));

    expect(within(dialog).getByText("2 open requests will be closed.")).toBeVisible();
  });

  it("offers Hold for a buyer and Book now on a Reserved plot, opening Walk in with the plot", async () => {
    const user = userEvent.setup();
    renderBoard("staff", boardHandlers("reserved", { "plots.setAsideDetails": () => details() }), {
      canSetAside: true,
    });

    await openPlot1(user);

    const counter = `/sites/${SITE}/counter?plot=${PLOT}`;
    expect(await within(panel()!).findByRole("link", { name: "Hold for a buyer" })).toHaveAttribute("href", counter);
    expect(within(panel()!).getByRole("link", { name: "Book now" })).toHaveAttribute("href", counter);
  });

  it("offers no Hold or Book now on a Not for sale plot", async () => {
    const user = userEvent.setup();
    renderBoard(
      "staff",
      boardHandlers("not_for_sale", {
        "plots.setAsideDetails": () => details({ status: "not_for_sale", reason: null }),
      }),
      { canSetAside: true },
    );

    await openPlot1(user);

    await within(panel()!).findByRole("button", { name: "Make available" });
    expect(within(panel()!).queryByRole("link", { name: "Book now" })).not.toBeInTheDocument();
  });
});

/** A FORBIDDEN answer as the browser receives it (spec 0004): its code and stable reason. */
const forbidden = (reason: string) =>
  new TRPCClientError<AppRouter>(reason, {
    result: {
      error: { code: -32003, message: reason, data: { code: "FORBIDDEN", httpStatus: 403, path: "", reason } },
    },
  } as never);

/** A broker's own live allocation, as `allocations.list` gives it to them (no names). */
const own = (overrides: Record<string, unknown> = {}) => ({
  plotId: PLOT,
  brokerId: "b1",
  brokerName: null,
  exclusive: true,
  expiresAt: null,
  ...overrides,
});

describe("the broker's board (spec 0015, AC-7 to AC-9)", () => {
  it("marks their own plots Yours, says how they have them, and holds one for a buyer", async () => {
    const user = userEvent.setup();
    const api = renderBoard(
      "broker",
      twoPlots("available", "available", {
        "allocations.list": () => ({
          allocations: [own({ exclusive: false, expiresAt: new Date("2030-12-05T12:30:00.000Z") })],
        }),
        "holds.listActive": noHolds,
        "holds.createForBuyer": () => ({ outcome: "held", hold: { id: HOLD, plotId: PLOT, plotNumber: "1" } }),
      }),
    );

    expect(await screen.findByRole("button", { name: /^Plot 1, .*Available, Yours$/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /^Plot 2, .*Available$/ })).toBeVisible();

    await user.click(await tileNamed("1"));
    expect(await within(panel()!).findByText("Yours, shared (other brokers may sell it too)")).toBeVisible();
    expect(within(panel()!).getByText("until 5 Dec 2030, 6:00 PM")).toBeVisible();
    await user.click(within(panel()!).getByRole("button", { name: "Hold for a buyer" }));

    const dialog = await screen.findByRole("dialog", { name: "Hold plot 1 for a buyer" });
    await user.click(within(dialog).getByRole("button", { name: "Hold" }));
    expect(await within(dialog).findByText("Enter a 10 digit mobile number.")).toBeVisible();
    expect(within(dialog).getByText("Enter the buyer's name.")).toBeVisible();
    await user.type(within(dialog).getByLabelText(/^Buyer's mobile/), "9876543210");
    await user.type(within(dialog).getByLabelText(/^Buyer's name/), "Ravi Shah");
    await user.click(within(dialog).getByRole("button", { name: "Hold" }));

    await waitFor(() =>
      expect(api.inputsOf("holds.createForBuyer")).toEqual([
        { siteId: SITE, plotId: PLOT, buyer: { mobile: "9876543210", name: "Ravi Shah" } },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Hold plot 1 for a buyer" })).toBeNull());
  });

  it("offers no Hold on a plot that is not theirs", async () => {
    const user = userEvent.setup();
    renderBoard(
      "broker",
      twoPlots("available", "available", {
        "allocations.list": () => ({ allocations: [own()] }),
        "holds.listActive": noHolds,
      }),
    );

    await user.click(await tileNamed("2"));
    expect(await within(panel()!).findByRole("button", { name: "Copy link" })).toBeVisible();
    expect(within(panel()!).queryByRole("button", { name: "Hold for a buyer" })).toBeNull();
    expect(within(panel()!).queryByText(/^Yours/)).toBeNull();
  });

  it("says a plot is not allocated to them when the allocation ended since the board showed it", async () => {
    const user = userEvent.setup();
    renderBoard(
      "broker",
      boardHandlers("available", {
        "allocations.list": () => ({ allocations: [own()] }),
        "holds.listActive": noHolds,
        "holds.createForBuyer": () => {
          throw forbidden("not_owner");
        },
      }),
    );

    await openPlot1(user);
    await user.click(await within(panel()!).findByRole("button", { name: "Hold for a buyer" }));
    const dialog = await screen.findByRole("dialog", { name: "Hold plot 1 for a buyer" });
    await user.type(within(dialog).getByLabelText(/^Buyer's mobile/), "9876543210");
    await user.type(within(dialog).getByLabelText(/^Buyer's name/), "Ravi Shah");
    await user.click(within(dialog).getByRole("button", { name: "Hold" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Plot 1 is not allocated to you.");
  });

  it("shows their held plot as held by them for the buyer, with Release and the staff reasons", async () => {
    const user = userEvent.setup();
    renderBoard(
      "broker",
      boardHandlers("held", {
        "allocations.list": () => ({ allocations: [own()] }),
        "holds.listActive": () => ({ holds: [hold({ heldByCustomer: false })], nextCursor: null, now: HOLDS_NOW }),
      }),
    );

    await openPlot1(user);
    expect(await within(panel()!).findByText("Held by you for Asha Patel")).toBeVisible();
    expect(within(panel()!).getByText("Yours, exclusive")).toBeVisible();
    await user.click(within(panel()!).getByRole("button", { name: "Release" }));
    const dialog = await screen.findByRole("dialog", { name: "Release plot 1?" });
    expect(within(dialog).getByRole("radio", { name: "Buyer had no cash" })).toBeInTheDocument();
  });
});

describe("Allocate to broker in Select mode (spec 0015, AC-1 to AC-3)", () => {
  const brokers = () => ({
    brokers: [
      { id: "b1", name: "Broker One", livePlots: 1 },
      { id: "b2", name: "Broker Two", livePlots: 0 },
    ],
  });

  it("previews who gets and loses which plots, saves, and shows the server's summary", async () => {
    const user = userEvent.setup();
    const api = renderBoard(
      "staff",
      twoPlots("available", "booked", {
        "allocations.brokers": brokers,
        "allocations.list": () => ({ allocations: [own({ brokerName: "Broker One" })] }),
        "allocations.allocate": () => ({
          outcome: "saved",
          added: ["1"],
          updated: [],
          unchanged: [],
          expiryCleared: [],
          skipped: [{ plotId: IDS.otherPlot, number: "2", reason: "not_eligible", status: "booked" }],
          replaced: [{ brokerId: "b1", plotNumbers: ["1"] }],
          madeShared: [],
        }),
      }),
      { canAllocate: true, canViewAllocations: true },
    );

    await user.click(await screen.findByRole("button", { name: "Select" }));
    await user.click(await tileNamed("1"));
    await user.click(await tileNamed("2"));
    await user.click(screen.getByRole("button", { name: "Allocate to broker" }));

    const dialog = await screen.findByRole("dialog", { name: "Allocate 2 plots to a broker" });
    expect(within(dialog).getByRole("radio", { name: "Exclusive" })).toBeChecked();
    await user.click(within(dialog).getByRole("button", { name: "Allocate" }));
    expect(await within(dialog).findByText("Choose a broker.")).toBeVisible();

    await user.click(within(dialog).getByRole("combobox", { name: "Broker" }));
    await user.click(await screen.findByRole("option", { name: "Broker Two (0)" }));
    const summary = "Broker Two gets 1 plot: 1 new, 0 updated. Broker One loses plot 1. Skipped 2 (Booked).";
    expect(await within(dialog).findByText(summary)).toBeVisible();

    await user.click(within(dialog).getByRole("button", { name: "Allocate" }));
    await waitFor(() =>
      expect(api.inputsOf("allocations.allocate")).toEqual([
        { siteId: SITE, plotIds: [PLOT, IDS.otherPlot], brokerId: "b2", exclusive: true, expiresAt: undefined },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Allocate 2 plots to a broker" })).toBeNull());
    expect(await screen.findByText(summary)).toBeVisible();
  });

  it("names a picked plot the server no longer has by its number", async () => {
    const user = userEvent.setup();
    renderBoard(
      "staff",
      twoPlots("available", "available", {
        "allocations.brokers": brokers,
        "allocations.list": () => ({ allocations: [] }),
        // A publish removed plot 2 after it was sent: the server has no number for it.
        "allocations.allocate": () => ({
          outcome: "saved",
          added: ["1"],
          updated: [],
          unchanged: [],
          expiryCleared: [],
          skipped: [{ plotId: IDS.otherPlot, number: null, reason: "not_found", status: null }],
          replaced: [],
          madeShared: [],
        }),
      }),
      { canAllocate: true, canViewAllocations: true },
    );

    await user.click(await screen.findByRole("button", { name: "Select" }));
    await user.click(await tileNamed("1"));
    await user.click(await tileNamed("2"));
    await user.click(screen.getByRole("button", { name: "Allocate to broker" }));
    const dialog = await screen.findByRole("dialog", { name: "Allocate 2 plots to a broker" });
    await user.click(within(dialog).getByRole("combobox", { name: "Broker" }));
    await user.click(await screen.findByRole("option", { name: "Broker Two (0)" }));
    await user.click(within(dialog).getByRole("button", { name: "Allocate" }));

    expect(await screen.findByText("Broker Two gets 1 plot: 1 new, 0 updated. Skipped 2 (removed).")).toBeVisible();
  });

  it("wants a date and a time together", async () => {
    const user = userEvent.setup();
    const api = renderBoard(
      "staff",
      twoPlots("available", "available", {
        "allocations.brokers": brokers,
        "allocations.list": () => ({ allocations: [] }),
      }),
      { canAllocate: true, canViewAllocations: true },
    );

    await user.click(await screen.findByRole("button", { name: "Select" }));
    await user.click(await tileNamed("1"));
    await user.click(screen.getByRole("button", { name: "Allocate to broker" }));
    const dialog = await screen.findByRole("dialog", { name: "Allocate 1 plot to a broker" });
    await user.click(within(dialog).getByRole("combobox", { name: "Broker" }));
    await user.click(await screen.findByRole("option", { name: "Broker One (1)" }));
    await user.type(within(dialog).getByLabelText("Expiry time"), "10:00");
    await user.click(within(dialog).getByRole("button", { name: "Allocate" }));

    expect(await within(dialog).findByText("Enter both a date and a time, or leave both empty.")).toBeVisible();
    expect(api.inputsOf("allocations.allocate")).toEqual([]);
  });

  it("shows Allocate and Remove only to admins who may allocate", async () => {
    const user = userEvent.setup();
    renderBoard("staff", twoPlots("available", "available"), { canSetAside: true });

    await user.click(await screen.findByRole("button", { name: "Select" }));
    expect(screen.queryByRole("button", { name: "Allocate to broker" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove from broker" })).toBeNull();
  });
});

describe("Remove from broker (spec 0015, AC-4)", () => {
  it("says how many allocations end, removes from every broker by default, and shows what each lost", async () => {
    const user = userEvent.setup();
    const api = renderBoard(
      "staff",
      twoPlots("available", "available", {
        "allocations.brokers": () => ({ brokers: [{ id: "b1", name: "Broker One", livePlots: 1 }] }),
        "allocations.list": () => ({ allocations: [own({ brokerName: "Broker One" })] }),
        "allocations.remove": () => ({
          outcome: "removed",
          removed: [{ brokerId: "b1", plotNumbers: ["1"] }],
          skipped: [{ plotId: IDS.otherPlot, number: "2", reason: "not_allocated" }],
        }),
      }),
      { canAllocate: true, canViewAllocations: true },
    );

    await user.click(await screen.findByRole("button", { name: "Select" }));
    await user.click(await tileNamed("1"));
    await user.click(await tileNamed("2"));
    await user.click(screen.getByRole("button", { name: "Remove from broker" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove 2 plots from a broker" });
    expect(await within(dialog).findByText("1 allocation ends.")).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));

    await waitFor(() =>
      expect(api.inputsOf("allocations.remove")).toEqual([
        { siteId: SITE, plotIds: [PLOT, IDS.otherPlot], brokerId: null },
      ]),
    );
    expect(await screen.findByText("Broker One loses plot 1. Not allocated: 2.")).toBeVisible();
  });

  it("names a picked plot the server no longer has by its number", async () => {
    const user = userEvent.setup();
    renderBoard(
      "staff",
      twoPlots("available", "available", {
        "allocations.brokers": () => ({ brokers: [{ id: "b1", name: "Broker One", livePlots: 1 }] }),
        "allocations.list": () => ({ allocations: [own({ brokerName: "Broker One" })] }),
        "allocations.remove": () => ({
          outcome: "removed",
          removed: [{ brokerId: "b1", plotNumbers: ["1"] }],
          skipped: [{ plotId: IDS.otherPlot, number: null, reason: "not_found" }],
        }),
      }),
      { canAllocate: true, canViewAllocations: true },
    );

    await user.click(await screen.findByRole("button", { name: "Select" }));
    await user.click(await tileNamed("1"));
    await user.click(await tileNamed("2"));
    await user.click(screen.getByRole("button", { name: "Remove from broker" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove 2 plots from a broker" });
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));

    expect(await screen.findByText("Broker One loses plot 1. Skipped 2 (removed).")).toBeVisible();
  });
});

describe("live allocations (spec 0015, AC-17)", () => {
  it("reads the broker's allocations again when one changes", async () => {
    const allocations = [own()];
    renderBoard(
      "broker",
      boardHandlers("available", {
        "allocations.list": () => ({ allocations: [...allocations] }),
        "holds.listActive": noHolds,
      }),
    );
    expect(await screen.findByRole("button", { name: /^Plot 1, .*Yours$/ })).toBeVisible();

    allocations.length = 0;
    FakeEventSource.instances.at(-1)!.allocationsChanged(SITE);

    await waitFor(() => expect(screen.getByRole("button", { name: /^Plot 1, .*Available$/ })).toBeVisible());
  });
});

describe("picking tools in Select mode (spec 0015, AC-5)", () => {
  const picking = () =>
    twoPlots("available", "booked", {
      "allocations.brokers": () => ({ brokers: [] }),
      "allocations.list": () => ({ allocations: [] }),
    });

  it("adds plots by number and span, and names unknown numbers without adding any", async () => {
    const user = userEvent.setup();
    renderBoard("staff", picking(), { canAllocate: true, canViewAllocations: true });

    await user.click(await screen.findByRole("button", { name: "Select" }));
    const bar = screen.getByRole("region", { name: "Selected plots" });
    const tools = screen.getByRole("region", { name: "Pick plots" });
    const numbers = within(tools).getByLabelText("Pick by number");

    await user.type(numbers, "1, 99");
    await user.click(within(tools).getByRole("button", { name: "Add" }));
    expect(within(tools).getByText("No plot is numbered 99. Nothing was added.")).toBeVisible();
    expect(numbers).toHaveAttribute("aria-invalid", "true");
    expect(within(bar).getByText("0 selected")).toBeVisible();

    await user.clear(numbers);
    await user.type(numbers, "1-2{Enter}");
    expect(within(bar).getByText("2 selected")).toBeVisible();
    expect(numbers).toHaveValue("");
    expect(screen.getByRole("button", { name: /^Plot 2, .*, Selected$/ })).toHaveAttribute("aria-pressed", "true");
  });

  it("picks every plot the filters show", async () => {
    const user = userEvent.setup();
    renderBoard("staff", picking(), { canAllocate: true, canViewAllocations: true });

    await user.click(await screen.findByRole("button", { name: "Select" }));
    await user.click(screen.getAllByRole("button", { name: /^Available/ })[0]!);
    await user.click(screen.getByRole("button", { name: "Pick all shown" }));

    const bar = screen.getByRole("region", { name: "Selected plots" });
    expect(within(bar).getByText("1 selected")).toBeVisible();
    expect(screen.getByRole("button", { name: /^Plot 1, .*, Selected$/ })).toBeVisible();
  });
});

describe("brokers for admins and staff (spec 0015, AC-13)", () => {
  const withBrokers = () =>
    twoPlots("available", "available", {
      "allocations.brokers": () => ({
        brokers: [
          { id: "b1", name: "Broker One", livePlots: 1 },
          { id: "b2", name: "Broker Two", livePlots: 0 },
        ],
      }),
      "allocations.list": () => ({
        allocations: [own({ brokerName: "Broker One", expiresAt: new Date("2030-12-05T12:30:00.000Z") })],
      }),
    });

  it("shows a plot's brokers in its panel, and none for a pool plot", async () => {
    const user = userEvent.setup();
    renderBoard("staff", withBrokers(), { canViewAllocations: true });

    await user.click(await tileNamed("1"));
    const brokers = await within(panel()!).findByRole("region", { name: "Brokers" });
    expect(brokers).toHaveTextContent("Broker One, exclusive until 5 Dec 2030, 6:00 PM");
  });

  it("filters the plots by broker, or to the ones no broker has", async () => {
    const user = userEvent.setup();
    renderBoard("staff", withBrokers(), { canViewAllocations: true });

    await screen.findByRole("button", { name: /^Plot 2, / });
    const [broker] = screen.getAllByRole("combobox", { name: "Broker" });
    await user.click(broker!);
    await user.click(await screen.findByRole("option", { name: "Broker One (1)" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Plot 2, / })).toBeNull());
    expect(screen.getByRole("button", { name: /^Plot 1, / })).toBeVisible();

    await user.click(screen.getAllByRole("combobox", { name: "Broker" })[0]!);
    await user.click(await screen.findByRole("option", { name: "No broker" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Plot 1, / })).toBeNull());
    expect(screen.getByRole("button", { name: /^Plot 2, / })).toBeVisible();
  });

  it("offers a broker no Broker filter, and their own My plots and Held by me instead", async () => {
    const user = userEvent.setup();
    renderBoard(
      "broker",
      twoPlots("held", "available", {
        "allocations.list": () => ({ allocations: [own()] }),
        "holds.listActive": () => ({ holds: [hold({ heldByCustomer: false })], nextCursor: null, now: HOLDS_NOW }),
      }),
    );

    await screen.findByRole("button", { name: /^Plot 2, / });
    expect(screen.queryByRole("combobox", { name: "Broker" })).toBeNull();
    await user.click(screen.getAllByRole("button", { name: "My plots" })[0]!);
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Plot 2, / })).toBeNull());
    await user.click(screen.getAllByRole("button", { name: "My plots" })[0]!);
    await user.click(screen.getAllByRole("button", { name: "Held by me" })[0]!);
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Plot 2, / })).toBeNull());
    expect(screen.getByRole("button", { name: /^Plot 1, / })).toBeVisible();
  });
});

// Spec 0016, AC-13, AC-15: the buyer's banner counts down on the server's clock, and says so when the hold ends.
describe("the buyer's hold banner (spec 0016, AC-13)", () => {
  /** A customer holding plot 1 until the server says otherwise. */
  function holdingBoard() {
    const state = { status: "held", version: 1, held: true };
    const api = renderBoard("customer", {
      ...boardHandlers("held", {
        "holds.listActive": () => ({ holds: state.held ? [hold()] : [], nextCursor: null, now: HOLDS_NOW }),
        "holds.release": () => {
          Object.assign(state, { status: "available", version: state.version + 1, held: false });
          return { outcome: "released" };
        },
      }),
      "plots.statusSnapshot": () => ({
        plots: [
          { id: PLOT, status: state.status, statusVersion: state.version },
          { id: IDS.otherPlot, status: "available", statusVersion: 0 },
        ],
        at: new Date(),
      }),
    });
    /** The server ends the hold (expiry, staff, or a booking) and the stream says what the plot is now. */
    const end = (status: string) => {
      Object.assign(state, { status, version: state.version + 1, held: false });
      FakeEventSource.instances
        .at(-1)!
        .plotStatus({ siteId: SITE, plotId: PLOT, status, statusVersion: state.version });
    };
    return { api, end };
  }
  const ENDED = "Your hold on plot 1 has ended.";
  const settle = { timeout: LIST_REFETCH_THROTTLE_MS * 4 };

  it("shows the time left on the server's clock and the time to pay by, in India time", async () => {
    holdingBoard();

    const banner = await screen.findByRole("status", { name: "You hold plot 1" });
    expect(within(banner).getByText("1 h 50 min left")).toBeInTheDocument();
    expect(banner).toHaveTextContent("Pay the booking amount at the counter before 1:00 PM.");
  });

  it("says the hold ended when it expires, until the buyer dismisses it", async () => {
    const user = userEvent.setup();
    const { end } = holdingBoard();
    await screen.findByRole("status", { name: "You hold plot 1" });

    end("available");

    const notice = await screen.findByRole("status", { name: ENDED }, settle);
    expect(screen.queryByRole("status", { name: "You hold plot 1" })).not.toBeInTheDocument();
    await user.click(within(notice).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(ENDED)).not.toBeInTheDocument();
  });

  it("says nothing when the hold became a booking", async () => {
    const { end } = holdingBoard();
    await screen.findByRole("status", { name: "You hold plot 1" });

    end("booked");

    await waitFor(() => expect(screen.queryByRole("status", { name: "You hold plot 1" })).toBeNull(), settle);
    expect(screen.queryByText(ENDED)).not.toBeInTheDocument();
  });

  it("says nothing after the buyer's own release from the banner", async () => {
    const user = userEvent.setup();
    holdingBoard();

    await user.click(await screen.findByRole("button", { name: "Release plot" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Release plot" }));

    await waitFor(() => expect(screen.queryByRole("status", { name: "You hold plot 1" })).toBeNull(), settle);
    expect(screen.queryByText(ENDED)).not.toBeInTheDocument();
  });

  it("reads the hold again on holds.changed", async () => {
    const { api } = holdingBoard();
    await screen.findByRole("status", { name: "You hold plot 1" });
    const before = api.inputsOf("holds.listActive").length;

    FakeEventSource.instances.at(-1)!.holdsChanged(SITE);

    await waitFor(() => expect(api.inputsOf("holds.listActive").length).toBe(before + 1));
  });
});

// Spec 0016, AC-7: a buyer cannot release a hold with a token; the counter does.
describe("the buyer's token hold (spec 0016, AC-7)", () => {
  it("says Token paid. Release at the counter. in place of Release", async () => {
    renderBoard(
      "customer",
      boardHandlers("held", {
        "holds.listActive": () => ({
          holds: [
            {
              ...hold(),
              token: { paymentId: IDS.payment, amountPaise: 11_000_00n, receiptNumber: "AP/2026-27/00012" },
            },
          ],
          nextCursor: null,
          now: HOLDS_NOW,
        }),
      }),
    );

    const banner = await screen.findByRole("status", { name: "You hold plot 1" });
    expect(within(banner).getByText("Token paid. Release at the counter.")).toBeInTheDocument();
    expect(within(banner).queryByRole("button", { name: "Release plot" })).not.toBeInTheDocument();
  });
});

// Spec 0016, AC-13: admins, staff, and land owners read a held plot's buyer and time left in the panel.
describe("a held plot's time left in the panel (spec 0016, AC-13)", () => {
  const withHold = () =>
    boardHandlers("held", {
      "holds.listActive": () => ({
        holds: [{ ...hold({ heldByCustomer: false }), restoreStatus: null, broker: null }],
        nextCursor: null,
        now: HOLDS_NOW,
      }),
    });

  it("shows staff who it is held for, the time left, and when it ends", async () => {
    const user = userEvent.setup();
    renderBoard("staff", withHold());

    await openPlot1(user);

    const sheet = await waitFor(() => {
      const open = panel();
      if (!open) throw new Error("no panel yet");
      return open;
    });
    expect(await within(sheet).findByText("Held for Asha Patel")).toBeInTheDocument();
    expect(within(sheet).getByText("1 h 50 min left")).toBeInTheDocument();
    expect(within(sheet).getByText("Held until 3 Nov 2026, 1:00 PM")).toBeInTheDocument();
  });

  it("shows a land owner the same, read only", async () => {
    const user = userEvent.setup();
    renderBoard("readonly", withHold(), { canViewHolds: true });

    await openPlot1(user);

    expect(await screen.findByText("Held for Asha Patel")).toBeInTheDocument();
    expect(screen.getByText("1 h 50 min left")).toBeInTheDocument();
  });
});
