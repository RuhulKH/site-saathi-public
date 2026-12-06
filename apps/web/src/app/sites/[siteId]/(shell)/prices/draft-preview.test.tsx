import type { BoardPlot } from "@site-saathi/api/modules/plots/service";
import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "@/test/intl";

import { DraftPreview } from "./draft-preview";
import { previewOf, type PriceList } from "./preview";

function plot(number: string, details: Partial<BoardPlot> = {}): BoardPlot {
  return {
    id: `plot-${number}`,
    number,
    sortOrder: Number(number),
    widthFt: null,
    depthFt: null,
    areaSqft: 1000,
    facing: null,
    isCorner: false,
    roadWidthM: null,
    gardenFacing: false,
    mainRoad: false,
    tags: [],
    ...details,
  };
}

const LEGAL = {
  id: "01a17293-46c8-7292-99f1-495712c09701",
  code: "legal" as const,
  basis: "flat" as const,
  amountPaise: 10_000_00n,
};

/** Every 1,000 sq.ft plot is ₹10,10,000 now. */
const IN_FORCE: PriceList = { baseRatePaisePerSqft: 1_000_00n, premiums: [], charges: [LEGAL] };

/** ₹1,200 per sq.ft, Corner adds ₹100, and Transformer side takes off ₹1,300, leaving those plots at zero. */
const DRAFT: PriceList = {
  baseRatePaisePerSqft: 1_200_00n,
  premiums: [
    { id: "01a17293-46c8-7292-99f1-495712c09601", when: "corner", ratePaisePerSqft: 100_00n },
    { id: "01a17293-46c8-7292-99f1-495712c09602", when: "tag", tag: "Transformer side", ratePaisePerSqft: -1_300_00n },
  ],
  charges: [LEGAL],
};

function ready(plots: BoardPlot[], statuses: Record<string, PlotStatus>, leftOut = 0) {
  const preview = previewOf({ draft: DRAFT, inForce: IN_FORCE, plots, statusOf: (plotId) => statuses[plotId] });
  return { status: "ready" as const, preview, leftOut };
}

const SITE = ready([plot("1"), plot("2", { isCorner: true }), plot("3", { tags: ["Transformer side"] }), plot("4")], {
  "plot-1": "available",
  "plot-2": "held",
  "plot-3": "reserved",
  "plot-4": "booked",
});

const table = () => screen.getByRole("region", { name: "Each plot's price now and under this draft" });
const rowNumbers = () =>
  within(table())
    .getAllByRole("rowheader")
    .map((cell) => cell.textContent)
    .filter((text) => !text?.startsWith("Total"));

describe("DraftPreview (spec 0010, AC-5)", () => {
  // covers: AC-19
  it("is a table with a header for every column, inside its own focusable scrolling region", () => {
    renderWithIntl(<DraftPreview preview={SITE} />);

    expect(table()).toHaveAttribute("tabindex", "0");
    expect(
      within(table())
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["Plot", "Area", "Premiums met", "Price now", "Draft price", "Change"]);
  });

  it("lists each plot's price now and under the draft, the change in words, and the totals", () => {
    renderWithIntl(<DraftPreview preview={SITE} />);

    const [, first, second, third, totals] = within(table()).getAllByRole("row");
    expect(first).toHaveTextContent("1");
    expect(first).toHaveTextContent("₹10,10,000");
    expect(first).toHaveTextContent("₹12,10,000");
    expect(first).toHaveTextContent("Up +₹2,00,000 (+19.8%)");
    expect(second).toHaveTextContent("Corner");
    expect(second).toHaveTextContent("Up +₹3,00,000 (+29.7%)");
    expect(third).toHaveTextContent("Transformer side");
    expect(third).toHaveTextContent("No price");
    expect(totals).toHaveTextContent("Total, 3 plots");
    expect(totals).toHaveTextContent("₹30,30,000");
    expect(totals).toHaveTextContent("3 plots priced");
    expect(totals).toHaveTextContent("₹25,20,000");
    expect(totals).toHaveTextContent("2 plots priced");
    expect(screen.getByText("1 booked plot keeps its sale price.")).toBeInTheDocument();
  });

  it("names every plot left with no price, as a polite status, not an alert", () => {
    renderWithIntl(<DraftPreview preview={SITE} />);

    const problem = screen.getByRole("status");
    expect(problem).toHaveTextContent("1 plot would have no price under this draft, so it can't be published.");
    expect(problem).toHaveTextContent("Plot 3: the base rate and its premiums come to zero or less.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("lists at most 20 plot numbers per reason, and says when no plot is on sale", () => {
    const plots = Array.from({ length: 25 }, (_, index) => plot(String(index + 1), { tags: ["Transformer side"] }));
    renderWithIntl(<DraftPreview preview={ready(plots, {})} />);

    expect(screen.getByRole("status")).toHaveTextContent(
      "Plots 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, and 5 more: the base rate",
    );
    expect(
      screen.getByText("No plot is Available, Held, or Reserved right now, so publishing changes no plot's price."),
    ).toBeInTheDocument();
  });

  it("sorts by plot order, then by the biggest rise or fall from the Change header", async () => {
    const user = userEvent.setup();
    renderWithIntl(<DraftPreview preview={SITE} />);

    expect(screen.getByRole("columnheader", { name: "Plot" })).toHaveAttribute("aria-sort", "ascending");
    expect(rowNumbers()).toEqual(["1", "2", "3"]);

    await user.click(screen.getByRole("button", { name: "Change" }));
    expect(screen.getByRole("columnheader", { name: "Change" })).toHaveAttribute("aria-sort", "descending");
    expect(screen.getByRole("columnheader", { name: "Plot" })).not.toHaveAttribute("aria-sort");
    expect(rowNumbers()).toEqual(["2", "1", "3"]);

    await user.click(screen.getByRole("button", { name: "Change" }));
    expect(screen.getByRole("columnheader", { name: "Change" })).toHaveAttribute("aria-sort", "ascending");
    expect(rowNumbers()).toEqual(["1", "2", "3"]);

    await user.click(screen.getByRole("button", { name: "Plot" }));
    expect(rowNumbers()).toEqual(["1", "2", "3"]);
  });

  it("keeps the table in a region keyboard users can scroll", () => {
    renderWithIntl(<DraftPreview preview={SITE} />);

    expect(table()).toHaveAttribute("tabindex", "0");
  });

  it("says when rows are left out, when there is no base rate, while loading, and on a failed load", async () => {
    const user = userEvent.setup();
    const { rerender } = renderWithIntl(<DraftPreview preview={{ ...SITE, leftOut: 1 }} />);
    expect(
      screen.getByText("Premiums and charges with no amount yet are left out of these prices until you fill them in."),
    ).toBeInTheDocument();

    rerender(<DraftPreview preview={{ status: "no_base_rate" }} />);
    expect(screen.getByText("Enter a base rate to see every plot's price under this draft.")).toBeInTheDocument();

    rerender(<DraftPreview preview={{ status: "loading" }} />);
    expect(screen.getByRole("status")).toHaveTextContent("Pricing every plot…");

    const retry = vi.fn();
    rerender(<DraftPreview preview={{ status: "error", retry }} />);
    await user.click(within(screen.getByRole("alert")).getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });
});
