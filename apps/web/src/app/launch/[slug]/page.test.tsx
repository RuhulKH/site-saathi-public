import { getMessages } from "@site-saathi/i18n/messages";
import { screen } from "@testing-library/react";
import { createTranslator } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "@/test/intl";

// Spec 0018, AC-5, AC-6: the public launch page and its metadata, rendered as the server would.

const api = vi.hoisted(() => ({ getPublicLaunch: vi.fn(), appUrl: vi.fn(() => new URL("https://app.example.in/")) }));
vi.mock("@/lib/public-api", () => api);
vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async (namespace: string) =>
    createTranslator({ locale: "en-IN", messages: getMessages("en-IN"), namespace: namespace as never }),
  ),
}));
const navigation = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock("next/navigation", () => navigation);

const { default: PublicLaunchPage, generateMetadata } = await import("./page");

const START = new Date("2027-01-23T05:30:00.000Z");

function page(overrides: Record<string, unknown> = {}) {
  return {
    state: "open",
    site: {
      name: "Aladdin Park",
      location: { locality: "Changodar", district: "Ahmedabad", state: "GJ" },
      address: {
        line: "Plot Road 1",
        locality: "Changodar",
        taluka: null,
        district: "Ahmedabad",
        state: "GJ",
        pin: "382213",
      },
      approvals: [{ kind: "rera", label: null, number: "PR/GJ/AHMEDABAD/2026/1234" }],
    },
    launch: {
      id: "launch-1",
      startsAt: START,
      onlineClosesAt: new Date("2027-01-22T14:30:00.000Z"),
      cashDeadlineAt: new Date("2027-01-23T12:30:00.000Z"),
      selectionOpensAt: new Date("2027-01-23T05:40:00.000Z"),
      feePerSelectionPaise: 10_000n,
      maxSelections: 5,
      venue: null,
      officeMobile: "9876500000",
    },
    plots: { count: 126, minAreaSqft: 1200, maxAreaSqft: 2400 },
    ...overrides,
  };
}

const params = (slug: string) => ({ params: Promise.resolve({ slug }) });

async function renderPage(answer: unknown, slug = "aladdin-park") {
  api.getPublicLaunch.mockResolvedValue(answer);
  return renderWithIntl(await PublicLaunchPage(params(slug)));
}

beforeEach(() => {
  api.getPublicLaunch.mockReset();
  navigation.notFound.mockClear();
});

describe("the public launch page (AC-5)", () => {
  it("shows what, where, and when, the fee and cap, the cash deadline, and Register while open", async () => {
    await renderPage(page());
    expect(screen.getByRole("heading", { level: 1, name: "Aladdin Park" })).toBeTruthy();
    expect(screen.getByText("Changodar, Ahmedabad, Gujarat")).toBeTruthy();
    expect(screen.getByText("Registration is open")).toBeTruthy();
    expect(screen.getByText("₹100 per plot you want to select, up to 5")).toBeTruthy();
    expect(screen.getByText("Pay for selected plots in cash by 23 Jan 2027, 6:00 PM")).toBeTruthy();
    expect(screen.getByText("126 plots, 1,200 sq ft to 2,400 sq ft")).toBeTruthy();
    expect(screen.getByText("RERA: PR/GJ/AHMEDABAD/2026/1234")).toBeTruthy();
    // With no venue set, the venue is the site's address.
    expect(screen.getAllByText("Plot Road 1, Changodar, Ahmedabad, Gujarat 382213")).toHaveLength(2);
    expect(screen.getByRole("link", { name: "Register" }).getAttribute("href")).toBe("/launch/aladdin-park/register");
    expect(screen.getAllByRole("listitem").length).toBeGreaterThanOrEqual(4);
  });

  it("offers no Register when online sign up is off, closed, or the site is Sold out", async () => {
    for (const [state, notice] of [
      ["office_only", "Register at the site office"],
      ["online_closed", "Online registration has closed. Please visit the site office"],
      ["under_way", "The launch is under way"],
      ["sold_out", "All plots are sold"],
    ] as const) {
      const { unmount } = await renderPage(page({ state }));
      expect(screen.getByText(notice), state).toBeTruthy();
      expect(screen.queryByRole("link", { name: "Register" }), state).toBeNull();
      unmount();
    }
  });

  it("names a cancelled launch, and says not open with no launch, never showing a launch card", async () => {
    const { unmount } = await renderPage(page({ state: "cancelled", launch: null }));
    expect(screen.getByText("This launch was cancelled")).toBeTruthy();
    expect(screen.queryByText("Launch details")).toBeNull();
    unmount();
    await renderPage(page({ state: "not_open", launch: null, plots: null }));
    expect(screen.getByText("Registration is not open yet")).toBeTruthy();
    expect(screen.queryByText(/^\d+ plots,/)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Plots" })).toBeNull();
  });

  it("finds no page for a malformed slug without asking the API, or for one the API does not know", async () => {
    await expect(PublicLaunchPage(params("Not A Slug!"))).rejects.toThrow("NEXT_NOT_FOUND");
    expect(api.getPublicLaunch).not.toHaveBeenCalled();
    api.getPublicLaunch.mockResolvedValue(null);
    await expect(PublicLaunchPage(params("no-such-site"))).rejects.toThrow("NEXT_NOT_FOUND");
  });
});

describe("the page's metadata (AC-6)", () => {
  it("is never indexed, links absolutely from APP_URL, and carries a large image card", async () => {
    api.getPublicLaunch.mockResolvedValue(page());
    const metadata = await generateMetadata(params("aladdin-park"));
    expect(metadata).toMatchObject({
      metadataBase: new URL("https://app.example.in/"),
      title: { absolute: "Aladdin Park: plot launch on 23 Jan 2027, 11:00 AM" },
      robots: { index: false, follow: false },
      openGraph: { type: "website", url: "/launch/aladdin-park" },
      twitter: { card: "summary_large_image" },
    });
    expect(String(metadata.description)).toContain("₹100");
    expect(String(metadata.description).length).toBeLessThanOrEqual(160);
  });

  it("cuts a long site name to keep the title within 60 characters", async () => {
    api.getPublicLaunch.mockResolvedValue(
      page({ site: { ...page().site, name: "Shree Ganesh Residency Phase Two Extension Plots" } }),
    );
    const { title } = await generateMetadata(params("aladdin-park"));
    const text = (title as { absolute: string }).absolute;
    expect(text.length).toBeLessThanOrEqual(60);
    expect(text).toMatch(/^Shree Ganesh .*…: plot launch on 23 Jan 2027, 11:00 AM$/);
  });
});
