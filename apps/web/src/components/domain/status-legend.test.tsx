import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "@/test/intl";

import { StatusLegend } from "./status-legend";

describe("StatusLegend", () => {
  // covers: AC-2
  it("lists every status in board order under the legend title", () => {
    renderWithIntl(<StatusLegend />);

    const list = screen.getByRole("list", { name: "Plot status" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["AAvailable", "HHeld", "BBooked", "RReserved", "OOwner share", "NNot for sale", "XBlocked"]);
  });

  // covers: AC-2
  it("pairs each word with its pattern swatch", () => {
    const { container } = renderWithIntl(<StatusLegend />);

    const swatches = [...container.querySelectorAll("[data-plot-status]")].map((swatch) =>
      swatch.getAttribute("data-plot-status"),
    );
    expect(swatches).toEqual(["available", "held", "booked", "reserved", "owner_share", "not_for_sale", "blocked"]);
  });

  it("shows plot counts with singular and plural wording", () => {
    renderWithIntl(<StatusLegend statuses={["available", "booked", "held"]} counts={{ available: 1, booked: 12 }} />);

    const items = within(screen.getByRole("list", { name: "Plot status" })).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("Available1 plot");
    expect(items[1]).toHaveTextContent("Booked12 plots");
    expect(items[2]).toHaveTextContent(/^HHeld$/);
  });

  it("shows a count of zero", () => {
    renderWithIntl(<StatusLegend statuses={["blocked"]} counts={{ blocked: 0 }} />);

    expect(screen.getByText("0 plots")).toBeInTheDocument();
  });
});
