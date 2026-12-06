import { toast } from "@site-saathi/ui/components/sonner";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { fakeApi, FakeEventSource, renderWithApi, type Handler } from "@/test/trpc";

import type { PersonKyc } from "../bookings/[bookingId]/kyc-section";
import { LaunchScreen } from "./launch-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}));

// Spec 0018, milestone 2: the Launch screen's thin thread (AC-1, AC-2, AC-10, AC-12, AC-13).

const LAUNCH_ID = "01a17293-46c8-7292-99f1-495712c0a001";
const REGISTRATION_ID = "01a17293-46c8-7292-99f1-495712c0a101";
const NOW = new Date("2026-12-02T05:30:00.000Z");
const START = new Date("2027-01-23T05:30:00.000Z"); // 23 Jan 2027, 11:00 AM India time

function launch(overrides: Record<string, unknown> = {}) {
  return {
    id: LAUNCH_ID,
    status: "published" as const,
    startsAt: START,
    onlineClosesAt: new Date("2027-01-22T14:30:00.000Z"),
    cashDeadlineAt: new Date("2027-01-23T12:30:00.000Z"),
    selectionOpensAt: new Date("2027-01-23T05:40:00.000Z"),
    feePerSelectionPaise: 10_000n,
    maxSelections: 5,
    venueName: "Site office",
    venueAddress: null,
    officeMobile: "9876500000",
    version: 2,
    publishedAt: NOW,
    cancelledAt: null,
    cancelReason: null,
    closedAt: null,
    ...overrides,
  };
}

function overview(overrides: Record<string, unknown> = {}) {
  return {
    launch: launch(),
    ended: false,
    totals: { registrations: 1, withFee: 0, selectionsSold: 0, feesPaise: 0n },
    feeFrozen: false,
    maxAllowed: 0,
    privacyContactSet: true,
    publicPath: "/launch/aladdin-park",
    now: NOW,
    ...overrides,
  };
}

const KYC: PersonKyc = {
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
  missing: ["address", "aadhaar"],
};

function detail(overrides: Record<string, unknown> = {}) {
  return {
    id: REGISTRATION_ID,
    launchId: LAUNCH_ID,
    number: "AP/REG/0001",
    channel: "counter" as const,
    customer: { id: "customer-1", name: "Ravi Desai", mobile: "9123400005" },
    kycMissing: [],
    selectionsAllowed: 0,
    selectionsUsed: 0,
    feesPaise: 0n,
    createdAt: NOW,
    fees: [],
    kycVersion: 2,
    kyc: KYC,
    ...overrides,
  };
}

const RECEIPT = {
  copy: "original" as const,
  purpose: "registration_fee" as const,
  receiptNumber: "AP/2026-27/00051",
  bookingNumber: null,
  issuedAt: NOW,
  amountPaise: 30_000n,
  listPricePaise: null,
  discountPaise: null,
  totalPaise: null,
  buyer: { name: "Ravi Desai", mobile: "9123400005" },
  plot: null,
  receivedBy: "Sample Site Staff",
  site: { name: "Aladdin Park", address: null, rera: null },
  schedule: null,
  registrationFee: {
    registrationNumber: "AP/REG/0001",
    selections: 3,
    feePerSelectionPaise: 10_000n,
    launchStartsAt: START,
    cashDeadlineAt: new Date("2027-01-23T12:30:00.000Z"),
  },
};

const ADMIN = { canManage: true, canRegister: true, canTakeFee: true, canEditKyc: true };
const STAFF = { canManage: false, canRegister: true, canTakeFee: true, canEditKyc: true };

function renderScreen(handlers: Record<string, Handler>, roles = ADMIN) {
  const api = fakeApi({
    "launches.get": () => overview(),
    "registrations.list": () => ({ rows: [], nextCursor: null }),
    ...handlers,
  });
  renderWithApi(<LaunchScreen siteId={IDS.site} builderSettingsHref={null} {...roles} />, api.link);
  return api;
}

beforeEach(() => {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.mocked(toast.success).mockClear();
});

describe("LaunchScreen (spec 0018)", () => {
  it("shows site staff the setup as words, with the status, and no form (AC-1)", async () => {
    renderScreen({}, STAFF);
    expect(await screen.findByText("Status: Published")).toBeTruthy();
    expect(screen.getByText("23 Jan 2027, 11:00 AM")).toBeTruthy();
    expect(screen.getByText("₹100 per selection, up to 5")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(screen.getByText("/launch/aladdin-park")).toBeTruthy();
  });

  it("publishes an unchanged draft at its version, without saving it again (AC-2)", async () => {
    const api = renderScreen({
      "launches.get": () => overview({ launch: launch({ status: "draft", version: 4, publishedAt: null }) }),
      "launches.publish": () => ({ outcome: "published", launch: launch({ version: 5 }) }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Publish" }));
    await waitFor(() =>
      expect(api.inputsOf("launches.publish")).toEqual([{ siteId: IDS.site, launchId: LAUNCH_ID, expectedVersion: 4 }]),
    );
    expect(api.inputsOf("launches.save")).toEqual([]);
    expect(toast.success).toHaveBeenCalledWith("Launch published. Customers can now see the launch page.");
  });

  it("names the fields publishing still needs before any call", async () => {
    const api = renderScreen({
      "launches.get": () => overview({ launch: launch({ status: "draft", officeMobile: null, publishedAt: null }) }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Publish" }));
    expect(await screen.findByText("Publishing needs this.")).toBeTruthy();
    expect(api.inputsOf("launches.save")).toEqual([]);
    expect(api.inputsOf("launches.publish")).toEqual([]);
  });

  it("registers a known mobile under its saved name and opens the registration (AC-10)", async () => {
    const api = renderScreen({
      "customers.lookupByMobile": () => ({ id: "customer-1", name: "Ravi Desai" }),
      "registrations.registerBuyer": () => ({
        outcome: "registered",
        registrationId: REGISTRATION_ID,
        number: "AP/REG/0001",
      }),
      "registrations.detail": () => detail({ kycMissing: ["address", "aadhaar", "consent"] }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Register a buyer" }));
    const dialog = await screen.findByRole("dialog", { name: "Register a buyer" });
    await user.type(within(dialog).getByRole("textbox", { name: /^Mobile/ }), "9123400005");
    expect(await within(dialog).findByDisplayValue("Ravi Desai")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Register" }));

    await waitFor(() =>
      expect(api.inputsOf("registrations.registerBuyer")).toEqual([
        { siteId: IDS.site, buyer: { mobile: "9123400005", name: "Ravi Desai", address: undefined } },
      ]),
    );
    const sheet = await screen.findByRole("dialog", { name: "Registration AP/REG/0001" });
    // KYC basics in words, never color alone (AC-20).
    expect(within(sheet).getByText("Missing: Address, Aadhaar, Consent")).toBeTruthy();
    expect(within(sheet).getByText("The QR pass is ready once a fee is paid.")).toBeTruthy();
  });

  it("takes ₹300 for 3 selections with a clientRef, then shows the receipt to print (AC-12, AC-13)", async () => {
    const api = renderScreen({
      "customers.lookupByMobile": () => null,
      "registrations.registerBuyer": () => ({ outcome: "already_registered", registrationId: REGISTRATION_ID }),
      "registrations.detail": () => detail(),
      "registrations.recordFee": () => ({
        outcome: "fee_recorded",
        replayed: false,
        payment: { id: IDS.payment, receiptNumber: "AP/2026-27/00051" },
        selectionsAllowed: 3,
        receipt: RECEIPT,
      }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Register a buyer" }));
    const dialog = await screen.findByRole("dialog", { name: "Register a buyer" });
    await user.type(within(dialog).getByRole("textbox", { name: /^Mobile/ }), "9123400005");
    await user.type(within(dialog).getByRole("textbox", { name: /^Name/ }), "Ravi Desai");
    await user.click(within(dialog).getByRole("button", { name: "Register" }));

    const sheet = await screen.findByRole("dialog", { name: "Registration AP/REG/0001" });
    expect(within(sheet).getByText("KYC basics complete")).toBeTruthy();
    await user.click(within(sheet).getByRole("button", { name: "Take fee" }));
    const fee = await screen.findByRole("dialog", { name: "Take registration fee" });
    await user.click(within(fee).getByRole("button", { name: "One more selection" }));
    await user.click(within(fee).getByRole("button", { name: "One more selection" }));
    expect(within(fee).getByText("3 selections at ₹100")).toBeTruthy();
    await user.click(within(fee).getByRole("button", { name: "Confirm ₹300 received" }));

    await waitFor(() => expect(api.inputsOf("registrations.recordFee")).toHaveLength(1));
    const [sent] = api.inputsOf("registrations.recordFee") as { clientRef: string }[];
    expect(sent).toEqual({
      siteId: IDS.site,
      registrationId: REGISTRATION_ID,
      selections: 3,
      expectedFeePerSelectionPaise: 10_000n,
      clientRef: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(await screen.findByRole("heading", { name: "Fee recorded, receipt AP/2026-27/00051" })).toBeTruthy();
    expect(screen.getByText("3 selections at ₹100")).toBeTruthy();
    expect(screen.getByText("Registration fee received")).toBeTruthy();
    expect(screen.getByText("Pay for selected plots in cash by 23 Jan 2027, 6:00 PM")).toBeTruthy();
  });

  it("opens spec 0017's person sheet aimed at the registration, with no photo slots (AC-11)", async () => {
    const api = renderScreen({
      "customers.lookupByMobile": () => ({ id: "customer-1", name: "Ravi Desai" }),
      "registrations.registerBuyer": () => ({ outcome: "already_registered", registrationId: REGISTRATION_ID }),
      "registrations.detail": () => detail({ kycMissing: ["address", "aadhaar", "consent"] }),
      "kyc.notice": () => ({ version: "1", builderName: "Sample Builder", contact: null }),
      "kyc.savePerson": () => ({ outcome: "saved", kyc: { ...KYC, address: "7 Lake View", version: 3 } }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Register a buyer" }));
    const dialog = await screen.findByRole("dialog", { name: "Register a buyer" });
    await user.type(within(dialog).getByRole("textbox", { name: /^Mobile/ }), "9123400005");
    await within(dialog).findByDisplayValue("Ravi Desai");
    await user.click(within(dialog).getByRole("button", { name: "Register" }));
    const registration = await screen.findByRole("dialog", { name: "Registration AP/REG/0001" });
    await user.click(within(registration).getByRole("button", { name: "Enter KYC" }));

    const sheet = await screen.findByRole("dialog", { name: "Buyer KYC" });
    expect(within(sheet).getByText(/^Add photos at booking/)).toBeTruthy();
    await user.type(within(sheet).getByRole("textbox", { name: "Address" }), "7 Lake View");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.inputsOf("kyc.savePerson")).toEqual([
        {
          siteId: IDS.site,
          registrationId: REGISTRATION_ID,
          person: "buyer",
          expectedVersion: null,
          address: "7 Lake View",
        },
      ]),
    );
  });

  it("explains a fee refused for missing KYC basics, keeping the entry open", async () => {
    renderScreen({
      "customers.lookupByMobile": () => ({ id: "customer-1", name: "Ravi Desai" }),
      "registrations.registerBuyer": () => ({ outcome: "already_registered", registrationId: REGISTRATION_ID }),
      "registrations.detail": () => detail(),
      "registrations.recordFee": () => ({ outcome: "kyc_basics_missing", missing: ["consent"] }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Register a buyer" }));
    const dialog = await screen.findByRole("dialog", { name: "Register a buyer" });
    await user.type(within(dialog).getByRole("textbox", { name: /^Mobile/ }), "9123400005");
    await within(dialog).findByDisplayValue("Ravi Desai");
    await user.click(within(dialog).getByRole("button", { name: "Register" }));
    const sheet = await screen.findByRole("dialog", { name: "Registration AP/REG/0001" });
    await user.click(within(sheet).getByRole("button", { name: "Take fee" }));
    const fee = await screen.findByRole("dialog", { name: "Take registration fee" });
    await user.click(within(fee).getByRole("button", { name: "Confirm ₹100 received" }));
    expect(await within(fee).findByText("Enter the buyer's KYC basics first. Missing: Consent.")).toBeTruthy();
  });

  it("lists registrations with KYC basics in words, searches, and opens one (AC-15)", async () => {
    const row = {
      id: REGISTRATION_ID,
      number: "AP/REG/0001",
      channel: "online",
      customer: { id: "customer-1", name: "Ravi Desai", mobile: "9123400005" },
      kycMissing: ["consent"],
      selectionsAllowed: 2,
      selectionsUsed: 0,
      feesPaise: 20_000n,
      createdAt: NOW,
    };
    const api = renderScreen({
      "registrations.list": (input: { q?: string }) => ({ rows: input.q === "zzz" ? [] : [row], nextCursor: null }),
      "registrations.detail": () => detail({ selectionsAllowed: 2 }),
    });
    const user = userEvent.setup();
    const table = await screen.findByRole("table");
    expect(within(table).getByText("Ravi Desai")).toBeTruthy();
    expect(within(table).getByText("Missing: Consent")).toBeTruthy();
    expect(within(table).getByText("2 allowed, 0 used")).toBeTruthy();
    expect(within(table).getByText("Online")).toBeTruthy();

    await user.type(screen.getByRole("searchbox", { name: "Search registrations" }), "zzz");
    expect(await screen.findByText("No registration matches “zzz”.")).toBeTruthy();
    expect(api.inputsOf("registrations.list")).toContainEqual(
      expect.objectContaining({ siteId: IDS.site, launchId: LAUNCH_ID, q: "zzz" }),
    );
    await user.clear(screen.getByRole("searchbox", { name: "Search registrations" }));
    const [open] = await screen.findAllByRole("button", { name: "Open registration AP/REG/0001" });
    await user.click(open!);
    expect(await screen.findByRole("dialog", { name: "Registration AP/REG/0001" })).toBeTruthy();
  });

  it("cancels a launch only with a reason, after the confirm (AC-4)", async () => {
    const api = renderScreen({
      "launches.cancel": () => ({ outcome: "cancelled", launch: launch({ status: "cancelled", version: 3 }) }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Cancel launch" }));
    const dialog = await screen.findByRole("dialog", { name: "Cancel this launch?" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel the launch" }));
    expect(await within(dialog).findByText("Enter why the launch is cancelled.")).toBeTruthy();
    expect(api.inputsOf("launches.cancel")).toEqual([]);
    await user.type(within(dialog).getByRole("textbox", { name: /^Reason/ }), "Heavy rain forecast");
    await user.click(within(dialog).getByRole("button", { name: "Cancel the launch" }));
    await waitFor(() =>
      expect(api.inputsOf("launches.cancel")).toEqual([
        { siteId: IDS.site, launchId: LAUNCH_ID, expectedVersion: 2, reason: "Heavy rain forecast" },
      ]),
    );
    expect(toast.success).toHaveBeenCalledWith("Launch cancelled");
  });

  it("reissues a paid registration's pass after the confirm (AC-14)", async () => {
    const api = renderScreen({
      "customers.lookupByMobile": () => ({ id: "customer-1", name: "Ravi Desai" }),
      "registrations.registerBuyer": () => ({ outcome: "already_registered", registrationId: REGISTRATION_ID }),
      "registrations.detail": () => detail({ selectionsAllowed: 2 }),
      "registrations.reissuePass": () => ({ outcome: "reissued" }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Register a buyer" }));
    const dialog = await screen.findByRole("dialog", { name: "Register a buyer" });
    await user.type(within(dialog).getByRole("textbox", { name: /^Mobile/ }), "9123400005");
    await within(dialog).findByDisplayValue("Ravi Desai");
    await user.click(within(dialog).getByRole("button", { name: "Register" }));
    const sheet = await screen.findByRole("dialog", { name: "Registration AP/REG/0001" });
    await user.click(within(sheet).getByRole("button", { name: "Reissue pass" }));
    const confirm = await screen.findByRole("dialog", { name: "Reissue this pass?" });
    await user.click(within(confirm).getByRole("button", { name: "Reissue pass" }));
    await waitFor(() =>
      expect(api.inputsOf("registrations.reissuePass")).toEqual([
        { siteId: IDS.site, registrationId: REGISTRATION_ID },
      ]),
    );
    expect(toast.success).toHaveBeenCalledWith("New pass issued. Print it for the buyer.");
  });

  describe("the Registration sheet's actions (spec 0018, milestone 8)", () => {
    const paidRow = {
      id: REGISTRATION_ID,
      number: "AP/REG/0001",
      channel: "counter",
      customer: { id: "customer-1", name: "Ravi Desai", mobile: "9123400005" },
      kycMissing: [],
      selectionsAllowed: 2,
      selectionsUsed: 0,
      feesPaise: 20_000n,
      createdAt: NOW,
    };
    const paidDetail = () =>
      detail({
        selectionsAllowed: 2,
        feesPaise: 20_000n,
        fees: [
          {
            paymentId: IDS.payment,
            receiptNumber: "AP/2026-27/00051",
            selections: 2,
            amountPaise: 20_000n,
            receivedAt: NOW,
          },
        ],
      });
    const openSheet = async (user: ReturnType<typeof userEvent.setup>) => {
      const [open] = await screen.findAllByRole("button", { name: "Open registration AP/REG/0001" });
      await user.click(open!);
      const sheet = await screen.findByRole("dialog", { name: "Registration AP/REG/0001" });
      await within(sheet).findByRole("link", { name: "Receipt AP/2026-27/00051" });
      return sheet;
    };

    it("keeps an ended launch's sheet read only: its fees, and no Take fee, Reissue pass, or Print pass (AC-15)", async () => {
      renderScreen({
        "launches.get": () =>
          overview({
            launch: launch({ status: "cancelled", version: 3, cancelledAt: NOW, cancelReason: "Heavy rain" }),
            ended: true,
          }),
        "registrations.list": () => ({ rows: [paidRow], nextCursor: null }),
        "registrations.detail": paidDetail,
      });
      const sheet = await openSheet(userEvent.setup());
      expect(within(sheet).queryByRole("button", { name: "Take fee" })).toBeNull();
      expect(within(sheet).queryByRole("button", { name: "Reissue pass" })).toBeNull();
      expect(within(sheet).queryByRole("link", { name: "Print pass" })).toBeNull();
    });

    it("prints and reissues a published launch's pass, and stops taking fees once selection opens (AC-12, AC-14)", async () => {
      // Postgres's clock says selection opened (the start plus 10 minutes) a minute ago.
      renderScreen({
        "launches.get": () => overview({ now: new Date("2027-01-23T05:41:00.000Z") }),
        "registrations.list": () => ({ rows: [paidRow], nextCursor: null }),
        "registrations.detail": paidDetail,
      });
      const sheet = await openSheet(userEvent.setup());
      expect(within(sheet).getByRole("link", { name: "Print pass" }).getAttribute("href")).toBe(
        `/sites/${IDS.site}/launch/registrations/${REGISTRATION_ID}/pass`,
      );
      expect(within(sheet).getByRole("button", { name: "Reissue pass" })).toBeTruthy();
      expect(within(sheet).queryByRole("button", { name: "Take fee" })).toBeNull();
    });
  });
});
