import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "@/test/intl";

import { PlotActionPanel, type PanelPlot } from "./plot-action-panel";

const PLOT: PanelPlot = { number: "12", status: "available", widthFt: 12, depthFt: 40, areaSqft: 480, facing: "ne" };

const fact = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling as HTMLElement;

describe("PlotActionPanel (spec 0005, AC-17)", () => {
  it("shows the plot's status, area, size, and facing", () => {
    renderWithIntl(<PlotActionPanel open onOpenChange={vi.fn()} plot={PLOT} />);

    expect(screen.getByRole("dialog", { name: "Plot 12" })).toBeInTheDocument();
    expect(fact("Status")).toHaveTextContent("Available");
    expect(fact("Area")).toHaveTextContent("480 sq ft");
    expect(fact("Size")).toHaveTextContent("12 × 40 ft");
    expect(fact("Facing")).toHaveTextContent("North east");
  });

  it("says Not set for a size or facing the plot does not have", () => {
    renderWithIntl(<PlotActionPanel open onOpenChange={vi.fn()} plot={{ ...PLOT, widthFt: null, facing: null }} />);

    expect(fact("Size")).toHaveTextContent("Not set");
    expect(fact("Facing")).toHaveTextContent("Not set");
  });

  it("shows the viewer's content and only the actions it is given", () => {
    const { rerender } = renderWithIntl(
      <PlotActionPanel open onOpenChange={vi.fn()} plot={PLOT} actions={<button type="button">Hold this plot</button>}>
        <p>Plot 12 is held for you</p>
      </PlotActionPanel>,
    );
    const panel = screen.getByRole("dialog");
    expect(within(panel).getByText("Plot 12 is held for you")).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Hold this plot" })).toBeInTheDocument();

    rerender(<PlotActionPanel open onOpenChange={vi.fn()} plot={PLOT} />);

    const buttons = within(screen.getByRole("dialog")).getAllByRole("button");
    expect(buttons).toEqual([within(screen.getByRole("dialog")).getByRole("button", { name: "Close" })]);
  });
});
