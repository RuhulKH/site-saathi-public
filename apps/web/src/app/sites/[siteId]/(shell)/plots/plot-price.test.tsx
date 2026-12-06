import type { BoardPlot } from "@site-saathi/api/modules/plots/service";
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "@/test/intl";

import { PlotPrice, type CurrentList } from "./plot-price";

const PLOT: BoardPlot = {
  id: "01a17293-46c8-7292-99f1-495712c09301",
  number: "12",
  sortOrder: 12,
  widthFt: 30.87,
  depthFt: 40,
  areaSqft: 1234.56,
  facing: "e",
  isCorner: true,
  roadWidthM: null,
  gardenFacing: false,
  mainRoad: false,
  tags: [],
};

/** The spec's worked example (spec 0010, AC-4). */
const LIST: NonNullable<CurrentList> = {
  id: "01a17293-46c8-7292-99f1-495712c09801",
  version: 3,
  effectiveFrom: new Date("2026-11-01T00:00:00Z"),
  baseRatePaisePerSqft: 120_000n,
  premiums: [
    { id: "01a17293-46c8-7292-99f1-495712c09901", when: "corner", ratePaisePerSqft: 10_000n },
    { id: "01a17293-46c8-7292-99f1-495712c09902", when: "facing", facings: ["e", "ne"], ratePaisePerSqft: 5_000n },
  ],
  charges: [
    { id: "01a17293-46c8-7292-99f1-495712c09a01", code: "development", basis: "per_sqft", amountPaise: 15_000n },
    { id: "01a17293-46c8-7292-99f1-495712c09a02", code: "legal", basis: "flat", amountPaise: 15_000_00n },
    { id: "01a17293-46c8-7292-99f1-495712c09a03", code: "registration", basis: "flat", amountPaise: 10_000_00n },
    { id: "01a17293-46c8-7292-99f1-495712c09a04", code: "maintenance_deposit", basis: "flat", amountPaise: 25_000_00n },
  ],
};

describe("PlotPrice (spec 0010, AC-9)", () => {
  it("shows each line with its words and rate, then the list price, to the rupee", () => {
    renderWithIntl(<PlotPrice plot={PLOT} status="available" list={LIST} />);

    const section = screen.getByRole("region", { name: "Price" });
    const rows = within(section)
      .getAllByRole("term")
      .map((term) => [term.textContent, term.nextElementSibling?.textContent]);
    expect(rows).toEqual([
      ["Base rate₹1,200 per sq.ft", "₹14,81,472"],
      ["Corneradds ₹100 per sq.ft", "₹1,23,456"],
      ["Facing E, NEadds ₹50 per sq.ft", "₹61,728"],
      ["Development₹150 per sq.ft", "₹1,85,184"],
      ["LegalPer plot", "₹15,000"],
      ["RegistrationPer plot", "₹10,000"],
      ["Maintenance depositPer plot", "₹25,000"],
      ["List price", "₹19,01,840"],
    ]);
  });

  it("says the price is not set while no list is in force, and unavailable when the plot has none", () => {
    const { rerender } = renderWithIntl(<PlotPrice plot={PLOT} status="held" list={null} />);
    expect(screen.getByText("Price not set yet.")).toBeInTheDocument();

    const rebate = { ...LIST, premiums: [{ ...LIST.premiums[0]!, ratePaisePerSqft: -120_000n }] };
    rerender(<PlotPrice plot={PLOT} status="reserved" list={rebate} />);
    expect(screen.getByText("Price unavailable, ask the office.")).toBeInTheDocument();
  });

  // Spec 0014, AC-5: buyers may request a Reserved or Owner share plot, so both show their price.
  it.each(["reserved", "owner_share"] as const)("shows the price on a %s plot", (status) => {
    renderWithIntl(<PlotPrice plot={PLOT} status={status} list={LIST} />);

    expect(within(screen.getByRole("region", { name: "Price" })).getByText("₹19,01,840")).toBeInTheDocument();
  });

  it.each(["booked", "not_for_sale", "blocked"] as const)("shows no price on a %s plot", (status) => {
    renderWithIntl(<PlotPrice plot={PLOT} status={status} list={LIST} />);

    expect(screen.queryByRole("region", { name: "Price" })).not.toBeInTheDocument();
  });
});
