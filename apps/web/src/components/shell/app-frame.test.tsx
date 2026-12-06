import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { accessFailures } from "@/lib/access-errors";
import { FakeEventSource, fakeApi, renderWithApi } from "@/test/trpc";

import { AppFrame, type AppFrameProps } from "./app-frame";

const navigation = vi.hoisted(() => ({ pathname: "/" }));

vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@/lib/auth-client", () => ({
  authClient: { useSession: () => ({ data: null, isPending: false }), signOut: vi.fn() },
}));

const SITE_A = "01a17293-46c8-7292-99f1-495712c09227";
const SITE_B = "01a17293-46c8-7292-99f1-495712c09228";
const SITE_C = "01a17293-46c8-7292-99f1-495712c09229";
const DASHBOARD = `/sites/${SITE_A}/dashboard`;

const ONE_SITE: Omit<AppFrameProps, "children"> = {
  site: { id: SITE_A, name: "Aladdin Park" },
  sites: [{ id: SITE_A, name: "Aladdin Park", tenantId: "t1", status: "launched" }],
  tenants: [{ id: "t1", name: "Sample Builder" }],
  isSuperAdmin: false,
  actions: { "site.view": "all" },
};

function renderAt(pathname: string, props: Partial<Omit<AppFrameProps, "children">> = {}, decidable = 0) {
  navigation.pathname = pathname;
  window.history.replaceState(null, "", pathname);
  // Spec 0014: the Requests badge asks for the count only for callers who may decide requests.
  const api = fakeApi({ "requests.decidableCount": () => ({ open: decidable }) });
  const view = renderWithApi(
    <AppFrame {...ONE_SITE} {...props}>
      <p>Dashboard content</p>
    </AppFrame>,
    api.link,
  );
  return { ...view, api };
}

const sidebar = () => screen.getAllByRole("navigation", { name: "Main navigation" })[0]!;

describe("AppFrame", () => {
  beforeEach(() => {
    navigation.pathname = DASHBOARD;
    FakeEventSource.instances = [];
    vi.stubGlobal("EventSource", FakeEventSource);
  });

  afterEach(() => {
    act(() => accessFailures.clear());
    vi.unstubAllGlobals();
  });

  // Spec 0014, AC-9: the Requests item counts the open requests this user may decide, and refetches live.
  it("badges Requests with the count to decide, read live, only for those who may decide", async () => {
    const { api } = renderAt(
      DASHBOARD,
      { actions: { "site.view": "all", "request.view": "all", "reserved_booking.decide": "all" } },
      2,
    );

    expect(await within(sidebar()).findByRole("link", { name: "Requests 2 requests to decide" })).toBeVisible();
    const before = api.inputsOf("requests.decidableCount").length;
    act(() => FakeEventSource.instances[0]!.requestsChanged(SITE_A));
    await vi.waitFor(() => expect(api.inputsOf("requests.decidableCount").length).toBeGreaterThan(before));
  });

  it("shows Requests with no badge, and asks for no count, to staff", () => {
    const { api } = renderAt(DASHBOARD, { actions: { "site.view": "all", "request.view": "all" } });

    expect(within(sidebar()).getByRole("link", { name: "Requests" })).toBeVisible();
    expect(api.inputsOf("requests.decidableCount")).toEqual([]);
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  // covers: AC-5, AC-7
  it("labels the shell from nav.json and common.json, with links under the site", () => {
    renderAt(DASHBOARD);

    expect(screen.getAllByRole("navigation", { name: "Main navigation" })).toHaveLength(3);
    expect(screen.getByRole("link", { name: "Skip to main content" })).toBeInTheDocument();
    expect(within(sidebar()).getByRole("link", { name: "Dashboard" })).toHaveAttribute("href", DASHBOARD);
  });

  it("renders the screen inside the main landmark", () => {
    renderAt(DASHBOARD);

    expect(screen.getByRole("main")).toHaveTextContent("Dashboard content");
  });

  it("marks the dashboard current on the dashboard and its sub pages, not on look alike paths", () => {
    renderAt(`${DASHBOARD}/plots/45`);
    expect(within(sidebar()).getByRole("link", { name: "Dashboard" })).toHaveAttribute("aria-current", "page");
  });

  it("does not mark the dashboard current on a path that only starts with the same letters", () => {
    renderAt(`${DASHBOARD}s`);

    expect(within(sidebar()).getByRole("link", { name: "Dashboard" })).not.toHaveAttribute("aria-current");
  });

  it("shows only the items the user's actions allow (AC-20)", () => {
    renderAt(DASHBOARD, { actions: { "site.view": "none" } });

    expect(within(sidebar()).queryByRole("link", { name: "Dashboard" })).not.toBeInTheDocument();
  });

  it("names the current site without a switcher when the user has one site", () => {
    renderAt(DASHBOARD);

    const banner = screen.getByRole("banner");
    expect(within(banner).getByText("Current site: Aladdin Park")).toBeInTheDocument();
    expect(within(banner).queryByRole("button", { name: /Switch site/ })).not.toBeInTheDocument();
  });

  it("offers a site switcher when the user has more than one site (AC-20)", () => {
    renderAt(DASHBOARD, {
      sites: [...ONE_SITE.sites, { id: SITE_B, name: "Green Acres", tenantId: "t1", status: "pre_launch" }],
    });

    expect(
      within(screen.getByRole("banner")).getByRole("button", { name: "Switch site. Current site: Aladdin Park" }),
    ).toBeInTheDocument();
  });

  // covers: spec 0012 AC-14
  it("lists Closed sites last in the switcher, marked Closed in words", async () => {
    const user = userEvent.setup();
    renderAt(DASHBOARD, {
      sites: [
        { id: SITE_C, name: "Aaron Enclave", tenantId: "t1", status: "closed" },
        ...ONE_SITE.sites,
        { id: SITE_B, name: "Green Acres", tenantId: "t1", status: "sold_out" },
      ],
    });

    await user.click(screen.getByRole("button", { name: "Switch site. Current site: Aladdin Park" }));

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Aladdin ParkCurrent site",
      "Green Acres",
      "Aaron EnclaveClosed",
    ]);
  });

  it("swaps the page for the forbidden view when a client call is refused on this page (AC-20)", () => {
    renderAt(DASHBOARD);
    act(() => accessFailures.report({ code: "FORBIDDEN", reason: "no_permission" }));

    expect(screen.getByRole("heading", { level: 1, name: "You do not have access here" })).toBeInTheDocument();
    expect(screen.getByText("Reason code for support: no_permission")).toBeInTheDocument();
    expect(screen.queryByText("Dashboard content")).not.toBeInTheDocument();
  });

  it("shows the suspended screen for tenant_suspended and the not found view for NOT_FOUND", () => {
    renderAt(DASHBOARD);
    act(() => accessFailures.report({ code: "FORBIDDEN", reason: "tenant_suspended" }));
    expect(screen.getByRole("heading", { level: 1, name: "Account suspended" })).toBeInTheDocument();

    act(() => accessFailures.report({ code: "NOT_FOUND", reason: null }));
    expect(screen.getByRole("heading", { level: 1, name: "Page not found" })).toBeInTheDocument();
  });

  it("shows the account area in the top bar", () => {
    renderAt(DASHBOARD);

    expect(within(screen.getByRole("banner")).getByText("Sign in")).toHaveAttribute("href", "/login");
  });
});
