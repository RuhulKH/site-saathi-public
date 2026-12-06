import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PLOT_STATUSES } from "../lib/plot-status";
import { StatusPatternDefs, statusPatternId } from "./status-pattern-defs";

function patternFor(container: HTMLElement, id: string) {
  const pattern = container.querySelector(`pattern[id="${id}"]`);
  if (!pattern) {
    throw new Error(`no <pattern id="${id}">`);
  }
  return pattern;
}

describe("statusPatternId", () => {
  it("names the SVG pattern a map shape fills with", () => {
    expect(statusPatternId("owner_share")).toBe("plot-pattern-owner_share");
  });
});

describe("StatusPatternDefs", () => {
  it("hides the definitions from assistive tech and the tab order", () => {
    const { container } = render(<StatusPatternDefs />);

    const svg = container.querySelector("svg")!;
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("focusable", "false");
  });

  // covers: AC-2
  it("defines one pattern per status", () => {
    const { container } = render(<StatusPatternDefs />);

    expect([...container.querySelectorAll("pattern")].map((pattern) => pattern.id)).toEqual(
      PLOT_STATUSES.map(statusPatternId),
    );
  });

  // covers: AC-2
  it("fills Available solid, with no pattern lines", () => {
    const { container } = render(<StatusPatternDefs />);

    const available = patternFor(container, "plot-pattern-available");
    expect(available.querySelector("rect")).toHaveStyle({ fill: "var(--status-available)" });
    expect(available.querySelector("path")).toBeNull();
  });

  // covers: AC-2
  it("draws line patterns as strokes and shape patterns as fills, in the status pattern color", () => {
    const { container } = render(<StatusPatternDefs />);

    // Read the inline style as written: jsdom computes `fill: none` as a transparent color.
    const held = patternFor(container, "plot-pattern-held").querySelector("path")!.getAttribute("style");
    expect(held).toContain("fill: none");
    expect(held).toContain("stroke: var(--status-held-pattern)");
    expect(held).toContain("stroke-width: 2");

    const reserved = patternFor(container, "plot-pattern-reserved").querySelector("path")!.getAttribute("style");
    expect(reserved).toContain("fill: var(--status-reserved-pattern)");
    expect(reserved).not.toContain("stroke");
  });

  it("scales every tile for a map drawn in its own units, and leaves them alone by default", () => {
    const { container, rerender } = render(<StatusPatternDefs />);
    expect(patternFor(container, "plot-pattern-held")).not.toHaveAttribute("patternTransform");

    rerender(<StatusPatternDefs scale={2.5} />);
    for (const pattern of container.querySelectorAll("pattern")) {
      expect(pattern).toHaveAttribute("patternTransform", "scale(2.5)");
    }
  });

  it("uses each pattern's own tile size", () => {
    const { container } = render(<StatusPatternDefs />);

    const notForSale = patternFor(container, "plot-pattern-not_for_sale");
    expect(notForSale).toHaveAttribute("width", "14");
    expect(notForSale).toHaveAttribute("height", "14");
  });
});
