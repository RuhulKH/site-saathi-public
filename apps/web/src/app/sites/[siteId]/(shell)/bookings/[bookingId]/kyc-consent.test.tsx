import { indiaDateKey } from "@site-saathi/i18n/format";
import { toast } from "@site-saathi/ui/components/sonner";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { KycSection, type BookingKyc, type PersonKyc } from "./kyc-section";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const TENANT = "01a17293-46c8-7292-99f1-495712c09001";

vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

const CONTACT = { name: "Priya Shah", mobile: "9812345678", email: "privacy@builder.example" };
const GIVEN_AT = new Date("2026-11-30T06:30:00Z");

function person(overrides: Partial<PersonKyc> = {}): PersonKyc {
  return {
    recordId: "01a17293-46c8-7292-99f1-495712c09901",
    version: 6,
    occupation: "Teacher",
    aadhaar: { masked: "XXXX XXXX 0124" },
    pan: { masked: "XXXXXX234F" },
    noPanForm60: false,
    address: "12 MG Road",
    documents: { aadhaar_front: null, aadhaar_back: null, pan: null, form60: null, photo: null },
    consent: null,
    lastWithdrawal: null,
    verified: null,
    status: "incomplete",
    missing: ["consent"],
    ...overrides,
  };
}

function render(
  buyer: PersonKyc,
  {
    contact = CONTACT as typeof CONTACT | null,
    handlers = {} as Record<string, Handler>,
    canVerify = true,
    builderSettingsHref = null as string | null,
  } = {},
) {
  const kyc: BookingKyc = { status: buyer.status, buyer, coApplicant: null, nominees: [], partiesVersion: 0 };
  const api = fakeApi({
    "kyc.forBooking": () => kyc,
    "kyc.notice": () => ({ version: "1", builderName: "Sample Builder", contact }),
    ...handlers,
  });
  renderWithApi(
    <KycSection
      siteId={IDS.site}
      bookingId={IDS.booking}
      canEdit
      canVerify={canVerify}
      builderSettingsHref={builderSettingsHref}
    />,
    api.link,
  );
  return api;
}

afterEach(() => {
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
});

describe("recording consent (spec 0017, AC-8)", () => {
  it("shows notice version 1 filled with the builder and privacy contact, and needs the tick", async () => {
    const user = userEvent.setup();
    const api = render(person(), {
      handlers: { "kyc.recordConsent": () => ({ outcome: "consent_recorded", kyc: person() }) },
    });
    expect(await screen.findByText("No consent yet")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Record consent" }));
    const dialog = await screen.findByRole("dialog", { name: "Record consent" });

    expect(within(dialog).getByRole("heading", { name: "Consent notice, version 1" })).toBeTruthy();
    const notice = within(dialog).getByText(/collects your Aadhaar number/);
    expect(notice.textContent).toContain("Sample Builder collects your Aadhaar number");
    expect(notice.textContent).toContain("contact Priya Shah at 98123 45678 or privacy@builder.example");
    expect(notice.textContent).toContain("Data Protection Board of India");

    await user.click(within(dialog).getByRole("button", { name: "Record consent" }));
    expect(await within(dialog).findByText("Tick this once the customer agrees.")).toBeTruthy();
    expect(api.inputsOf("kyc.recordConsent")).toEqual([]);

    await user.click(within(dialog).getByRole("checkbox", { name: "The customer has read this notice and agrees" }));
    await user.click(within(dialog).getByRole("button", { name: "Record consent" }));
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Consent recorded"));
    expect(api.inputsOf("kyc.recordConsent")).toEqual([
      { siteId: IDS.site, bookingId: IDS.booking, person: "buyer", noticeVersion: "1", agreed: true },
    ]);
  });

  it("says consent waits for a privacy contact, linking builder admins to Builder settings", async () => {
    const user = userEvent.setup();
    render(person(), { contact: null, builderSettingsHref: `/builders/${TENANT}/settings` });
    await user.click(await screen.findByRole("button", { name: "Record consent" }));
    const dialog = await screen.findByRole("dialog", { name: "Record consent" });
    expect(await within(dialog).findByText(/no privacy contact/)).toBeTruthy();
    expect(
      within(dialog).getByRole("link", { name: "Set the privacy contact in Builder settings" }).getAttribute("href"),
    ).toBe(`/builders/${TENANT}/settings`);
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
  });

  it("tells staff to ask a builder admin when they cannot set the contact", async () => {
    const user = userEvent.setup();
    render(person(), { contact: null });
    await user.click(await screen.findByRole("button", { name: "Record consent" }));
    const dialog = await screen.findByRole("dialog", { name: "Record consent" });
    expect(await within(dialog).findByText("Ask a builder admin to set it in Builder settings.")).toBeTruthy();
  });

  it("explains an already recorded consent", async () => {
    const user = userEvent.setup();
    render(person(), { handlers: { "kyc.recordConsent": () => ({ outcome: "already_consented" }) } });
    await user.click(await screen.findByRole("button", { name: "Record consent" }));
    const dialog = await screen.findByRole("dialog", { name: "Record consent" });
    await user.click(await within(dialog).findByRole("checkbox"));
    await user.click(within(dialog).getByRole("button", { name: "Record consent" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("already recorded");
  });
});

describe("the consent line and withdrawal (spec 0017, AC-8, AC-11)", () => {
  const consented = person({
    consent: {
      noticeVersion: "1",
      method: "staff_attested",
      givenAt: GIVEN_AT,
      capturedBy: { id: "u1", name: "Ravi Staff" },
    },
    missing: [],
    status: "complete",
  });

  it("names who captured the consent and when", async () => {
    render(consented);
    expect(await screen.findByText("Consent given 30 Nov 2026 by Ravi Staff, notice version 1")).toBeTruthy();
  });

  it("records a withdrawal received today, and words a refusal", async () => {
    const user = userEvent.setup();
    const api = render(consented, {
      handlers: { "kyc.recordWithdrawal": () => ({ outcome: "no_active_consent" }) },
    });
    await user.click(await screen.findByRole("button", { name: "Record withdrawal" }));
    const dialog = await screen.findByRole("dialog", { name: "Record a consent withdrawal" });
    expect(within(dialog).getByText(/loses its verified stamp/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Record withdrawal" }));

    expect((await within(dialog).findByRole("alert")).textContent).toBe("There is no active consent to withdraw.");
    expect(api.inputsOf("kyc.recordWithdrawal")).toEqual([
      { siteId: IDS.site, bookingId: IDS.booking, person: "buyer", receivedOn: indiaDateKey(new Date()) },
    ]);
  });

  it("shows a withdrawn consent with the date it was received", async () => {
    render(person({ lastWithdrawal: { receivedOn: "2026-11-28", recordedAt: GIVEN_AT } }));
    expect(await screen.findByText("Consent withdrawn, received 28 Nov 2026")).toBeTruthy();
  });
});

describe("verifying (spec 0017, AC-11)", () => {
  const complete = person({
    consent: {
      noticeVersion: "1",
      method: "staff_attested",
      givenAt: GIVEN_AT,
      capturedBy: { id: "u1", name: "Ravi" },
    },
    status: "complete",
    missing: [],
  });

  it("offers Verify only on a complete person, sending the version it shows", async () => {
    const user = userEvent.setup();
    const api = render(complete, {
      handlers: {
        "kyc.verify": () => ({
          outcome: "verified",
          kyc: { ...complete, verified: { at: GIVEN_AT, by: { id: "u2", name: "Admin" } } },
        }),
      },
    });
    await user.click(await screen.findByRole("button", { name: "Verify KYC" }));
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("KYC verified"));
    expect(api.inputsOf("kyc.verify")).toEqual([
      { siteId: IDS.site, bookingId: IDS.booking, person: "buyer", expectedVersion: 6 },
    ]);
  });

  it("does not offer Verify on an incomplete person, or without customer.verify_kyc", async () => {
    render(person());
    expect(await screen.findByText("Not verified yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Verify KYC" })).toBeNull();
  });

  it("says what is missing when the server finds the person incomplete", async () => {
    const user = userEvent.setup();
    render(complete, {
      handlers: { "kyc.verify": () => ({ outcome: "not_complete", missing: ["photo", "consent"] }) },
    });
    await user.click(await screen.findByRole("button", { name: "Verify KYC" }));
    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("KYC is not complete yet. Missing: photo of the person, consent"),
    );
  });

  it("shows who verified and when", async () => {
    render({ ...complete, status: "verified", verified: { at: GIVEN_AT, by: { id: "u2", name: "Asha Admin" } } });
    expect(await screen.findByText("Verified by Asha Admin on 30 Nov 2026")).toBeTruthy();
  });
});
