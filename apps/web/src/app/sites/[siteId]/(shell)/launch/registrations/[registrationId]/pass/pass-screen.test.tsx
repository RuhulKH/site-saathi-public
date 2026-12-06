import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { fakeApi, renderWithApi } from "@/test/trpc";

import { PassScreen } from "./pass-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));

// Spec 0018, AC-14: the QR pass to print.

const REGISTRATION_ID = "01a17293-46c8-7292-99f1-495712c0a101";
const TOKEN = "AbCdEfGhIjKlMnOpQrStUv";

const PASS = {
  outcome: "pass" as const,
  token: TOKEN,
  number: "AP/REG/0042",
  name: "Ravi Desai",
  mobileLast4: "0005",
  startsAt: new Date("2027-01-23T05:30:00.000Z"),
  cashDeadlineAt: new Date("2027-01-23T12:30:00.000Z"),
  venue: { name: null, address: null },
  selectionsAllowed: 3,
  site: {
    name: "Aladdin Park",
    address: {
      line: "Plot Road 1",
      locality: "Changodar",
      taluka: null,
      district: "Ahmedabad",
      state: "GJ",
      pin: "382213",
    },
  },
};

function renderPass(answer: unknown) {
  const api = fakeApi({ "registrations.pass": () => answer });
  return renderWithApi(
    <PassScreen siteId={IDS.site} registrationId={REGISTRATION_ID} backSegment="launch" />,
    api.link,
  );
}

describe("PassScreen (spec 0018, AC-14)", () => {
  it("prints the pass as a receipt slot: the QR, the number, the masked mobile, the launch, and the cash deadline", async () => {
    const { container } = renderPass(PASS);
    expect(await screen.findByRole("heading", { name: "Pass AP/REG/0042" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "QR code for registration AP/REG/0042" })).toBeTruthy();
    expect(screen.getByText("Ending 0005")).toBeTruthy();
    expect(screen.queryByText(/9123400005/)).toBeNull();
    expect(screen.getByText("23 Jan 2027, 11:00 AM")).toBeTruthy();
    expect(screen.getByText("3 selections")).toBeTruthy();
    expect(screen.getByText("Pay for selected plots in cash by 23 Jan 2027, 6:00 PM")).toBeTruthy();
    // With no venue set, the venue is the site's address.
    expect(screen.getAllByText("Plot Road 1, Changodar, Ahmedabad, Gujarat 382213").length).toBeGreaterThan(0);
    expect(container.querySelector('[data-slot="receipt"] svg')).not.toBeNull();
    expect(screen.getByRole("button", { name: "Print pass" })).toBeTruthy();
    // The pass code is in the QR only, never as text on the page.
    expect(container.textContent).not.toContain(TOKEN);
  });

  it("says the pass is ready once a fee is paid, with no QR", async () => {
    const { container } = renderPass({ outcome: "no_selections" });
    expect(await screen.findByText("There is no pass yet: it is ready once a fee is paid.")).toBeTruthy();
    expect(container.querySelector('[data-slot="receipt"]')).toBeNull();
    expect(screen.queryByRole("button", { name: "Print pass" })).toBeNull();
  });

  // Spec 0018, milestone 8: an old link or bookmark to a cancelled or closed launch's pass prints nothing.
  it.each([
    ["cancelled", "This launch was cancelled"],
    ["ended", "This launch has ended"],
  ])("says a %s launch's pass no longer works, with nothing to print", async (reason, title) => {
    const { container } = renderPass({ outcome: "registration_closed", reason });
    expect(await screen.findByText(title)).toBeTruthy();
    expect(screen.getByText("Your QR pass no longer works.")).toBeTruthy();
    expect(container.querySelector('[data-slot="receipt"]')).toBeNull();
    expect(screen.queryByRole("img", { name: /QR code/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Print pass" })).toBeNull();
  });
});
