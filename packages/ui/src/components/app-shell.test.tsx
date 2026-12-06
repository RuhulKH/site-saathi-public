import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { AppShell, type AppShellNavItem, PageHeader } from "./app-shell";

function Icon({ className }: { className?: string }) {
  return <svg aria-hidden="true" className={className} />;
}

function navItems(count: number, activeIndex = 0): AppShellNavItem[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `item-${index + 1}`,
    label: `Item ${index + 1}`,
    href: `/item-${index + 1}`,
    icon: Icon,
    active: index === activeIndex,
  }));
}

const LABELS = { skipToContent: "Skip to main content", navigation: "Main navigation", more: "More", close: "Close" };

function renderShell(items: AppShellNavItem[], linkComponent?: React.ComponentProps<typeof AppShell>["linkComponent"]) {
  return render(
    <AppShell
      items={items}
      linkComponent={linkComponent}
      brand={<span>SiteSaathi</span>}
      brandMark={<span aria-hidden="true">S</span>}
      headerActions={<button type="button">Account</button>}
      labels={LABELS}
    >
      <p>Screen content</p>
    </AppShell>,
  );
}

/** Sidebar, icon rail, and bottom bar, in document order; CSS shows one per width. */
function navs() {
  const [sidebar, rail, bottomBar] = screen.getAllByRole("navigation", { name: "Main navigation" });
  return { sidebar: sidebar!, rail: rail!, bottomBar: bottomBar! };
}

describe("AppShell", () => {
  // covers: AC-3
  it("starts with a skip link to the main landmark", async () => {
    const user = userEvent.setup();
    renderShell(navItems(1));

    await user.tab();

    const skip = screen.getByRole("link", { name: "Skip to main content" });
    expect(skip).toHaveFocus();
    expect(skip).toHaveAttribute("href", "#main");
    expect(screen.getByRole("main")).toHaveAttribute("id", "main");
    expect(screen.getByRole("main")).toHaveTextContent("Screen content");
  });

  // covers: AC-7
  it("renders the sidebar, the icon rail, and the bottom bar from the same items", () => {
    renderShell(navItems(3));

    const { sidebar, rail, bottomBar } = navs();
    for (const nav of [sidebar, rail, bottomBar]) {
      expect(
        within(nav)
          .getAllByRole("link")
          .map((link) => link.getAttribute("href")),
      ).toEqual(["/item-1", "/item-2", "/item-3"]);
    }
  });

  // covers: AC-7
  it("gives every icon rail link an accessible name", () => {
    renderShell(navItems(3));

    expect(
      within(navs().rail)
        .getAllByRole("link")
        .map((link) => link.getAttribute("aria-label")),
    ).toEqual(["Item 1", "Item 2", "Item 3"]);
  });

  it("marks the active item as the current page", () => {
    renderShell(navItems(3, 1));

    for (const nav of Object.values(navs())) {
      expect(within(nav).getByRole("link", { current: "page" })).toHaveAttribute("href", "/item-2");
    }
  });

  // covers: AC-7
  it("shows up to five items in the bottom bar with no More button", () => {
    renderShell(navItems(5));

    const { bottomBar } = navs();
    expect(within(bottomBar).getAllByRole("link")).toHaveLength(5);
    expect(within(bottomBar).queryByRole("button", { name: "More" })).not.toBeInTheDocument();
  });

  // covers: AC-7
  it("puts four items and a More button in the bottom bar when there are more than five", () => {
    renderShell(navItems(8));

    const { bottomBar } = navs();
    expect(
      within(bottomBar)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Item 1", "Item 2", "Item 3", "Item 4"]);
    expect(within(bottomBar).getByRole("button", { name: "More" })).toBeInTheDocument();
  });

  // covers: AC-7
  it("opens the rest from the More sheet and closes it when one is chosen", async () => {
    const user = userEvent.setup();
    // Navigates client side, as Next's Link does, so jsdom does not try to load a page.
    function ClientLink({ onClick, ...props }: React.ComponentProps<"a"> & { onClick?: () => void }) {
      return (
        // Link fakes: href and content come in through props, as with the real link.
        // eslint-disable-next-line jsx-a11y/anchor-has-content, jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
        <a
          {...props}
          onClick={(event) => {
            event.preventDefault();
            onClick?.();
          }}
        />
      );
    }
    renderShell(navItems(8), ClientLink);

    await user.click(within(navs().bottomBar).getByRole("button", { name: "More" }));

    const sheet = await screen.findByRole("dialog", { name: "More" });
    expect(
      within(sheet)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Item 5", "Item 6", "Item 7", "Item 8"]);
    expect(within(sheet).getByRole("button", { name: "Close" })).toBeInTheDocument();

    await user.click(within(sheet).getByRole("link", { name: "Item 6" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "More" })).not.toBeInTheDocument());
  });

  it("renders every nav link through the app's link component", () => {
    function RouterLink(props: React.ComponentProps<"a">) {
      // eslint-disable-next-line jsx-a11y/anchor-has-content -- the content comes in through props
      return <a data-router-link="" {...props} />;
    }
    renderShell(navItems(3), RouterLink);

    for (const nav of Object.values(navs())) {
      for (const link of within(nav).getAllByRole("link")) {
        expect(link).toHaveAttribute("data-router-link");
      }
    }
  });

  it("places the header actions in the top bar", () => {
    renderShell(navItems(1));

    expect(within(screen.getByRole("banner")).getByRole("button", { name: "Account" })).toBeInTheDocument();
  });
});

describe("PageHeader", () => {
  it("renders one h1 with the supporting line and the actions", () => {
    render(
      <PageHeader
        title="Bookings"
        description="Every booking on this site"
        actions={<button type="button">New booking</button>}
      />,
    );

    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1, name: "Bookings" })).toBeInTheDocument();
    expect(screen.getByText("Every booking on this site")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New booking" })).toBeInTheDocument();
  });
});
