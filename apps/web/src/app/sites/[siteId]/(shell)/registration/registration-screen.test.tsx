import { act, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { fakeApi, FakeEventSource, renderWithApi } from "@/test/trpc";

import { RegistrationScreen } from "./registration-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));

// Spec 0018, AC-9: a customer's own registration, KYC basics, fee, and pass.

const REGISTRATION_ID = "01a17293-46c8-7292-99f1-495712c0a101";
const SITE = {
  name: "Aladdin Park",
  address: { line: "Plot Road 1", locality: "Changodar", taluka: null, district: "Ahmedabad", state: "GJ", pin: null },
};
const LAUNCH = {
  id: "launch-1",
  status: "published",
  startsAt: new Date("2027-01-23T05:30:00.000Z"),
  cashDeadlineAt: new Date("2027-01-23T12:30:00.000Z"),
  venue: null,
  feePerSelectionPaise: 10_000n,
  maxSelections: 5,
  officeMobile: "9876500000",
};
const KYC = {
  kyc: {
    recordId: null,
    version: null,
    occupation: null,
    aadhaar: null,
    pan: null,
    noPanForm60: false,
    address: null,
    documents: { aadhaar_front: null, aadhaar_back: null, pan: null, form60: null, photo: null },
    consent: null,
    lastWithdrawal: null,
    verified: null,
    status: "incomplete",
    missing: [],
  },
  notice: { version: "1", builderName: "Sample Builder", contact: null },
};

function mine(overrides: Record<string, unknown> = {}) {
  return {
    registration: { id: REGISTRATION_ID, number: "AP/REG/0007", selectionsAllowed: 0, selectionsUsed: 0 },
    launch: LAUNCH,
    newerLaunchOpen: false,
    selectionGate: null,
    kycMissing: ["address", "aadhaar", "consent"],
    pass: null,
    fees: [],
    site: SITE,
    ...overrides,
  };
}

const PAID = {
  registration: { id: REGISTRATION_ID, number: "AP/REG/0007", selectionsAllowed: 3, selectionsUsed: 0 },
  kycMissing: [],
  fees: [
    {
      paymentId: IDS.payment,
      receiptNumber: "AP/2026-27/00051",
      selections: 3,
      amountPaise: 30_000n,
      receivedAt: new Date(),
    },
  ],
};
const PASS = { token: "AbCdEfGhIjKlMnOpQrStUv", name: "Neha Joshi", mobileLast4: "0011" };

/** Sends one live event on the screen's stream. */
function sendEvent(event: Record<string, unknown>) {
  const source = FakeEventSource.instances[0]!;
  act(() =>
    source.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ siteId: IDS.site, at: new Date().toISOString(), ...event }),
      }),
    ),
  );
}

function renderScreen(answer: () => unknown) {
  const api = fakeApi({ "registrations.mine": answer, "kyc.mine": () => KYC });
  renderWithApi(<RegistrationScreen siteId={IDS.site} slug="aladdin-park" />, api.link);
  return api;
}

beforeEach(() => {
  FakeEventSource.instances.length = 0;
  vi.stubGlobal("EventSource", FakeEventSource);
});

describe("RegistrationScreen (spec 0018, AC-9)", () => {
  it("shows the three steps in words, and the pass only once a fee is paid", async () => {
    renderScreen(() => mine());
    expect(await screen.findByRole("heading", { name: "Registration AP/REG/0007" })).toBeTruthy();
    expect(screen.getByText("Still needed: Address, Aadhaar, Consent")).toBeTruthy();
    expect(screen.getByText("Pay ₹100 per selection at the site office, up to 5.")).toBeTruthy();
    expect(screen.getByText("Your pass is ready once a fee is paid.")).toBeTruthy();
    expect(screen.getAllByText("Step 1: To do")).toHaveLength(1);
    expect(screen.queryByRole("img", { name: /QR code/ })).toBeNull();
  });

  it("shows the QR pass and the fee's receipt once staff take a fee", async () => {
    renderScreen(() => mine({ ...PAID, pass: PASS }));
    expect(await screen.findByRole("img", { name: "QR code for registration AP/REG/0007" })).toBeTruthy();
    expect(screen.getByText("Your KYC basics are complete.")).toBeTruthy();
    expect(screen.getByText("3 selections paid")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Receipt AP/2026-27/00051" }).getAttribute("href")).toBe(
      `/sites/${IDS.site}/receipts/${IDS.payment}`,
    );
    expect(screen.getByText("Step 3: Done")).toBeTruthy();
  });

  it("refetches on its own registration's event only", async () => {
    let calls = 0;
    renderScreen(() => {
      calls += 1;
      return mine();
    });
    await screen.findByRole("heading", { name: "Registration AP/REG/0007" });
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const source = FakeEventSource.instances[0]!;
    const send = (registrationId: string) =>
      act(() =>
        source.dispatchEvent(
          new MessageEvent("message", {
            data: JSON.stringify({
              type: "registrations.changed",
              siteId: IDS.site,
              launchId: "launch-1",
              registrationId,
              at: new Date().toISOString(),
            }),
          }),
        ),
      );
    const before = calls;
    send("someone-else");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toBe(before);
    send(REGISTRATION_ID);
    await waitFor(() => expect(calls).toBe(before + 1));
  });

  it("tells a customer with no registration where to register", async () => {
    renderScreen(() => mine({ registration: null }));
    expect(await screen.findByText("You are not registered for this site's launch")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the launch page" }).getAttribute("href")).toBe(
      "/launch/aladdin-park",
    );
  });

  // Spec 0018, milestone 8: once the registration's own launch is cancelled or closed, one notice replaces the fee
  // and pass steps; the header and the KYC step stay.
  describe("the ended launch notice (AC-9, AC-14)", () => {
    const cancelled = { ...LAUNCH, status: "cancelled" };

    it("on a cancelled launch with a fee: the pass no longer works, whom to call, and the receipts", async () => {
      renderScreen(() => mine({ ...PAID, launch: cancelled }));
      expect(await screen.findByRole("heading", { name: "This launch was cancelled" })).toBeTruthy();
      expect(screen.getByText("Your QR pass no longer works.")).toBeTruthy();
      expect(screen.getByText("Please contact the site office for any fee you paid.")).toBeTruthy();
      expect(screen.getByRole("link", { name: /^Call / }).getAttribute("href")).toBe("tel:+919876500000");
      expect(screen.getByRole("link", { name: "Receipt AP/2026-27/00051" }).getAttribute("href")).toBe(
        `/sites/${IDS.site}/receipts/${IDS.payment}`,
      );
      // The header and the KYC step stay; the fee step, the selections, and the pass go.
      expect(screen.getByRole("heading", { name: "Registration AP/REG/0007" })).toBeTruthy();
      expect(screen.getByRole("heading", { name: "KYC basics" })).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "Pay the registration fee" })).toBeNull();
      expect(screen.queryByRole("heading", { name: "Your QR pass" })).toBeNull();
      expect(screen.queryByText("3 selections paid")).toBeNull();
      expect(screen.queryByRole("link", { name: "Print pass" })).toBeNull();
      expect(screen.queryByRole("link", { name: "Open the launch page" })).toBeNull();
    });

    it("on a cancelled launch with no fee: only the title", async () => {
      renderScreen(() => mine({ launch: cancelled }));
      expect(await screen.findByRole("heading", { name: "This launch was cancelled" })).toBeTruthy();
      expect(screen.queryByText("Your QR pass no longer works.")).toBeNull();
      expect(screen.queryByText("Please contact the site office for any fee you paid.")).toBeNull();
      expect(screen.queryByRole("link", { name: /^Call / })).toBeNull();
    });

    it("on a closed launch: ended, and the pass no longer works", async () => {
      renderScreen(() => mine({ ...PAID, launch: { ...LAUNCH, status: "closed" } }));
      expect(await screen.findByRole("heading", { name: "This launch has ended" })).toBeTruthy();
      expect(screen.getByText("Your QR pass no longer works.")).toBeTruthy();
      expect(screen.queryByText("Please contact the site office for any fee you paid.")).toBeNull();
      expect(screen.queryByRole("img", { name: /QR code/ })).toBeNull();
    });

    it("links to the launch page while a newer launch is published", async () => {
      renderScreen(() => mine({ ...PAID, launch: cancelled, newerLaunchOpen: true }));
      await screen.findByRole("heading", { name: "This launch was cancelled" });
      expect(screen.getByRole("link", { name: "Open the launch page" }).getAttribute("href")).toBe(
        "/launch/aladdin-park",
      );
    });

    it("drops an open page's pass for the notice on launch.changed, with no reload", async () => {
      let launch: Record<string, unknown> = LAUNCH;
      renderScreen(() => mine({ ...PAID, launch, pass: launch.status === "published" ? PASS : null }));
      expect(await screen.findByRole("img", { name: "QR code for registration AP/REG/0007" })).toBeTruthy();
      await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));

      launch = cancelled;
      sendEvent({ type: "launch.changed", launchId: "launch-1" });
      expect(await screen.findByRole("heading", { name: "This launch was cancelled" })).toBeTruthy();
      expect(screen.queryByRole("img", { name: /QR code/ })).toBeNull();
    });
  });
});
