import { formatDateTime } from "@site-saathi/i18n/format";
import { toast } from "@site-saathi/ui/components/sonner";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { priceVersion, type PriceVersion } from "@/test/prices";
import { FakeEventSource, fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { PricesScreen } from "./prices-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

type Overview = {
  inForce: PriceVersion | null;
  upcoming: PriceVersion | null;
  draft: { id: string; version: number; updatedAt: Date } | null;
};

const IN_FORCE = priceVersion({ note: "Launch prices" });
const UPCOMING = priceVersion({ version: 8, effectiveFrom: new Date("2026-12-01T00:30:00Z") });
const DRAFT = priceVersion({
  version: 9,
  status: "draft",
  basedOnId: UPCOMING.id,
  basedOnVersion: 8,
  effectiveFrom: null,
  publishedAt: null,
  publishedBy: null,
  publishedByName: null,
});

/** The queries the page and its history make; the draft editor's own reads answer for `DRAFT`. */
function pricesHandlers(overview: () => Overview, others: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    "prices.overview": () => ({ at: new Date(), ...overview() }),
    "prices.history": () => ({ versions: [], nextCursor: null, at: new Date() }),
    "prices.version": () => DRAFT,
    "prices.current": () => ({ list: IN_FORCE }),
    "plots.list": () => ({ plots: [] }),
    "plots.statusSnapshot": () => ({ plots: [], at: new Date() }),
    ...others,
  };
}

function renderPrices(handlers: Record<string, Handler>, { canEdit = true } = {}) {
  const api = fakeApi(handlers);
  renderWithApi(<PricesScreen siteId={IDS.site} canEdit={canEdit} />, api.link);
  return api;
}

/** Sends `prices.changed` on the site's live stream, as the server does after a commit. */
function pricesChanged(scope: "in_force" | "versions") {
  const source = FakeEventSource.instances[0]!;
  act(() => {
    source.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({
          type: "prices.changed",
          siteId: IDS.site,
          priceListId: UPCOMING.id,
          scope,
          at: new Date().toISOString(),
        }),
      }),
    );
  });
}

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PricesScreen for a reader (spec 0010, AC-1)", () => {
  it("says it is loading until the overview arrives", async () => {
    renderPrices(
      pricesHandlers(() => ({ inForce: IN_FORCE, upcoming: null, draft: null })),
      { canEdit: false },
    );

    expect(screen.getByRole("status")).toHaveTextContent("Loading prices…");
    expect(await screen.findByText("Launch prices")).toBeInTheDocument();
  });

  it("shows the list in force with its version, start, publisher, note, and rates, and the history, but no draft", async () => {
    renderPrices(
      pricesHandlers(() => ({ inForce: IN_FORCE, upcoming: null, draft: null })),
      { canEdit: false },
    );

    expect(await screen.findByText("Launch prices")).toBeInTheDocument();
    expect(screen.getByText("Version 7")).toBeInTheDocument();
    expect(
      screen.getByText(`In force since ${formatDateTime(IN_FORCE.effectiveFrom!)} Published by Asha Admin`),
    ).toBeInTheDocument();
    expect(screen.getByText("₹1,400 per sq.ft")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "History" })).toBeInTheDocument();

    expect(screen.queryByRole("heading", { name: "Draft" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New draft" })).not.toBeInTheDocument();
  });

  it("says no price list is in force, so plots show no price and can't be booked", async () => {
    renderPrices(
      pricesHandlers(() => ({ inForce: null, upcoming: null, draft: null })),
      { canEdit: false },
    );

    expect(await screen.findByText("No price list in force")).toBeInTheDocument();
    expect(
      screen.getByText("Plots show no price and can't be booked until a price list is published."),
    ).toBeInTheDocument();
  });

  it("shows the upcoming version beside the list in force, without Withdraw", async () => {
    renderPrices(
      pricesHandlers(() => ({ inForce: IN_FORCE, upcoming: UPCOMING, draft: null })),
      { canEdit: false },
    );

    expect(await screen.findByText("Upcoming")).toBeInTheDocument();
    expect(screen.getByText("Version 8")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Withdraw" })).not.toBeInTheDocument();
  });

  it("shows a load failure with Retry, which loads the page again", async () => {
    const user = userEvent.setup();
    let calls = 0;
    renderPrices(
      pricesHandlers(() => {
        calls += 1;
        if (calls === 1) throw new Error("network down");
        return { inForce: IN_FORCE, upcoming: null, draft: null };
      }),
      { canEdit: false },
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("Something did not load.");
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Launch prices")).toBeInTheDocument();
  });
});

describe("PricesScreen for a builder admin (spec 0010, AC-1, AC-2)", () => {
  it("offers a new draft copied from the version in force", async () => {
    renderPrices(pricesHandlers(() => ({ inForce: IN_FORCE, upcoming: null, draft: null })));

    expect(await screen.findByRole("heading", { name: "Draft" })).toBeInTheDocument();
    expect(screen.getByText("No draft")).toBeInTheDocument();
    expect(screen.getByText(/^Start a draft from version 7\./)).toBeInTheDocument();
  });

  it("copies from the upcoming version when one is scheduled, the highest published", async () => {
    renderPrices(pricesHandlers(() => ({ inForce: IN_FORCE, upcoming: UPCOMING, draft: null })));

    expect(await screen.findByText(/^Start a draft from version 8\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Withdraw" })).toBeInTheDocument();
  });

  it("offers a blank first price list on a site that never published one", async () => {
    renderPrices(pricesHandlers(() => ({ inForce: null, upcoming: null, draft: null })));

    expect(
      await screen.findByText("Start this site's first price list: a base rate, premiums, and charges."),
    ).toBeInTheDocument();
  });

  it("starts a draft for the site and opens its editor", async () => {
    const user = userEvent.setup();
    let draft: Overview["draft"] = null;
    const api = renderPrices(
      pricesHandlers(() => ({ inForce: IN_FORCE, upcoming: UPCOMING, draft }), {
        "prices.startDraft": () => {
          draft = { id: DRAFT.id, version: DRAFT.version, updatedAt: DRAFT.updatedAt };
          return { outcome: "started", priceListId: DRAFT.id, updatedAt: DRAFT.updatedAt };
        },
      }),
    );

    await user.click(await screen.findByRole("button", { name: "New draft" }));

    expect(await screen.findByText("Draft version 9")).toBeInTheDocument();
    expect(api.inputsOf("prices.startDraft")).toEqual([{ siteId: IDS.site }]);
    expect(screen.queryByText("No draft")).not.toBeInTheDocument();
  });

  it("says a draft that failed to start can be tried again", async () => {
    const user = userEvent.setup();
    renderPrices(
      pricesHandlers(() => ({ inForce: IN_FORCE, upcoming: null, draft: null }), {
        "prices.startDraft": () => {
          throw new Error("network down");
        },
      }),
    );

    await user.click(await screen.findByRole("button", { name: "New draft" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't start a draft. Try again."));
    expect(screen.getByText("No draft")).toBeInTheDocument();
  });

  it("opens the editor on the site's draft", async () => {
    renderPrices(
      pricesHandlers(() => ({
        inForce: IN_FORCE,
        upcoming: null,
        draft: { id: DRAFT.id, version: DRAFT.version, updatedAt: DRAFT.updatedAt },
      })),
    );

    expect(await screen.findByText("Draft version 9")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New draft" })).not.toBeInTheDocument();
  });
});

describe("PricesScreen live (spec 0010, AC-7)", () => {
  it("refetches on prices.changed, so a version another admin scheduled appears without a reload", async () => {
    let upcoming: PriceVersion | null = null;
    renderPrices(
      pricesHandlers(() => ({ inForce: IN_FORCE, upcoming, draft: null })),
      { canEdit: false },
    );
    await screen.findByText("Launch prices");
    expect(screen.queryByText("Upcoming")).not.toBeInTheDocument();

    upcoming = UPCOMING;
    pricesChanged("versions");

    expect(await screen.findByText("Upcoming")).toBeInTheDocument();
  });

  it("refetches on a version taking effect, moving it from upcoming to in force", async () => {
    let overview: Overview = { inForce: IN_FORCE, upcoming: UPCOMING, draft: null };
    renderPrices(
      pricesHandlers(() => overview),
      { canEdit: false },
    );
    await screen.findByText("Upcoming");

    overview = { inForce: { ...UPCOMING, note: "December hike" }, upcoming: null, draft: null };
    pricesChanged("in_force");

    expect(await screen.findByText("December hike")).toBeInTheDocument();
    expect(screen.queryByText("Upcoming")).not.toBeInTheDocument();
    expect(screen.getByText("Version 8")).toBeInTheDocument();
  });
});
