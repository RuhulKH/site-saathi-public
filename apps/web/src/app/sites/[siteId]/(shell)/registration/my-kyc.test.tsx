import { verhoeffCheckDigit } from "@site-saathi/api/modules/kyc/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { toast } from "@site-saathi/ui/components/sonner";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { inferRouterOutputs } from "@trpc/server";
import { describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { MyKyc } from "./my-kyc";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

// Spec 0018, AC-9 and AC-19: a customer's own KYC basics on My registration, through spec 0017's `kyc.saveMine` and
// `kyc.consentMine`.

type Mine = inferRouterOutputs<AppRouter>["kyc"]["mine"];
type PersonKyc = NonNullable<Mine["kyc"]>;

const AADHAAR = `23456789012${verhoeffCheckDigit("23456789012")}`;
const CONTACT = { name: "Priya Shah", mobile: "9812345678", email: "privacy@builder.example" };

function person(overrides: Partial<PersonKyc> = {}): PersonKyc {
  return {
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
    missing: ["address", "aadhaar", "consent"],
    ...overrides,
  };
}

function renderMyKyc({
  kyc = person(),
  contact = CONTACT,
  save,
  consent,
}: {
  kyc?: PersonKyc;
  contact?: Mine["notice"]["contact"];
  save?: Handler;
  consent?: Handler;
} = {}) {
  const handlers: Record<string, Handler> = {};
  if (save) handlers["kyc.saveMine"] = save;
  if (consent) handlers["kyc.consentMine"] = consent;
  const api = fakeApi(handlers);
  const onChanged = vi.fn();
  const rendered = renderWithApi(
    <MyKyc
      siteId={IDS.site}
      kyc={kyc}
      notice={{ version: "1", builderName: "Sample Builder", contact }}
      onChanged={onChanged}
    />,
    api.link,
  );
  return { ...api, queryClient: rendered.queryClient, onChanged, user: userEvent.setup() };
}

const aadhaarBoxes = () => ({
  first: screen.getByRole("textbox", { name: /^Aadhaar number$/ }),
  second: screen.getByRole("textbox", { name: /^Aadhaar number again$/ }),
});

describe("MyKyc (spec 0018, AC-9)", () => {
  it("saves the address and the Aadhaar typed twice, then drops the typed number (AC-19)", async () => {
    const { user, inputsOf, onChanged, queryClient } = renderMyKyc({
      save: () => ({ outcome: "saved", kyc: person({ version: 1, aadhaar: { masked: "XXXX XXXX 0124" } }) }),
    });
    await user.type(screen.getByRole("textbox", { name: /^Address$/ }), "  7 Lake View, Ahmedabad ");
    const { first, second } = aadhaarBoxes();
    await user.type(first, `${AADHAAR.slice(0, 4)} ${AADHAAR.slice(4, 8)} ${AADHAAR.slice(8)}`);
    await user.type(second, AADHAAR);
    await user.click(screen.getByRole("button", { name: "Save KYC" }));

    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("KYC saved"));
    expect(inputsOf("kyc.saveMine")).toEqual([
      { siteId: IDS.site, expectedVersion: null, address: "7 Lake View, Ahmedabad", aadhaar: AADHAAR },
    ]);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("textbox", { name: /^Aadhaar number$/ })).toBeNull();
    await vi.waitFor(() => expect(queryClient.getMutationCache().getAll()).toEqual([]));
  });

  it("checks the two Aadhaar entries match before any call", async () => {
    const { user, inputsOf } = renderMyKyc({ save: () => ({ outcome: "saved", kyc: person() }) });
    const { first, second } = aadhaarBoxes();
    await user.type(first, AADHAAR);
    await user.type(second, AADHAAR.replace(/.$/, "0"));
    await user.click(screen.getByRole("button", { name: "Save KYC" }));

    expect(await screen.findByText("The two Aadhaar numbers do not match.")).toBeTruthy();
    expect(second.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(second);
    expect(inputsOf("kyc.saveMine")).toEqual([]);
  });

  it("says nothing changed, without a call, when the form is left as it was", async () => {
    const { user, inputsOf } = renderMyKyc({
      kyc: person({ address: "7 Lake View", aadhaar: { masked: "XXXX XXXX 0124" }, version: 2 }),
      save: () => ({ outcome: "saved", kyc: person() }),
    });
    await user.click(screen.getByRole("button", { name: "Save KYC" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Nothing has changed yet. Change a field, then save.",
    );
    expect(inputsOf("kyc.saveMine")).toEqual([]);
  });

  it("words a number on another customer, or on their own co applicant, without naming anyone (AC-19)", async () => {
    const answers = [{ outcome: "duplicate_aadhaar" }, { outcome: "same_as_buyer", field: "aadhaar" }];
    const { user } = renderMyKyc({ save: () => answers.shift() });
    const { first, second } = aadhaarBoxes();
    await user.type(first, AADHAAR);
    await user.type(second, AADHAAR);
    await user.click(screen.getByRole("button", { name: "Save KYC" }));
    expect(
      await screen.findByText(
        "This number is already on another customer of this builder. Please visit the site office.",
      ),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Save KYC" }));
    expect(await screen.findByText("This is the number of the co applicant on your booking.")).toBeTruthy();
    expect(screen.queryByText(/another customer/)).toBeNull();
  });

  it("offers a reload when the KYC changed in another window", async () => {
    const { user, onChanged } = renderMyKyc({ save: () => ({ outcome: "stale" }) });
    await user.type(screen.getByRole("textbox", { name: /^Address$/ }), "7 Lake View");
    const { first, second } = aadhaarBoxes();
    await user.type(first, AADHAAR);
    await user.type(second, AADHAAR);
    await user.click(screen.getByRole("button", { name: "Save KYC" }));

    expect(await screen.findByText("Your KYC changed in another window. Reload to see the latest.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Reload" }));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("records consent with the notice version shown, only once the box is ticked", async () => {
    const { user, inputsOf, onChanged } = renderMyKyc({
      consent: () => ({ outcome: "consent_recorded", kyc: person() }),
    });
    expect(screen.getByText("Consent notice, version 1")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Give consent" }));
    expect(await screen.findByText("Tick this to agree before you continue.")).toBeTruthy();
    expect(inputsOf("kyc.consentMine")).toEqual([]);

    await user.click(screen.getByRole("checkbox", { name: "I have read this notice and agree" }));
    await user.click(screen.getByRole("button", { name: "Give consent" }));
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Consent recorded"));
    expect(inputsOf("kyc.consentMine")).toEqual([{ siteId: IDS.site, noticeVersion: "1", agreed: true }]);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("sends the customer to the site office for consent while the builder has no privacy contact", () => {
    renderMyKyc({ contact: null });
    expect(screen.getByText("Consent cannot be given online yet. Please give it at the site office.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Give consent" })).toBeNull();
  });

  it("shows the date consent was given in place of the notice", () => {
    renderMyKyc({
      kyc: person({
        consent: {
          noticeVersion: "1",
          method: "self",
          givenAt: new Date("2026-12-02T06:30:00.000Z"),
          capturedBy: { id: "user-1", name: null },
        },
      }),
    });
    expect(screen.getByText("You gave consent on 2 Dec 2026.")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("shows a verified KYC as locked, with nothing to change", () => {
    renderMyKyc({ kyc: person({ verified: { at: new Date(), by: { id: "user-2", name: "Staff" } } }) });
    expect(
      screen.getByText(
        "The site office has verified your KYC, so it can no longer be changed here. Visit the office for any change.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save KYC" })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
