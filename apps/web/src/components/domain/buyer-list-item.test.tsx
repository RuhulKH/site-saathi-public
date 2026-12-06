import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "@/test/intl";

import { BuyerListItem } from "./buyer-list-item";

describe("BuyerListItem", () => {
  it("shows the buyer's initials, name, and grouped phone number", () => {
    renderWithIntl(<BuyerListItem name="Asha Verma" phone="+919876543210" />);

    expect(screen.getByText("AV")).toBeInTheDocument();
    expect(screen.getByText("Asha Verma")).toBeInTheDocument();
    expect(screen.getByText("98765 43210")).toBeInTheDocument();
  });

  it("shows a person icon instead of initials for an empty name", () => {
    const { container } = renderWithIntl(<BuyerListItem name="" phone="9876543210" />);

    const fallback = container.querySelector('[data-slot="avatar-fallback"]')!;
    expect(fallback.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(fallback).toHaveTextContent(/^$/);
  });

  // covers: AC-2
  it("shows the plot with its status word, not color alone", () => {
    renderWithIntl(<BuyerListItem name="Asha Verma" phone="9876543210" plot={{ number: "45", status: "held" }} />);

    expect(screen.getByText("Plot 45")).toBeInTheDocument();
    expect(screen.getByText("Held")).toBeInTheDocument();
  });

  it("is plain content without onSelect", () => {
    renderWithIntl(<BuyerListItem name="Asha Verma" phone="9876543210" />);

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("becomes a toggle button with onSelect", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    renderWithIntl(<BuyerListItem name="Asha Verma" phone="9876543210" selected onSelect={onSelect} />);

    const row = screen.getByRole("button", { name: /Asha Verma/ });
    expect(row).toHaveAttribute("aria-pressed", "true");

    await user.click(row);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});
