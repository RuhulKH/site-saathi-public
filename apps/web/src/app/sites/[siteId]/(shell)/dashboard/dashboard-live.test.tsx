import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LIST_REFETCH_THROTTLE_MS } from "@/lib/live-plots";
import { HOLD_EXPIRES_AT, HOLDS_NOW, IDS } from "@/test/bookings";
import { FakeEventSource, fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { DashboardLive } from "./dashboard-live";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const SITE = IDS.site;
const at = (hour: number, minute: number) => new Date(Date.UTC(2026, 10, 3, hour, minute));
const plotId = (n: number) => `01a17293-46c8-7292-99f1-4957120093${String(n).padStart(2, "0")}`;

/** Five plots: 1 and 2 Available, 3 Held, 4 Booked, 5 Reserved. */
const SNAPSHOT = ["available", "available", "held", "booked", "reserved"].map((status, index) => ({
  id: plotId(index + 1),
  status,
  statusVersion: 1,
}));

const holdRow = (id: string, plotNumber: string, name: string, createdAt: Date) => ({
  id,
  createdAt,
  expiresAt: HOLD_EXPIRES_AT,
  plot: { id: `${id}-plot`, number: plotNumber },
  customer: { id: `${id}-customer`, name, mobile: "9876543210" },
  heldBy: { id: "u1", name },
  heldByCustomer: true,
  token: null,
});

const bookingRow = (id: string, n: number, name: string, bookedAt: Date) => ({
  id,
  number: `AP-B-000${n}`,
  status: "active",
  bookedAt,
  plot: { id: `${id}-plot`, number: String(20 + n) },
  customer: { id: `${id}-customer`, name, mobile: "9000000001" },
  bookingAmount: { paymentId: `${id}-payment`, amountPaise: 10_000_000n, receiptNumber: `AP/2026-27/0000${n}` },
});

type Permissions = Partial<Record<"canViewHolds" | "canViewBookings" | "canOpenCounter" | "canViewHistory", boolean>>;

function renderDashboard(handlers: Record<string, Handler>, permissions: Permissions = {}) {
  const api = fakeApi({ "plots.statusSnapshot": () => ({ plots: SNAPSHOT, at: new Date() }), ...handlers });
  renderWithApi(
    <DashboardLive
      siteId={SITE}
      canViewHolds={permissions.canViewHolds ?? true}
      canViewBookings={permissions.canViewBookings ?? true}
      canOpenCounter={permissions.canOpenCounter ?? false}
      canViewHistory={permissions.canViewHistory ?? false}
    />,
    api.link,
  );
  return api;
}

/** The big number on the count tile with this label. */
const countOf = (label: string) =>
  screen.getByText(label, { selector: "dt" }).nextElementSibling?.firstElementChild?.textContent;

/** The activity table's body rows, as text, top to bottom. */
const rowsShown = () =>
  within(screen.getByRole("table"))
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.textContent ?? "");

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  router.refresh.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DashboardLive counts (spec 0005, AC-10, AC-12)", () => {
  it("counts Available, Held, Booked, Other, and Total from the board's live snapshot", async () => {
    renderDashboard({}, { canViewHolds: false, canViewBookings: false });

    await screen.findByText("Total plots", { selector: "dt" });

    expect(countOf("Available")).toBe("2");
    expect(countOf("Held")).toBe("1");
    expect(countOf("Booked")).toBe("1");
    expect(countOf("Other")).toBe("1");
    expect(countOf("Total plots")).toBe("5");
    expect(screen.getByText("40% of plots")).toBeInTheDocument();
  });

  it("moves a plot between counts when its status event arrives, and refetches the lists", async () => {
    const api = renderDashboard({
      "holds.listActive": () => ({ holds: [], nextCursor: null, now: HOLDS_NOW }),
      "bookings.list": () => ({ bookings: [], nextCursor: null }),
    });
    await screen.findByText("No holds or bookings yet");

    FakeEventSource.instances.at(-1)!.plotStatus({ siteId: SITE, plotId: plotId(1), status: "held", statusVersion: 2 });

    await vi.waitFor(() => expect(countOf("Held")).toBe("2"));
    expect(countOf("Available")).toBe("1");
    await vi.waitFor(() => expect(api.inputsOf("bookings.list")).toHaveLength(2));
    expect(api.inputsOf("holds.listActive")).toHaveLength(2);
    // A plot update never reloads the server rendered parts.
    expect(router.refresh).not.toHaveBeenCalled();
  });

  // covers: spec 0012 AC-14, AC-17
  it("reloads the server rendered site switcher when an admin moves the site's status", async () => {
    renderDashboard({}, { canViewHolds: false, canViewBookings: false });
    await screen.findByText("Total plots", { selector: "dt" });

    FakeEventSource.instances.at(-1)!.statusChanged(SITE, "closed");

    await vi.waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
  });
});

describe("DashboardLive holds and bookings (spec 0005, AC-12, AC-15)", () => {
  it("lists active holds and bookings in one list, newest first, each booking with its number, amount, and receipt", async () => {
    renderDashboard({
      "holds.listActive": () => ({
        holds: [holdRow("h1", "3", "Asha Patel", at(5, 30))],
        nextCursor: null,
        now: HOLDS_NOW,
      }),
      "bookings.list": () => ({
        bookings: [bookingRow("b2", 2, "Ravi Kumar", at(5, 45)), bookingRow("b1", 1, "Meena Iyer", at(5, 0))],
        nextCursor: null,
      }),
    });

    await screen.findByRole("table");
    await vi.waitFor(() => expect(rowsShown()).toHaveLength(3));

    const [newest, middle, oldest] = rowsShown();
    expect(newest).toMatch(/Ravi Kumar.*Plot 22.*Booked.*AP-B-0002.*₹1,00,000.*AP\/2026-27\/00002/);
    expect(middle).toMatch(/Asha Patel.*Plot 3.*Held/);
    expect(oldest).toMatch(/Meena Iyer.*AP-B-0001/);
  });

  it("never shows a row out of order: an older row waits until Load more brings in the rows before it", async () => {
    const user = userEvent.setup();
    const cursor = { createdAt: at(5, 30), id: "h1" };
    renderDashboard({
      "holds.listActive": (input: { cursor?: unknown }) =>
        input.cursor
          ? { holds: [holdRow("h0", "4", "Old Hold", at(3, 0))], nextCursor: null, now: HOLDS_NOW }
          : { holds: [holdRow("h1", "3", "Asha Patel", at(5, 30))], nextCursor: cursor, now: HOLDS_NOW },
      "bookings.list": () => ({ bookings: [bookingRow("b1", 1, "Meena Iyer", at(4, 0))], nextCursor: null }),
    });
    await screen.findByRole("table");
    await vi.waitFor(() => expect(rowsShown()).toHaveLength(1));
    expect(rowsShown()[0]).toMatch(/Asha Patel/);

    await user.click(screen.getByRole("button", { name: "Load more" }));

    await vi.waitFor(() => expect(rowsShown()).toHaveLength(3));
    expect(rowsShown().map((row) => row.match(/Asha Patel|Meena Iyer|Old Hold/)?.[0])).toEqual([
      "Asha Patel",
      "Meena Iyer",
      "Old Hold",
    ]);
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  });

  // covers: AC-10, AC-12
  it("lets a Load more finish before a live event refetches the lists, instead of starting it over", async () => {
    const user = userEvent.setup();
    const cursor = { bookedAt: at(5, 0), id: "b2" };
    let finishPageTwo = () => {};
    const pageTwo = new Promise<void>((resolve) => {
      finishPageTwo = resolve;
    });
    const api = renderDashboard({
      "holds.listActive": () => ({ holds: [], nextCursor: null, now: HOLDS_NOW }),
      "bookings.list": async (input: { cursor?: unknown }) => {
        if (!input.cursor) return { bookings: [bookingRow("b2", 2, "Ravi Kumar", at(5, 0))], nextCursor: cursor };
        await pageTwo;
        return { bookings: [bookingRow("b1", 1, "Meena Iyer", at(4, 0))], nextCursor: null };
      },
    });
    await user.click(await screen.findByRole("button", { name: "Load more" }));
    const pages = () => api.inputsOf("bookings.list").length;
    await vi.waitFor(() => expect(pages()).toBe(2));

    FakeEventSource.instances.at(-1)!.plotStatus({ siteId: SITE, plotId: plotId(1), status: "held", statusVersion: 2 });
    // Past the refetch window, page two is still loading: nothing was cancelled or asked again.
    await new Promise((resolve) => setTimeout(resolve, LIST_REFETCH_THROTTLE_MS + 200));
    expect(pages()).toBe(2);

    finishPageTwo();
    await vi.waitFor(() => expect(rowsShown()).toHaveLength(2));
    // Then the refetch runs: both loaded pages again.
    await vi.waitFor(() => expect(pages()).toBe(4));
    expect(rowsShown().map((row) => row.match(/Ravi Kumar|Meena Iyer/)?.[0])).toEqual(["Ravi Kumar", "Meena Iyer"]);
  });

  it("opens a hold at the counter for staff, a booking's page for everyone, and its history for those who may", async () => {
    renderDashboard(
      {
        "holds.listActive": () => ({
          holds: [holdRow("h1", "3", "Asha Patel", at(5, 30))],
          nextCursor: null,
          now: HOLDS_NOW,
        }),
        "bookings.list": () => ({ bookings: [bookingRow("b1", 1, "Meena Iyer", at(5, 0))], nextCursor: null }),
      },
      { canOpenCounter: true, canViewHistory: true },
    );
    const table = await screen.findByRole("table");

    expect(await within(table).findByRole("link", { name: "Open at counter" })).toHaveAttribute(
      "href",
      `/sites/${SITE}/counter?hold=h1`,
    );
    expect(within(table).getByRole("link", { name: "Open booking" })).toHaveAttribute(
      "href",
      `/sites/${SITE}/bookings/b1`,
    );
    expect(within(table).getByRole("link", { name: "History" })).toHaveAttribute(
      "href",
      `/sites/${SITE}/history/booking/b1`,
    );
  });

  it("offers only the booking page to a viewer without those permissions", async () => {
    renderDashboard({
      "holds.listActive": () => ({
        holds: [holdRow("h1", "3", "Asha Patel", at(5, 30))],
        nextCursor: null,
        now: HOLDS_NOW,
      }),
      "bookings.list": () => ({ bookings: [bookingRow("b1", 1, "Meena Iyer", at(5, 0))], nextCursor: null }),
    });
    const table = await screen.findByRole("table");
    await vi.waitFor(() => expect(rowsShown()).toHaveLength(2));

    expect(
      within(table)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Open booking"]);
  });

  it("shows an accountant the bookings alone, and never asks for holds", async () => {
    const api = renderDashboard(
      {
        "holds.listActive": () => ({
          holds: [holdRow("h1", "3", "Asha Patel", at(5, 30))],
          nextCursor: null,
          now: HOLDS_NOW,
        }),
        "bookings.list": () => ({ bookings: [bookingRow("b1", 1, "Meena Iyer", at(5, 0))], nextCursor: null }),
      },
      { canViewHolds: false },
    );
    await screen.findByRole("table");
    await vi.waitFor(() => expect(rowsShown()).toHaveLength(1));

    expect(rowsShown()[0]).toMatch(/Meena Iyer/);
    expect(api.inputsOf("holds.listActive")).toEqual([]);
  });

  it("shows no list to a viewer who may see neither holds nor bookings", async () => {
    renderDashboard({}, { canViewHolds: false, canViewBookings: false });
    await screen.findByText("Total plots", { selector: "dt" });

    expect(screen.queryByRole("heading", { name: "Holds and bookings" })).not.toBeInTheDocument();
  });

  it("says when nothing is held or booked yet", async () => {
    renderDashboard({
      "holds.listActive": () => ({ holds: [], nextCursor: null, now: HOLDS_NOW }),
      "bookings.list": () => ({ bookings: [], nextCursor: null }),
    });

    expect(await screen.findByRole("heading", { name: "No holds or bookings yet" })).toBeInTheDocument();
  });
});
