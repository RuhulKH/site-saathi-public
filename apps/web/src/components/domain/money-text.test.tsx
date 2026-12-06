import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "@/test/intl";

import { MoneyText } from "./money-text";

describe("MoneyText", () => {
  // covers: AC-6
  it("shows the full form by default", () => {
    renderWithIntl(<MoneyText paise={125000050n} />);

    expect(screen.getByText("₹12,50,000.50")).toBeInTheDocument();
  });

  // covers: AC-6
  it("shows two decimals in receipt mode", () => {
    renderWithIntl(<MoneyText paise={120000n} mode="receipt" />);

    expect(screen.getByText("₹1,200.00")).toBeInTheDocument();
  });

  it("shows a reversal with the minus before the rupee sign", () => {
    renderWithIntl(<MoneyText paise={-12500000n} />);

    expect(screen.getByText("-₹1,25,000")).toBeInTheDocument();
  });

  it("shows the short form to the eye and the full amount to screen readers", () => {
    renderWithIntl(<MoneyText paise={125000000n} mode="short" />);

    expect(screen.getByText("₹12.5 L")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("₹12,50,000")).not.toHaveAttribute("aria-hidden");
  });

  it("does not repeat a short amount under one lakh, which is already full", () => {
    const { container } = renderWithIntl(<MoneyText paise={5000000n} mode="short" />);

    expect(container).toHaveTextContent(/^₹50,000$/);
    expect(container.querySelector("[aria-hidden]")).toBeNull();
  });
});
