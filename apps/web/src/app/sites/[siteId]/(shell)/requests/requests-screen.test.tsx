import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { FakeEventSource, fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { RequestsScreen } from "./requests-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const SITE = IDS.site;
const REQUEST = "01a17293-46c8-7292-99f1-495712c09a01";

/** An open request as `requests.list` returns it to a builder admin (spec 0014, AC-9). */
const request = (overrides: Record<string, unknown> = {}) => ({
  id: REQUEST,
  status: "open",
  createdAt: new Date("2026-11-28T05:30:00.000Z"),
  plot: { id: IDS.plot, number: "12", status: "reserved" },
  reason: "vip",
  buyer: { id: "c1", name: "Asha Patel", mobile: "9876543210" },
  sentBy: "buyer",
  decidedBy: null,
  note: "Near my brother's plot",
  decidedAt: null,
  decisionNote: null,
  closeReason: null,
  canDecide: true,
  ...overrides,
});

const page = (requests: unknown[]) => () => ({ requests, nextCursor: null });

function renderRequests(handlers: Record<string, Handler>) {
  const api = fakeApi(handlers);
  renderWithApi(<RequestsScreen siteId={SITE} />, api.link);
  return api;
}

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Requests (spec 0014, AC-9)", () => {
  it("lists open requests as cards with the plot, buyer, reason, note, and who sent it", async () => {
    const api = renderRequests({ "requests.list": page([request()]) });

    const card = (await screen.findByRole("heading", { name: "Plot 12" })).closest("article")!;
    expect(within(card).getByText("Reserved")).toBeVisible();
    expect(within(card).getByText("Asha Patel")).toBeVisible();
    expect(within(card).getByText("98765 43210")).toBeVisible();
    expect(within(card).getByText("VIP")).toBeVisible();
    expect(within(card).getByText("Near my brother's plot")).toBeVisible();
    expect(within(card).getByText("The buyer")).toBeVisible();
    expect(api.inputsOf("requests.list")).toEqual([{ siteId: SITE, view: "open", direction: "forward" }]);
  });

  it("says when nothing is open", async () => {
    renderRequests({ "requests.list": page([]) });

    expect(await screen.findByRole("heading", { name: "No open requests" })).toBeVisible();
  });

  it("offers Approve only on requests the caller may decide", async () => {
    renderRequests({ "requests.list": page([request({ canDecide: false })]) });

    await screen.findByRole("heading", { name: "Plot 12" });
    expect(screen.queryByRole("button", { name: /^Approve/ })).not.toBeInTheDocument();
  });

  it("refetches when a request changes anywhere on the site", async () => {
    const api = renderRequests({ "requests.list": page([request()]) });
    await screen.findByRole("heading", { name: "Plot 12" });
    const before = api.inputsOf("requests.list").length;

    FakeEventSource.instances[0]!.requestsChanged(SITE);

    await waitFor(() => expect(api.inputsOf("requests.list").length).toBeGreaterThan(before));
  });
});

describe("Approve (spec 0014, AC-10, AC-11)", () => {
  it("confirms the plot and buyer, then says where the hold waits", async () => {
    const user = userEvent.setup();
    const api = renderRequests({
      "requests.list": page([request()]),
      "requests.decide": () => ({ outcome: "approved", holdId: IDS.hold, plotNumber: "12" }),
    });

    await user.click(await screen.findByRole("button", { name: "Approve the request for plot 12" }));
    const dialog = await screen.findByRole("dialog", { name: "Approve the request for plot 12?" });
    expect(dialog).toHaveTextContent("Plot 12 will be held for Asha Patel.");
    await user.click(within(dialog).getByRole("button", { name: "Approve and hold" }));

    await waitFor(() =>
      expect(api.inputsOf("requests.decide")).toEqual([{ siteId: SITE, requestId: REQUEST, decision: "approve" }]),
    );
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Plot 12 is now held for Asha Patel.");
    expect(within(status).getByRole("link", { name: "Open at counter" })).toHaveAttribute(
      "href",
      `/sites/${SITE}/counter?hold=${IDS.hold}`,
    );
  });

  it("words a refusal and keeps the dialog open", async () => {
    const user = userEvent.setup();
    renderRequests({
      "requests.list": page([request()]),
      "requests.decide": () => ({ outcome: "hold_limit", heldPlotNumber: "4" }),
    });

    await user.click(await screen.findByRole("button", { name: "Approve the request for plot 12" }));
    const dialog = await screen.findByRole("dialog", { name: "Approve the request for plot 12?" });
    await user.click(within(dialog).getByRole("button", { name: "Approve and hold" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "This buyer already holds plot 4 on this site. Release that hold first.",
    );
  });

  it("says the plot changed, with its status in words", async () => {
    const user = userEvent.setup();
    renderRequests({
      "requests.list": page([request()]),
      "requests.decide": () => ({ outcome: "plot_changed", plotNumber: "12", status: "available" }),
    });

    await user.click(await screen.findByRole("button", { name: "Approve the request for plot 12" }));
    const dialog = await screen.findByRole("dialog", { name: "Approve the request for plot 12?" });
    await user.click(within(dialog).getByRole("button", { name: "Approve and hold" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Plot 12 is no longer set aside. It is Available now.",
    );
  });
});

/** The board's plot 12 at 480 sq ft and a ₹3,000 per sq.ft list in force: ₹14,40,000. */
const priced: Record<string, Handler> = {
  "plots.list": () => ({
    plots: [
      {
        id: IDS.plot,
        number: "12",
        sortOrder: 12,
        widthFt: 12,
        depthFt: 40,
        areaSqft: 480,
        facing: null,
        isCorner: false,
        roadWidthM: null,
        gardenFacing: false,
        mainRoad: false,
        tags: [],
      },
    ],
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
};

describe("Requests, milestone 2 (spec 0014, AC-9, AC-12)", () => {
  it("prices the plot under the list in force, and tells a decider the buyer's other activity", async () => {
    renderRequests({
      ...priced,
      "requests.list": page([request({ buyerActivity: { openRequestPlots: ["4", "7"], heldPlotNumber: "9" } })]),
    });

    const card = (await screen.findByRole("heading", { name: "Plot 12" })).closest("article")!;
    expect(await within(card).findByText("₹14,40,000")).toBeVisible();
    expect(within(card).getByText("Also requested plots 4, 7")).toBeVisible();
    expect(within(card).getByText("Holds plot 9 on this site")).toBeVisible();
  });

  it("switches to Decided, newest first, with each outcome in words and who decided it", async () => {
    const user = userEvent.setup();
    const api = renderRequests({
      "requests.list": (input: { view: string }) =>
        input.view === "decided"
          ? {
              requests: [
                request({
                  status: "rejected",
                  canDecide: false,
                  decidedAt: new Date("2026-11-28T07:00:00.000Z"),
                  decisionNote: "Kept for family",
                  decidedBy: { id: "u2", name: "Builder Admin" },
                }),
              ],
              nextCursor: null,
            }
          : { requests: [], nextCursor: null },
    });
    await screen.findByRole("heading", { name: "No open requests" });

    expect(screen.getByRole("button", { name: "Open", pressed: true })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Decided" }));

    const card = (await screen.findByRole("heading", { name: "Plot 12" })).closest("article")!;
    expect(within(card).getByText("Rejected: Kept for family")).toBeVisible();
    expect(within(card).getByText("Builder Admin")).toBeVisible();
    expect(api.inputsOf("requests.list")).toContainEqual({ siteId: SITE, view: "decided", direction: "forward" });
  });

  it("rejects with a reason of at least 5 characters", async () => {
    const user = userEvent.setup();
    const api = renderRequests({
      "requests.list": page([request()]),
      "requests.decide": () => ({ outcome: "rejected" }),
    });

    await user.click(await screen.findByRole("button", { name: "Reject the request for plot 12" }));
    const dialog = await screen.findByRole("dialog", { name: "Reject the request for plot 12?" });
    await user.type(within(dialog).getByLabelText(/^Reason/), "no");
    await user.click(within(dialog).getByRole("button", { name: "Reject request" }));
    expect(await within(dialog).findByText("Write a reason of at least 5 characters.")).toBeVisible();
    expect(api.inputsOf("requests.decide")).toEqual([]);

    await user.clear(within(dialog).getByLabelText(/^Reason/));
    await user.type(within(dialog).getByLabelText(/^Reason/), "  Kept for family ");
    await user.click(within(dialog).getByRole("button", { name: "Reject request" }));

    await waitFor(() =>
      expect(api.inputsOf("requests.decide")).toEqual([
        { siteId: SITE, requestId: REQUEST, decision: "reject", note: "Kept for family" },
      ]),
    );
  });
});
