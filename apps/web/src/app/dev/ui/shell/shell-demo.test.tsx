import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "@/test/intl";

import { ShellDemo } from "./shell-demo";

function navs() {
  const [sidebar, , bottomBar] = screen.getAllByRole("navigation", { name: "Main navigation" });
  return { sidebar: sidebar!, bottomBar: bottomBar! };
}

const labels = (nav: HTMLElement) =>
  within(nav)
    .getAllByRole("link")
    .map((link) => link.textContent);

describe("ShellDemo (the /dev/ui/shell preview)", () => {
  // covers: AC-7
  it("shows all eight items when no role is given", () => {
    renderWithIntl(<ShellDemo role={null} />);

    expect(labels(navs().sidebar)).toEqual([
      "Dashboard",
      "Site map",
      "Bookings",
      "Buyers",
      "Collections",
      "Brokers",
      "Reports",
      "Settings",
    ]);
  });

  // covers: AC-7
  it("puts four items and More in the phone bottom bar, with the rest in the More sheet", async () => {
    const user = userEvent.setup();
    renderWithIntl(<ShellDemo role={null} />);

    const { bottomBar } = navs();
    expect(labels(bottomBar)).toEqual(["Dashboard", "Site map", "Bookings", "Buyers"]);

    await user.click(within(bottomBar).getByRole("button", { name: "More" }));

    const sheet = await screen.findByRole("dialog", { name: "More" });
    expect(
      within(sheet)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Collections", "Brokers", "Reports", "Settings"]);
  });

  // covers: AC-7
  it("hides Collections, Brokers, and Settings from a broker, with no More button", () => {
    renderWithIntl(<ShellDemo role="broker" />);

    const { sidebar, bottomBar } = navs();
    // Brokers see their own sales report (report.sales, mode own).
    expect(labels(sidebar)).toEqual(["Dashboard", "Site map", "Bookings", "Buyers", "Reports"]);
    expect(within(bottomBar).queryByRole("button", { name: "More" })).not.toBeInTheDocument();
  });

  it("shows an accountant the money screens but not buyers or brokers", () => {
    renderWithIntl(<ShellDemo role="accountant" />);

    expect(labels(navs().sidebar)).toEqual(["Dashboard", "Site map", "Bookings", "Collections", "Reports"]);
  });
});
