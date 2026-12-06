import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "@/test/intl";

import { AmountDisplay } from "./amount-display";

describe("AmountDisplay", () => {
  it("shows the amount in full, never short, with its caption", () => {
    renderWithIntl(<AmountDisplay paise={8_40_00_000_00n} caption="Cash received today" />);

    expect(screen.getByText("₹8,40,00,000")).toBeInTheDocument();
    expect(screen.getByText("Cash received today")).toBeInTheDocument();
  });
});
