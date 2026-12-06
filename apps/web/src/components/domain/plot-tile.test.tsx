import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "@/test/intl";

import { PlotTile } from "./plot-tile";

describe("PlotTile, on a read only board", () => {
  // covers: AC-2
  it("reads the number, area, and status word to screen readers", () => {
    renderWithIntl(<PlotTile number="45" status="booked" areaSqFt={1200} />);

    expect(screen.getByText("Plot 45, 1,200 sq ft, Booked")).toBeInTheDocument();
  });

  it("leaves the area out of the name when it is unknown", () => {
    renderWithIntl(<PlotTile number="A-12" status="held" />);

    expect(screen.getByText("Plot A-12, Held")).toBeInTheDocument();
  });

  it("hides the visual label so screen readers hear it once", () => {
    const { container } = renderWithIntl(<PlotTile number="45" status="booked" areaSqFt={1200} />);

    const visual = container.querySelector('[data-plot-status="booked"] [aria-hidden="true"]');
    expect(visual).toHaveTextContent("45");
    expect(visual).toHaveTextContent("1,200 sq ft");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  // covers: AC-2
  it("carries the status letter for forced colors mode, where patterns disappear", () => {
    const { container } = renderWithIntl(<PlotTile number="45" status="not_for_sale" />);

    expect(container.querySelector("[data-forced-letter]")).toHaveTextContent("N");
  });

  it("shows the price in the short form, and reads it in the name", () => {
    renderWithIntl(<PlotTile number="45" status="available" pricePaise={125000000n} />);

    expect(screen.getByText("₹12.5 L")).toBeInTheDocument();
    expect(screen.getByText("Plot 45, ₹12.5 L, Available")).toBeInTheDocument();
  });
});

/** axe compares words, ignoring case and punctuation. */
const words = (text: string) =>
  text
    .replaceAll(/[^\p{L}\p{N}\s]/gu, "")
    .toLowerCase()
    .split(/\s+/)
    .join(" ");

/** The text a sighted user reads on the tile, as axe's label in name rule measures it (on screen only). */
function visibleTextOf(button: HTMLElement) {
  const visible = button.cloneNode(true) as HTMLElement;
  // The status letter shows only in forced colors mode, where axe never runs; `sr-only` text is off screen.
  visible.querySelectorAll("[data-forced-letter], .sr-only").forEach((element) => element.remove());
  return visible.textContent;
}

describe("PlotTile, on the status board", () => {
  it("is a button named by the number, area, and status", () => {
    renderWithIntl(<PlotTile number="45" status="available" areaSqFt={1200.5} onSelect={() => {}} />);

    expect(screen.getByRole("button", { name: "Plot 45, 1,200.5 sq ft, Available" })).toBeInTheDocument();
  });

  // covers: spec 0009 AC-19
  it("names the button with its visible text, in order and with a space (WCAG 2.5.3, label in name)", () => {
    renderWithIntl(<PlotTile number="5" status="booked" areaSqFt={474} onSelect={() => {}} />);

    const name = "Plot 5, 474 sq ft, Booked";
    const button = screen.getByRole("button", { name });
    expect(visibleTextOf(button)).toBe("5 474 sq ft");
    expect(words(name)).toContain(words(visibleTextOf(button)));
  });

  // covers: spec 0010 AC-9
  it("reads the short price after the area, as shown, with a space before it (label in name)", () => {
    renderWithIntl(
      <PlotTile number="12" status="available" areaSqFt={1234.56} pricePaise={19_01_840_00n} onSelect={() => {}} />,
    );

    const name = "Plot 12, 1,234.56 sq ft, ₹19.02 L, Available";
    const button = screen.getByRole("button", { name });
    expect(visibleTextOf(button)).toBe("12 1,234.56 sq ft ₹19.02 L");
    expect(words(name)).toContain(words(visibleTextOf(button)));
  });

  // covers: spec 0009 AC-19
  it("shows only the number when the area is unknown, which the name starts with", () => {
    renderWithIntl(<PlotTile number="A-12" status="held" onSelect={() => {}} />);

    const button = screen.getByRole("button", { name: "Plot A-12, Held" });
    const visible = button.cloneNode(true) as HTMLElement;
    visible.querySelector("[data-forced-letter]")?.remove();
    expect(visible.textContent).toBe("A-12");
  });

  it("calls onSelect when pressed", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    renderWithIntl(<PlotTile number="45" status="available" onSelect={onSelect} />);

    await user.click(screen.getByRole("button", { name: "Plot 45, Available" }));

    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("can be chosen from the keyboard", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    renderWithIntl(<PlotTile number="45" status="available" onSelect={onSelect} />);

    await user.tab();
    await user.keyboard("{Enter}");

    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("says whether it is selected", () => {
    const { rerender } = renderWithIntl(<PlotTile number="45" status="available" onSelect={() => {}} />);
    expect(screen.getByRole("button", { name: "Plot 45, Available" })).toHaveAttribute("aria-pressed", "false");

    rerender(<PlotTile number="45" status="available" selected onSelect={() => {}} />);
    expect(screen.getByRole("button", { name: "Plot 45, Available" })).toHaveAttribute("aria-pressed", "true");
  });
});

// Spec 0015, AC-7: a broker's own live allocated plots are marked by a badge and "Yours" in the name, not by color.
describe("PlotTile, a broker's own plot", () => {
  it("adds Yours to the name after the status and shows a badge with an icon", () => {
    const { container } = renderWithIntl(
      <PlotTile number="45" status="available" areaSqFt={1200} mine onSelect={() => {}} />,
    );

    const button = screen.getByRole("button", { name: "Plot 45, 1,200 sq ft, Available, Yours" });
    expect(container.querySelector("[data-mine] svg")).not.toBeNull();
    // The name still starts with the visible text (label in name).
    expect(words(button.getAttribute("aria-label") ?? "")).toContain(words(visibleTextOf(button) ?? ""));
  });

  it("names neither Yours nor a badge on someone else's plot", () => {
    const { container } = renderWithIntl(<PlotTile number="45" status="available" onSelect={() => {}} />);
    expect(screen.getByRole("button", { name: "Plot 45, Available" })).toBeInTheDocument();
    expect(container.querySelector("[data-mine]")).toBeNull();
  });
});
