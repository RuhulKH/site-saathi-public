import { bookingKycStatus } from "@site-saathi/api/modules/kyc/rules";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { uploadKycDocument } from "@/lib/kyc-upload";
import { counterPlans, IDS } from "@/test/bookings";
import { fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { BookingScreen, type BookingDetail, type KycAccess } from "./booking-screen";
import type { BookingKyc, PersonKyc } from "./kyc-section";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
// The upload goes to the files route over XMLHttpRequest, outside tRPC.
vi.mock("@/lib/kyc-upload", async (original) => ({
  ...(await original<typeof import("@/lib/kyc-upload")>()),
  uploadKycDocument: vi.fn(),
}));

const SITE = IDS.site;
const rupees = (value: number) => BigInt(value) * 100n;
const ROW = (n: number) => `01a17293-46c8-7292-99f1-495712c098${String(n).padStart(2, "0")}`;
const OTHER_PAYMENT = "01a17293-46c8-7292-99f1-495712c09702";

type Line = BookingDetail["rows"][number];
const line = (n: number, row: Partial<Line> & Pick<Line, "kind" | "amountPaise">): Line => ({
  id: ROW(n),
  seq: n,
  dueDate: null,
  stageName: null,
  paidPaise: 0n,
  leftPaise: row.amountPaise - (row.paidPaise ?? 0n),
  status: "due",
  overdue: false,
  originalAmountPaise: null,
  ...row,
});

/**
 * Plot 12, moved from "25% down, 24 monthly" to "Development linked": the down payment paid, installment 1 closed at
 * what was paid, installment 2 replaced, the booking row overdue, a dated stage row, and one awaiting Registry.
 */
const DETAIL: BookingDetail = {
  booking: {
    id: IDS.booking,
    number: "AP-B-0007",
    status: "active",
    bookedAt: new Date("2026-12-20T05:00:00Z"),
    plot: { id: IDS.plot, number: "12" },
    buyer: { name: "Asha Patel", mobile: "9876543210" },
  },
  salePrice: {
    listPricePaise: rupees(10_00_000),
    discountPaise: 0n,
    totalPaise: rupees(10_00_000),
    lines: [],
    discountReason: null,
  },
  plotPricePaise: rupees(10_00_000),
  plan: {
    seq: 2,
    source: "site_plan",
    name: "Development linked",
    type: "milestone",
    discountPaise: 0n,
    payablePaise: rupees(10_00_000),
    startsOn: "2027-01-25",
  },
  rows: [
    line(1, {
      kind: "down_payment",
      amountPaise: rupees(2_50_000),
      paidPaise: rupees(2_50_000),
      status: "paid",
      dueDate: "2026-12-27",
    }),
    line(2, {
      kind: "monthly",
      number: 1,
      count: 24,
      amountPaise: rupees(10_000),
      paidPaise: rupees(10_000),
      status: "paid",
      dueDate: "2027-01-05",
      originalAmountPaise: rupees(31_250),
    }),
    line(3, {
      kind: "monthly",
      number: 2,
      count: 24,
      amountPaise: rupees(31_250),
      status: "superseded",
      dueDate: "2027-02-05",
    }),
    line(4, {
      kind: "plan_row",
      label: "Booking",
      amountPaise: rupees(74_000),
      paidPaise: rupees(20_000),
      status: "partially_paid",
      dueDate: "2027-02-01",
      overdue: true,
    }),
    line(5, {
      kind: "plan_row",
      label: "Boundary wall",
      amountPaise: rupees(2_22_000),
      dueDate: "2027-03-01",
      stageName: "Boundary wall",
    }),
    line(6, { kind: "plan_row", label: "Registry", amountPaise: rupees(4_44_000), stageName: "Registry" }),
  ],
  totals: {
    payablePaise: rupees(10_00_000),
    paidPaise: rupees(2_80_000),
    balancePaise: rupees(7_20_000),
    overduePaise: rupees(54_000),
  },
  nextDue: {
    kind: "plan_row",
    label: "Booking",
    dueDate: "2027-02-01",
    stageName: null,
    leftPaise: rupees(54_000),
  },
  payments: [
    {
      id: IDS.payment,
      receiptNumber: "AP/2026-27/00001",
      receivedAt: new Date("2026-12-20T05:00:00Z"),
      purpose: "booking_amount",
      direction: "incoming",
      amountPaise: rupees(51_000),
      receivedBy: "Meera",
    },
    {
      id: OTHER_PAYMENT,
      receiptNumber: "AP/2026-27/00004",
      receivedAt: new Date("2027-01-10T06:30:00Z"),
      purpose: "installment",
      direction: "incoming",
      amountPaise: rupees(2_29_000),
      receivedBy: null,
    },
  ],
  planHistory: [
    {
      seq: 1,
      source: "site_plan",
      name: "25% down, 24 monthly",
      status: "replaced",
      assignedBy: "Meera",
      assignedAt: new Date("2026-12-20T05:00:00Z"),
      reason: null,
    },
    {
      seq: 2,
      source: "site_plan",
      name: "Development linked",
      status: "current",
      assignedBy: "Ravi",
      assignedAt: new Date("2027-01-25T05:00:00Z"),
      reason: "Buyer chose stage payments",
    },
  ],
  today: "2027-02-10",
  kycStatus: "incomplete",
};

/** A booking from before payment plans (AC-10): no plan, no rows, its booking amount applied to nothing. */
const NO_PLAN: BookingDetail = {
  ...DETAIL,
  plan: null,
  rows: [],
  totals: {
    payablePaise: rupees(10_00_000),
    paidPaise: rupees(51_000),
    balancePaise: rupees(9_49_000),
    overduePaise: 0n,
  },
  nextDue: null,
  payments: DETAIL.payments.slice(0, 1),
  planHistory: [],
};

type Permissions = { canCollect: boolean; canChangePlan: boolean; canViewHistory: boolean };
const EVERYTHING: Permissions = { canCollect: true, canChangePlan: true, canViewHistory: true };

function renderBooking(detail: Handler, permissions: Permissions = EVERYTHING) {
  const api = fakeApi({ "bookings.detail": detail, "paymentPlans.forCounter": () => counterPlans() });
  renderWithApi(<BookingScreen siteId={SITE} bookingId={IDS.booking} {...permissions} />, api.link);
  return api;
}

/** The value beside a label in the description list under this card heading. */
function valueIn(heading: string, label: string) {
  const { id } = screen.getByRole("heading", { name: heading });
  const list = document.querySelector<HTMLElement>(`dl[aria-labelledby="${id}"]`)!;
  return within(list).getByText(label, { selector: "dt" }).nextElementSibling as HTMLElement;
}

/** A table's own scrolling region: named, and focusable so a keyboard can scroll it (AC-19). */
function scrollRegion(name: string) {
  const region = screen.getAllByRole("region", { name }).find((element) => element.tabIndex === 0);
  expect(region).toBeDefined();
  return region!;
}

describe("BookingScreen (spec 0011, AC-11, AC-19)", () => {
  it("shows the totals, plan, summary, payments, and plan history of a booking", async () => {
    const api = renderBooking(() => DETAIL);

    expect(await screen.findByRole("heading", { name: "Booking AP-B-0007" })).toBeInTheDocument();
    expect(api.inputsOf("bookings.detail")).toEqual([{ siteId: SITE, bookingId: IDS.booking }]);
    expect(valueIn("Totals", "Payable")).toHaveTextContent("₹10,00,000");
    expect(valueIn("Totals", "Paid")).toHaveTextContent("₹2,80,000");
    expect(valueIn("Totals", "Balance")).toHaveTextContent("₹7,20,000");
    expect(valueIn("Totals", "Overdue")).toHaveTextContent("₹54,000");
    expect(valueIn("Totals", "Next due")).toHaveTextContent("₹54,000 on 1 Feb 2027Booking");

    expect(valueIn("Payment plan", "Plan")).toHaveTextContent("Development linked");
    expect(valueIn("Payment plan", "Type")).toHaveTextContent("Milestone linked");
    expect(valueIn("Payment plan", "Counted from")).toHaveTextContent("25 Jan 2027");
    expect(screen.queryByText("Plan discount", { selector: "dt" })).not.toBeInTheDocument();

    expect(valueIn("Summary", "Status")).toHaveTextContent("Active");
    expect(valueIn("Summary", "Buyer")).toHaveTextContent("Asha Patel");
    expect(valueIn("Summary", "Mobile")).toHaveTextContent("98765 43210");

    const payments = scrollRegion("Payments");
    expect(within(payments).getByRole("link", { name: "Open receipt AP/2026-27/00001" })).toHaveAttribute(
      "href",
      `/sites/${SITE}/receipts/${IDS.payment}`,
    );
    const [, first, second] = within(payments).getAllByRole("row");
    expect(first).toHaveTextContent("Booking amount");
    expect(first).toHaveTextContent("Meera");
    expect(second).toHaveTextContent("Installment");
    expect(second).toHaveTextContent("Not recorded");

    const history = within(screen.getByRole("heading", { name: "Plan history" }).parentElement!).getAllByRole(
      "listitem",
    );
    expect(history[0]).toHaveTextContent("25% down, 24 monthly");
    expect(history[0]).toHaveTextContent("At booking");
    expect(within(history[1]!).getByText("Current")).toBeInTheDocument();
    expect(history[1]).toHaveTextContent("Buyer chose stage payments");
  });

  it("lists the schedule with headers, each status in words with an icon, and replaced rows behind a toggle", async () => {
    const user = userEvent.setup();
    renderBooking(() => DETAIL);

    await screen.findByRole("heading", { name: "Payment schedule" });
    const schedule = scrollRegion("Payment schedule");
    expect(
      within(schedule)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["Installment", "Due date", "Amount", "Paid", "Left", "Status"]);
    const rowsOf = () => within(schedule).getAllByRole("row").slice(1);
    const statusOf = (row: HTMLElement) => within(row).getAllByRole("cell").at(-1)!;
    expect(rowsOf().map((row) => [within(row).getByRole("rowheader").textContent, statusOf(row).textContent])).toEqual([
      ["Down payment", "Paid"],
      ["Installment 1 of 24", "Closed at plan change"],
      ["Booking", "Overdue"],
      ["Boundary wall", "Due"],
      ["Registry", "Awaiting stage"],
    ]);
    // Never color alone: every status carries its word and an icon that screen readers skip.
    for (const row of rowsOf()) expect(statusOf(row).querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(rowsOf()[1]).toHaveTextContent("Was ₹31,250");
    expect(rowsOf()[4]).toHaveTextContent("Awaiting Registry");

    const toggle = screen.getByRole("button", { name: "Show replaced rows (1)" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(screen.getByRole("button", { name: "Hide replaced rows" })).toHaveAttribute("aria-expanded", "true");
    const replaced = rowsOf().find((row) => within(row).getByRole("rowheader").textContent === "Installment 2 of 24");
    expect(replaced && statusOf(replaced)).toHaveTextContent("Replaced");
  });

  it("says No plan yet for a booking from before payment plans, refuses collection with why, and offers Set a plan (AC-10)", async () => {
    renderBooking(() => NO_PLAN);

    expect(await screen.findByText("No plan yet")).toBeInTheDocument();
    expect(valueIn("Totals", "Payable")).toHaveTextContent("₹10,00,000");
    expect(valueIn("Totals", "Paid")).toHaveTextContent("₹51,000");
    expect(valueIn("Totals", "Balance")).toHaveTextContent("₹9,49,000");
    expect(screen.queryByText("Next due", { selector: "dt" })).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "This booking has no payment plan yet. A builder admin sets one with Set a plan before collecting.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Amount/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Set a plan" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Payment schedule" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Plan history" })).not.toBeInTheDocument();
  });

  it("offers Collect payment, Change plan, and History only by permission, and Change plan only while active", async () => {
    renderBooking(() => DETAIL, { canCollect: false, canChangePlan: false, canViewHistory: false });
    expect(await screen.findByRole("heading", { name: "Booking AP-B-0007" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Collect payment" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change plan" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "History" })).not.toBeInTheDocument();
  });

  it("refuses collection on a fully paid booking and offers no plan change, but keeps History", async () => {
    const completed: BookingDetail = {
      ...DETAIL,
      booking: { ...DETAIL.booking, status: "completed" },
      totals: { payablePaise: rupees(10_00_000), paidPaise: rupees(10_00_000), balancePaise: 0n, overduePaise: 0n },
      nextDue: null,
    };
    renderBooking(() => completed);

    expect(await screen.findByText("This booking is Fully paid, so no payment can be collected.")).toBeInTheDocument();
    expect(valueIn("Totals", "Next due")).toHaveTextContent("Fully paid");
    expect(screen.queryByRole("button", { name: "Change plan" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "History" })).toHaveAttribute(
      "href",
      `/sites/${SITE}/history/booking/${IDS.booking}`,
    );
  });

  it("says it is loading, then offers a retry when the booking does not load", async () => {
    const user = userEvent.setup();
    let calls = 0;
    renderBooking(() => {
      calls += 1;
      if (calls === 1) throw new Error("offline");
      return DETAIL;
    });

    expect(screen.getByRole("status")).toHaveTextContent("Loading the booking…");
    expect(
      await screen.findByText("The booking did not load. Check your connection and try again."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Booking AP-B-0007" })).toBeInTheDocument();
  });

  // Spec 0017, AC-10: every role that sees the booking sees its KYC status, in words with an icon, never the details.
  it("shows the booking's KYC status to every viewer, and the KYC section only to those allowed", async () => {
    renderBooking(() => ({ ...DETAIL, kycStatus: "verified" }), {
      canCollect: false,
      canChangePlan: false,
      canViewHistory: false,
    });
    const status = await screen.findByText("KYC verified");
    expect(status.closest("[data-kyc-status]")?.querySelector("svg")).not.toBeNull();
    expect(screen.queryByRole("link", { name: "Go to KYC" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "KYC" })).toBeNull();
  });
});

/** Everything the KYC section offers but opening photos (builder admins open those too). */
const KYC_ACCESS: KycAccess = {
  canView: true,
  canEdit: true,
  canVerify: true,
  canViewDocuments: false,
  canEditParties: true,
  builderSettingsHref: null,
};

const NOTICE = {
  version: "1",
  builderName: "Sample Builder",
  contact: { name: "Priya Shah", mobile: "9812345678", email: "privacy@builder.example" },
};

/** A buyer with every KYC item in, consent included, not yet verified. */
const COMPLETE_BUYER: PersonKyc = {
  recordId: "01a17293-46c8-7292-99f1-495712c09901",
  version: 4,
  occupation: "Teacher",
  aadhaar: { masked: "XXXX XXXX 0124" },
  pan: { masked: "XXXXXX234F" },
  noPanForm60: false,
  address: "12 MG Road, Ahmedabad",
  documents: { aadhaar_front: null, aadhaar_back: null, pan: null, form60: null, photo: null },
  consent: {
    noticeVersion: "1",
    method: "staff_attested",
    givenAt: new Date("2027-02-09T05:00:00Z"),
    capturedBy: { id: "user-ravi", name: "Ravi" },
  },
  lastWithdrawal: null,
  verified: null,
  status: "complete",
  missing: [],
};

const VERIFIED_BUYER: PersonKyc = {
  ...COMPLETE_BUYER,
  version: 5,
  status: "verified",
  verified: { at: new Date("2027-02-10T05:00:00Z"), by: { id: "user-ravi", name: "Ravi" } },
};

/** The complete buyer with one item still to come. */
const missingOne = (item: PersonKyc["missing"][number], changes: Partial<PersonKyc> = {}): PersonKyc => ({
  ...COMPLETE_BUYER,
  status: "incomplete",
  missing: [item],
  ...changes,
});

/** A buyer whose consent was withdrawn: still on file, but incomplete and no longer verified (AC-8, AC-11). */
const WITHDRAWN_BUYER = missingOne("consent", {
  version: 6,
  consent: null,
  lastWithdrawal: { receivedOn: "2027-02-10", recordedAt: new Date("2027-02-10T05:00:00Z") },
});

/** What the fake server holds; each test's write handlers change it as the real server would commit. */
type KycServer = { buyer: PersonKyc; coApplicant: BookingKyc["coApplicant"]; partiesVersion: number };

const serverWith = (buyer: PersonKyc): KycServer => ({ buyer, coApplicant: null, partiesVersion: 0 });

/**
 * The booking screen with its KYC section, reading `server` as the real API does: the booking's KYC status is the
 * lower of the buyer's and the co applicant's, worked out on every read of `bookings.detail` and `kyc.forBooking`.
 */
function renderKyc(server: KycServer, writes: Record<string, Handler> = {}) {
  const status = () => bookingKycStatus(server.buyer.status, server.coApplicant?.kyc.status);
  const api = fakeApi({
    "bookings.detail": () => ({ ...DETAIL, kycStatus: status() }),
    "paymentPlans.forCounter": () => counterPlans(),
    "kyc.forBooking": (): BookingKyc => ({
      status: status(),
      buyer: server.buyer,
      coApplicant: server.coApplicant,
      nominees: [],
      partiesVersion: server.partiesVersion,
    }),
    "kyc.notice": () => NOTICE,
    ...writes,
  });
  renderWithApi(<BookingScreen siteId={SITE} bookingId={IDS.booking} {...EVERYTHING} kyc={KYC_ACCESS} />, api.link);
  return api;
}

/** The page header, whose KYC status reads `bookings.detail` rather than the section's own query. */
async function pageHeader() {
  const title = await screen.findByRole("heading", { level: 1, name: "Booking AP-B-0007" });
  return within(title.closest<HTMLElement>('[data-slot="page-header"]')!);
}

/** One person's card in the KYC section ("Buyer", "Co applicant"). */
async function kycCard(title: string) {
  const heading = await screen.findByRole("heading", { name: title });
  return within(heading.closest<HTMLElement>("[data-slot=card]")!);
}

async function openBuyerSheet(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Edit details of the buyer" }));
  return screen.findByRole("dialog", { name: "Buyer KYC" });
}

describe("the booking's KYC (spec 0017)", () => {
  // covers: AC-10, spec Screens (staff see Go to KYC and the KYC section)
  it("offers Go to KYC to those who see the KYC section, pointing at it", async () => {
    renderKyc(serverWith(COMPLETE_BUYER));
    const link = await screen.findByRole("link", { name: "Go to KYC" });
    expect(link).toHaveAttribute("href", "#kyc");
    expect(document.getElementById("kyc")).toBe(await screen.findByRole("region", { name: "KYC" }));
  });

  // covers: AC-10. The header reads `bookings.detail`; the section reads `kyc.forBooking`. Every write in the section
  // must refresh both, or the header keeps the status from the first load until a reload.
  describe("the header's KYC status follows each change in the section, with no reload (AC-10)", () => {
    it("reads verified once Verify KYC stamps the buyer (AC-11)", async () => {
      const user = userEvent.setup();
      const server = serverWith(COMPLETE_BUYER);
      renderKyc(server, {
        "kyc.verify": () => {
          server.buyer = VERIFIED_BUYER;
          return { outcome: "verified", kyc: server.buyer };
        },
      });
      const header = await pageHeader();
      expect(header.getByText("KYC complete")).toBeInTheDocument();

      await user.click(await screen.findByRole("button", { name: "Verify KYC" }));

      expect(await screen.findByText(/^Verified by Ravi/)).toBeInTheDocument();
      expect(await header.findByText("KYC verified")).toBeInTheDocument();
    });

    it("catches up when Verify finds someone else verified first (AC-11)", async () => {
      const user = userEvent.setup();
      const server = serverWith(COMPLETE_BUYER);
      renderKyc(server, {
        "kyc.verify": () => {
          server.buyer = { ...VERIFIED_BUYER, verified: { at: new Date(), by: { id: "user-asha", name: "Asha" } } };
          return { outcome: "stale" };
        },
      });
      const header = await pageHeader();

      await user.click(await screen.findByRole("button", { name: "Verify KYC" }));

      expect(await header.findByText("KYC verified")).toBeInTheDocument();
      expect(await screen.findByText(/^Verified by Asha/)).toBeInTheDocument();
    });

    it("reads complete once consent, the last missing item, is recorded (AC-8)", async () => {
      const user = userEvent.setup();
      const server = serverWith(missingOne("consent", { consent: null }));
      renderKyc(server, {
        "kyc.recordConsent": () => {
          server.buyer = { ...COMPLETE_BUYER, version: 5 };
          return { outcome: "consent_recorded", kyc: server.buyer };
        },
      });
      const header = await pageHeader();
      expect(header.getByText("KYC incomplete")).toBeInTheDocument();

      await user.click(await screen.findByRole("button", { name: "Record consent" }));
      const dialog = within(await screen.findByRole("dialog", { name: "Record consent" }));
      await user.click(await dialog.findByRole("checkbox", { name: "The customer has read this notice and agrees" }));
      await user.click(dialog.getByRole("button", { name: "Record consent" }));

      expect(await header.findByText("KYC complete")).toBeInTheDocument();
    });

    it("drops from verified to incomplete when a consent withdrawal is recorded (AC-8, AC-11)", async () => {
      const user = userEvent.setup();
      const server = serverWith(VERIFIED_BUYER);
      renderKyc(server, {
        "kyc.recordWithdrawal": () => {
          server.buyer = WITHDRAWN_BUYER;
          return { outcome: "withdrawal_recorded", kyc: server.buyer };
        },
      });
      const header = await pageHeader();
      expect(header.getByText("KYC verified")).toBeInTheDocument();

      await user.click(await screen.findByRole("button", { name: "Record withdrawal" }));
      const dialog = within(await screen.findByRole("dialog", { name: "Record a consent withdrawal" }));
      await user.click(dialog.getByRole("button", { name: "Record withdrawal" }));

      expect(await header.findByText("KYC incomplete")).toBeInTheDocument();
    });

    it("catches up when a withdrawal finds the consent already withdrawn by someone else (AC-8)", async () => {
      const user = userEvent.setup();
      const server = serverWith(VERIFIED_BUYER);
      renderKyc(server, {
        "kyc.recordWithdrawal": () => {
          server.buyer = WITHDRAWN_BUYER;
          return { outcome: "no_active_consent" };
        },
      });
      const header = await pageHeader();

      await user.click(await screen.findByRole("button", { name: "Record withdrawal" }));
      const dialog = within(await screen.findByRole("dialog", { name: "Record a consent withdrawal" }));
      await user.click(dialog.getByRole("button", { name: "Record withdrawal" }));

      expect(await dialog.findByRole("alert")).toHaveTextContent("There is no active consent to withdraw.");
      expect(await header.findByText("KYC incomplete")).toBeInTheDocument();
    });

    it("reads complete once the person sheet saves the missing address", async () => {
      const user = userEvent.setup();
      const server = serverWith(missingOne("address", { address: null }));
      renderKyc(server, {
        "kyc.savePerson": () => {
          server.buyer = { ...COMPLETE_BUYER, version: 5 };
          return { outcome: "saved", kyc: server.buyer };
        },
      });
      const header = await pageHeader();
      expect(header.getByText("KYC incomplete")).toBeInTheDocument();

      const sheet = within(await openBuyerSheet(user));
      await user.type(sheet.getByRole("textbox", { name: "Address" }), "12 MG Road, Ahmedabad");
      await user.click(sheet.getByRole("button", { name: "Save" }));

      expect(await header.findByText("KYC complete")).toBeInTheDocument();
    });

    it("reads complete once the missing Aadhaar front is uploaded (AC-5)", async () => {
      const user = userEvent.setup();
      const server = serverWith(missingOne("aadhaar_front"));
      vi.mocked(uploadKycDocument).mockImplementationOnce(async () => {
        server.buyer = { ...COMPLETE_BUYER, version: 5 };
        return {
          documentId: "doc-1",
          fileId: "01a17293-46c8-7292-99f1-495712c09911",
          uploadedAt: "2027-02-10T05:00:00Z",
          version: 5,
        };
      });
      renderKyc(server);
      const header = await pageHeader();
      expect(header.getByText("KYC incomplete")).toBeInTheDocument();

      const sheet = await openBuyerSheet(user);
      // The first slot's Choose file input; a PDF uploads as chosen, with no preview to confirm.
      const chooser = [...sheet.querySelectorAll<HTMLInputElement>('input[type="file"]')].find((input) =>
        input.accept.includes("application/pdf"),
      )!;
      await user.upload(chooser, new File(["%PDF-1.4"], "card.pdf", { type: "application/pdf" }));

      expect(await header.findByText("KYC complete")).toBeInTheDocument();
      expect(uploadKycDocument).toHaveBeenCalledWith(expect.objectContaining({ type: "aadhaar_front" }));
    });

    it("drops while a new co applicant's KYC is incomplete, and recovers when they are removed (AC-12)", async () => {
      const user = userEvent.setup();
      const server = serverWith(VERIFIED_BUYER);
      renderKyc(server, {
        "kyc.saveCoApplicant": () => {
          server.coApplicant = {
            id: "co-1",
            name: "Sunita Rao",
            mobile: "9123400099",
            email: null,
            address: "12 MG Road",
            relation: "spouse",
            kyc: missingOne("aadhaar", { recordId: "record-2", version: 1, aadhaar: null, consent: null }),
          };
          server.partiesVersion = 1;
          return { outcome: "saved", coApplicantId: "co-1", recordId: "record-2", partiesVersion: 1 };
        },
        "kyc.removeCoApplicant": () => {
          server.coApplicant = null;
          server.partiesVersion = 2;
          return { outcome: "removed", partiesVersion: 2 };
        },
      });
      const header = await pageHeader();
      expect(header.getByText("KYC verified")).toBeInTheDocument();

      await user.click(await screen.findByRole("button", { name: "Add co applicant" }));
      const sheet = within(await screen.findByRole("dialog", { name: "Add a co applicant" }));
      await user.type(sheet.getByRole("textbox", { name: "Name" }), "Sunita Rao");
      await user.type(sheet.getByRole("textbox", { name: "Mobile" }), "9123400099");
      await user.click(sheet.getByRole("combobox", { name: "Relation to the buyer" }));
      const options = await screen.findAllByRole("option");
      await user.click(options.find((option) => option.textContent === "Spouse")!);
      await user.type(sheet.getByRole("textbox", { name: "Address" }), "12 MG Road");
      await user.click(sheet.getByRole("button", { name: "Save" }));
      expect(await header.findByText("KYC incomplete")).toBeInTheDocument();

      const card = await kycCard("Co applicant");
      await user.click(card.getByRole("button", { name: "Remove the co applicant" }));
      const confirm = within(await screen.findByRole("dialog", { name: "Remove the co applicant?" }));
      await user.click(confirm.getByRole("button", { name: "Remove co applicant" }));
      expect(await header.findByText("KYC verified")).toBeInTheDocument();
    });
  });

  // covers: spec Screens (the counter's Add KYC now lands on the booking's KYC section). The section mounts only once
  // the booking has loaded, after the browser's and the router's own fragment scroll, so it brings itself into view.
  describe("landing on #kyc", () => {
    const scrollIntoView = vi.fn();

    beforeEach(() => {
      // jsdom does no layout, so it has no scrollIntoView.
      Object.defineProperty(Element.prototype, "scrollIntoView", { value: scrollIntoView, configurable: true });
    });

    afterEach(() => {
      scrollIntoView.mockReset();
      window.history.replaceState(null, "", window.location.pathname);
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    });

    it("scrolls the KYC section into view once the booking has loaded", async () => {
      window.history.replaceState(null, "", "#kyc");
      renderKyc(serverWith(COMPLETE_BUYER));

      const section = await screen.findByRole("region", { name: "KYC" });

      await waitFor(() => expect(scrollIntoView).toHaveBeenCalledOnce());
      expect(scrollIntoView.mock.contexts[0]).toBe(section);
    });

    it.each([
      ["no fragment", ""],
      ["another fragment", "#payments"],
    ])("leaves the scroll alone with %s in the address", async (_case, hash) => {
      if (hash) window.history.replaceState(null, "", hash);
      renderKyc(serverWith(COMPLETE_BUYER));

      await kycCard("Buyer");

      expect(scrollIntoView).not.toHaveBeenCalled();
    });

    it("does not jump back to the section when a KYC change reloads the booking", async () => {
      window.history.replaceState(null, "", "#kyc");
      const user = userEvent.setup();
      const server = serverWith(COMPLETE_BUYER);
      renderKyc(server, {
        "kyc.verify": () => {
          server.buyer = VERIFIED_BUYER;
          return { outcome: "verified", kyc: server.buyer };
        },
      });
      const header = await pageHeader();

      await user.click(await screen.findByRole("button", { name: "Verify KYC" }));
      await header.findByText("KYC verified");

      expect(scrollIntoView).toHaveBeenCalledOnce();
    });
  });
});
