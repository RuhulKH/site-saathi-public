import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "@/test/intl";

import { AreaText } from "./area-text";

describe("AreaText", () => {
  // covers: AC-6
  it("shows square feet with the unit from common.json", () => {
    renderWithIntl(<AreaText sqFt={1200} />);

    expect(screen.getByText("1,200 sq ft")).toBeInTheDocument();
  });

  // covers: AC-6
  it("keeps a half square foot", () => {
    renderWithIntl(<AreaText sqFt={1200.5} />);

    expect(screen.getByText("1,200.5 sq ft")).toBeInTheDocument();
  });
});
