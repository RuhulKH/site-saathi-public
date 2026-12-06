import { formatDateTime } from "@site-saathi/i18n/format";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { IDS } from "@/test/bookings";
import { priceVersion, type PriceVersion } from "@/test/prices";
import { fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { PriceHistory } from "./price-history";

const at = (iso: string) => new Date(iso);

/** Version 6 was in force before version 7, published by Asha. */
const PAST = priceVersion({ version: 6, baseRatePaisePerSqft: 1_300_00n, effectiveFrom: at("2026-11-10T04:30:00Z") });
/** Version 5 was scheduled, then withdrawn by Ravi before it took effect. */
const WITHDRAWN = priceVersion({
  version: 5,
  status: "withdrawn",
  effectiveFrom: at("2026-11-15T00:30:00Z"),
  withdrawnAt: at("2026-11-12T09:00:00Z"),
  withdrawnBy: "ravi-user",
  withdrawnByName: "Ravi Admin",
});
/** Version 4 was withdrawn by someone whose account is gone, so no name comes back. */
const WITHDRAWN_NAMELESS = priceVersion({
  version: 4,
  status: "withdrawn",
  effectiveFrom: at("2026-11-08T00:30:00Z"),
  withdrawnAt: at("2026-11-07T09:00:00Z"),
  withdrawnBy: "gone-user",
  withdrawnByName: null,
});
/** Version 3 was a draft nobody published. */
const DISCARDED = priceVersion({
  version: 3,
  status: "discarded",
  effectiveFrom: null,
  publishedAt: null,
  publishedBy: null,
  publishedByName: null,
  discardedAt: at("2026-11-05T06:00:00Z"),
});

const page = (versions: PriceVersion[], nextCursor: number | null = null) => ({ versions, nextCursor, at: new Date() });

function renderHistory(handlers: Record<string, Handler>) {
  const api = fakeApi(handlers);
  renderWithApi(<PriceHistory siteId={IDS.site} />, api.link);
  return api;
}

/** The history rows, each as its version heading. */
const versionsShown = () =>
  screen.getAllByRole("listitem").map((item) => within(item).getByText(/^Version \d+$/).textContent);

describe("PriceHistory (spec 0010, AC-1)", () => {
  it("lists earlier versions in the order the server gives, newest first, each with its status in words", async () => {
    renderHistory({ "prices.history": () => page([PAST, WITHDRAWN, WITHDRAWN_NAMELESS, DISCARDED]) });

    await screen.findByText("Version 6");
    expect(versionsShown()).toEqual(["Version 6", "Version 5", "Version 4", "Version 3"]);
    const [past, withdrawn, nameless, discarded] = screen.getAllByRole("listitem") as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];

    expect(within(past).getByText("Past")).toBeInTheDocument();
    expect(within(past).getByText(`In force from ${formatDateTime(PAST.effectiveFrom!)}`)).toBeInTheDocument();
    expect(within(past).getByText("Published by Asha Admin")).toBeInTheDocument();

    expect(within(withdrawn).getByText("Withdrawn")).toBeInTheDocument();
    expect(within(withdrawn).getByText(`Was due ${formatDateTime(WITHDRAWN.effectiveFrom!)}`)).toBeInTheDocument();
    expect(
      within(withdrawn).getByText(`Withdrawn ${formatDateTime(WITHDRAWN.withdrawnAt!)} by Ravi Admin`),
    ).toBeInTheDocument();

    expect(
      within(nameless).getByText(`Withdrawn ${formatDateTime(WITHDRAWN_NAMELESS.withdrawnAt!)}`),
    ).toBeInTheDocument();

    expect(within(discarded).getByText("Discarded")).toBeInTheDocument();
    expect(
      within(discarded).getByText(`Draft discarded ${formatDateTime(DISCARDED.discardedAt!)}`),
    ).toBeInTheDocument();
    expect(within(discarded).queryByText(/^Published by/)).not.toBeInTheDocument();
  });

  it("says when there are no earlier versions", async () => {
    renderHistory({ "prices.history": () => page([]) });

    expect(await screen.findByText("No earlier versions yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  });

  it("loads the next page from the last version's cursor, then offers no more", async () => {
    const user = userEvent.setup();
    const api = renderHistory({
      "prices.history": (input: { cursor?: number }) =>
        input.cursor === undefined ? page([PAST, WITHDRAWN], 5) : page([WITHDRAWN_NAMELESS, DISCARDED]),
    });

    await user.click(await screen.findByRole("button", { name: "Load more" }));

    await screen.findByText("Version 3");
    expect(versionsShown()).toEqual(["Version 6", "Version 5", "Version 4", "Version 3"]);
    expect(api.inputsOf("prices.history")[1]).toMatchObject({ siteId: IDS.site, cursor: 5 });
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  });

  it("opens a version read only, with its details and rates, and closes it again", async () => {
    const user = userEvent.setup();
    const api = renderHistory({
      "prices.history": () => page([PAST]),
      "prices.version": () => PAST,
    });

    await user.click(await screen.findByRole("button", { name: "View version 6" }));

    const dialog = await screen.findByRole("dialog", { name: "Version 6" });
    expect(await within(dialog).findByText("₹1,300 per sq.ft")).toBeInTheDocument();
    expect(
      within(dialog).getByText(`In force from ${formatDateTime(PAST.effectiveFrom!)}. Published by Asha Admin`),
    ).toBeInTheDocument();
    for (const role of ["textbox", "spinbutton", "combobox", "checkbox"] as const) {
      expect(within(dialog).queryAllByRole(role), role).toHaveLength(0);
    }
    expect(api.inputsOf("prices.version")).toEqual([{ siteId: IDS.site, priceListId: PAST.id }]);

    await user.click(within(dialog).getAllByRole("button", { name: "Close" }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("says a version that failed to load did not load, inside its dialog", async () => {
    const user = userEvent.setup();
    renderHistory({
      "prices.history": () => page([PAST]),
      "prices.version": () => {
        throw new Error("network down");
      },
    });

    await user.click(await screen.findByRole("button", { name: "View version 6" }));

    const dialog = await screen.findByRole("dialog", { name: "Version 6" });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Something did not load.");
  });

  it("shows a load failure with Retry, which loads the history again", async () => {
    const user = userEvent.setup();
    let calls = 0;
    renderHistory({
      "prices.history": () => {
        calls += 1;
        if (calls === 1) throw new Error("network down");
        return page([PAST]);
      },
    });

    expect(await screen.findByRole("alert")).toHaveTextContent("Something did not load.");
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Version 6")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
