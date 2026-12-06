import { PLOT_STATUS_META, PLOT_STATUSES } from "@site-saathi/ui/lib/plot-status";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "@/test/intl";

import { StatusBadge, StatusSwatch } from "./status-badge";

const WORDS = {
  available: "Available",
  held: "Held",
  booked: "Booked",
  reserved: "Reserved",
  owner_share: "Owner share",
  not_for_sale: "Not for sale",
  blocked: "Blocked",
} as const;

describe("StatusBadge", () => {
  // covers: AC-2
  it.each(PLOT_STATUSES)("shows the swatch, letter, and word for %s", (status) => {
    const { container } = renderWithIntl(<StatusBadge status={status} />);

    expect(screen.getByText(WORDS[status])).toBeInTheDocument();
    const swatch = container.querySelector(`[data-plot-status="${status}"]`);
    expect(swatch).toHaveTextContent(PLOT_STATUS_META[status].letter);
  });

  it("reads as the word alone, with the swatch hidden from screen readers", () => {
    const { container } = renderWithIntl(<StatusBadge status="owner_share" />);

    expect(container.querySelector("[data-plot-status]")).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector('[data-slot="status-badge"]')).toHaveTextContent("OOwner share");
  });
});

describe("StatusSwatch", () => {
  it("is decorative and carries the status for the fill and pattern styles", () => {
    const { container } = renderWithIntl(<StatusSwatch status="blocked" />);

    const swatch = container.firstElementChild;
    expect(swatch).toHaveAttribute("aria-hidden", "true");
    expect(swatch).toHaveAttribute("data-plot-status", "blocked");
    expect(swatch).toHaveTextContent("X");
  });
});
