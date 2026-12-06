import { verhoeffCheckDigit } from "@site-saathi/api/modules/kyc/rules";
import { toast } from "@site-saathi/ui/components/sonner";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { KycSection, type BookingKyc, type PersonKyc } from "./kyc-section";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

const RECORD = "01a17293-46c8-7292-99f1-495712c09901";
const AADHAAR = `23456789012${verhoeffCheckDigit("23456789012")}`;

/** The consent notice the sheet shows first while a person has no consent (AC-8). */
const NOTICE = {
  version: "1",
  builderName: "Sample Builder",
  contact: { name: "Priya Shah", mobile: "9812345678", email: "privacy@builder.example" },
};

const EMPTY_DOCUMENTS: PersonKyc["documents"] = {
  aadhaar_front: null,
  aadhaar_back: null,
  pan: null,
  form60: null,
  photo: null,
};

function person(overrides: Partial<PersonKyc> = {}): PersonKyc {
  return {
    recordId: RECORD,
    version: 3,
    occupation: "Teacher",
    aadhaar: { masked: "XXXX XXXX 0124" },
    pan: { masked: "XXXXXX234F" },
    noPanForm60: false,
    address: "12 MG Road, Ahmedabad",
    documents: EMPTY_DOCUMENTS,
    consent: null,
    lastWithdrawal: null,
    verified: null,
    status: "incomplete",
    missing: ["aadhaar_back", "consent"],
    ...overrides,
  };
}

function bookingKyc(buyer: PersonKyc = person()): BookingKyc {
  return { status: buyer.status, buyer, coApplicant: null, nominees: [], partiesVersion: 0 };
}

function renderSection({
  buyer = person(),
  canEdit = true,
  save,
}: { buyer?: PersonKyc; canEdit?: boolean; save?: Handler } = {}) {
  let current = bookingKyc(buyer);
  const api = fakeApi({
    "kyc.forBooking": () => current,
    "kyc.notice": () => NOTICE,
    ...(save
      ? {
          "kyc.savePerson": (input: never) => {
            const answer = save(input) as { outcome: string; kyc?: PersonKyc };
            if (answer.kyc) current = bookingKyc(answer.kyc);
            return answer;
          },
        }
      : {}),
  });
  const { queryClient } = renderWithApi(
    <KycSection siteId={IDS.site} bookingId={IDS.booking} canEdit={canEdit} />,
    api.link,
  );
  return { ...api, queryClient };
}

/** The value beside a label in the Buyer card. */
async function buyerValue(label: string) {
  const term = within(await buyerCard()).getByText(label, { selector: "dt" });
  return term.nextElementSibling?.textContent ?? "";
}

async function buyerCard() {
  const heading = await screen.findByRole("heading", { name: "Buyer" });
  return heading.closest("[data-slot=card]") as HTMLElement;
}

const editButton = () => screen.getByRole("button", { name: "Edit details of the buyer" });

describe("KycSection (spec 0017, AC-1, AC-10)", () => {
  it("shows the masked numbers, occupation, address, and the status in words with what is missing", async () => {
    renderSection();

    expect(await buyerValue("Aadhaar")).toBe("XXXX XXXX 0124");
    expect(await buyerValue("PAN")).toBe("XXXXXX234F");
    expect(await buyerValue("Occupation")).toBe("Teacher");
    expect(await buyerValue("Address")).toBe("12 MG Road, Ahmedabad");
    const card = await buyerCard();
    expect(within(card).getByText("KYC incomplete")).toBeTruthy();
    expect(within(card).getByText("Missing: Aadhaar back photo, consent")).toBeTruthy();
    expect(screen.getAllByText("KYC incomplete")).toHaveLength(2);
  });

  it("says Not added for what a buyer with no KYC yet lacks, and offers to add it", async () => {
    renderSection({
      buyer: person({
        recordId: null,
        version: null,
        occupation: null,
        aadhaar: null,
        pan: null,
        address: null,
        missing: ["address", "aadhaar", "aadhaar_front", "aadhaar_back", "pan_or_form60", "photo", "consent"],
      }),
    });

    expect(await buyerValue("Aadhaar")).toBe("Not added");
    expect(await buyerValue("PAN")).toBe("Not added");
    expect(screen.getByText(/No KYC details yet/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add KYC details of the buyer" })).toBeTruthy();
  });

  it("shows Form 60 given in place of a PAN, and a verified status", async () => {
    renderSection({ buyer: person({ pan: null, noPanForm60: true, status: "verified", missing: [] }) });

    expect(await buyerValue("PAN")).toBe("Form 60 given");
    expect(screen.getAllByText("KYC verified")).toHaveLength(2);
  });

  it("offers no edit without customer.edit_kyc", async () => {
    renderSection({ canEdit: false });
    await buyerCard();
    expect(screen.queryByRole("button", { name: /Edit details/ })).toBeNull();
  });

  it("shows a retry when the KYC cannot be loaded", async () => {
    const api = fakeApi({
      "kyc.forBooking": () => {
        throw new Error("down");
      },
    });
    renderWithApi(<KycSection siteId={IDS.site} bookingId={IDS.booking} canEdit />, api.link);
    expect(await screen.findByText("The KYC details could not be loaded.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("the person sheet (spec 0017, AC-1, AC-3, AC-4, AC-14)", () => {
  async function openSheet() {
    const user = userEvent.setup();
    await buyerCard();
    await user.click(editButton());
    const sheet = await screen.findByRole("dialog", { name: "Buyer KYC" });
    return { user, sheet };
  }

  it("never fills an input with a number: the mask shows as text and Change opens two empty inputs", async () => {
    renderSection();
    const { user, sheet } = await openSheet();

    expect(within(sheet).getAllByText("Current: XXXX XXXX 0124")).toHaveLength(1);
    expect(within(sheet).queryByLabelText(/^Aadhaar number/)).toBeNull();
    await user.click(within(sheet).getByRole("button", { name: "Change Aadhaar number" }));

    const first = within(sheet).getByRole("textbox", { name: /^Aadhaar number$/ });
    expect((first as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(first);
    expect((within(sheet).getByRole("textbox", { name: /^Aadhaar number again/ }) as HTMLInputElement).value).toBe("");
  });

  it("refuses a bad check digit or two numbers that differ before any call, then saves the one value", async () => {
    const save = vi.fn((input: { aadhaar?: string }) => ({
      outcome: "saved",
      kyc: person({ version: 4, aadhaar: { masked: `XXXX XXXX ${input.aadhaar!.slice(-4)}` } }),
    }));
    const api = renderSection({ save: save as Handler });
    const { user, sheet } = await openSheet();
    await user.click(within(sheet).getByRole("button", { name: "Change Aadhaar number" }));
    const first = within(sheet).getByRole("textbox", { name: /^Aadhaar number$/ });
    const second = within(sheet).getByRole("textbox", { name: /^Aadhaar number again/ });

    const wrongCheck = `${AADHAAR.slice(0, 11)}${(Number(AADHAAR[11]) + 1) % 10}`;
    await user.type(first, wrongCheck);
    await user.type(second, wrongCheck);
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(await within(sheet).findByText(/not a valid Aadhaar number/)).toBeTruthy();
    expect(document.activeElement).toBe(first);

    await user.clear(first);
    await user.type(first, `${AADHAAR.slice(0, 4)} ${AADHAAR.slice(4, 8)} ${AADHAAR.slice(8)}`);
    await user.clear(second);
    await user.type(second, AADHAAR.replace(/.$/, "0"));
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(await within(sheet).findByText("The two Aadhaar numbers do not match.")).toBeTruthy();
    expect(document.activeElement).toBe(second);
    expect(api.inputsOf("kyc.savePerson")).toEqual([]);

    await user.clear(second);
    await user.type(second, AADHAAR);
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("KYC details saved"));
    expect(api.inputsOf("kyc.savePerson")).toEqual([
      { siteId: IDS.site, bookingId: IDS.booking, person: "buyer", expectedVersion: 3, aadhaar: AADHAAR },
    ]);
    expect(screen.queryByRole("dialog", { name: "Buyer KYC" })).toBeNull();
  });

  it("shows a duplicate on the Aadhaar field with the other buyer's mobile ending, keeping what was typed", async () => {
    renderSection({
      save: () => ({ outcome: "duplicate_aadhaar", mobileLast4: "4321", removed: false }),
    });
    const { user, sheet } = await openSheet();
    await user.click(within(sheet).getByRole("button", { name: "Change Aadhaar number" }));
    await user.type(within(sheet).getByRole("textbox", { name: /^Aadhaar number$/ }), AADHAAR);
    await user.type(within(sheet).getByRole("textbox", { name: /^Aadhaar number again/ }), AADHAAR);
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    expect(await within(sheet).findByText("Already on another customer (mobile ending 4321).")).toBeTruthy();
    const first = within(sheet).getByRole("textbox", { name: /^Aadhaar number$/ }) as HTMLInputElement;
    expect(first.value).toBe(AADHAAR);
    expect(first.getAttribute("aria-invalid")).toBe("true");
  });

  it("keeps no typed number in the mutation cache once a save is over (spec 0018, AC-19)", async () => {
    const api = renderSection({ save: (() => ({ outcome: "saved", kyc: person({ version: 4 }) })) as Handler });
    const { user, sheet } = await openSheet();
    await user.click(within(sheet).getByRole("button", { name: "Change Aadhaar number" }));
    await user.type(within(sheet).getByRole("textbox", { name: /^Aadhaar number$/ }), AADHAAR);
    await user.type(within(sheet).getByRole("textbox", { name: /^Aadhaar number again/ }), AADHAAR);
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("KYC details saved"));
    expect(api.inputsOf("kyc.savePerson")).toHaveLength(1);
    await vi.waitFor(() => expect(api.queryClient.getMutationCache().getAll()).toEqual([]));
  });

  it("drops a refused save's typed number from the mutation cache when the sheet closes (spec 0018, AC-19)", async () => {
    const api = renderSection({
      save: () => ({ outcome: "duplicate_aadhaar", mobileLast4: "4321", removed: false }),
    });
    const { user, sheet } = await openSheet();
    await user.click(within(sheet).getByRole("button", { name: "Change Aadhaar number" }));
    await user.type(within(sheet).getByRole("textbox", { name: /^Aadhaar number$/ }), AADHAAR);
    await user.type(within(sheet).getByRole("textbox", { name: /^Aadhaar number again/ }), AADHAAR);
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(await within(sheet).findByText("Already on another customer (mobile ending 4321).")).toBeTruthy();
    expect(
      JSON.stringify(
        api.queryClient
          .getMutationCache()
          .getAll()
          .map((m) => m.state.variables),
      ),
    ).toContain(AADHAAR);

    await user.click(within(sheet).getByRole("button", { name: "Cancel" }));
    await vi.waitFor(() => expect(api.queryClient.getMutationCache().getAll()).toEqual([]));
  });

  it("says a removed customer holds the number, without a mobile", async () => {
    renderSection({ save: () => ({ outcome: "duplicate_pan", mobileLast4: "4321", removed: true }) });
    const { user, sheet } = await openSheet();
    await user.click(within(sheet).getByRole("button", { name: "Change PAN" }));
    await user.type(within(sheet).getByRole("textbox", { name: /^PAN$/ }), "pqrst6789k");
    await user.type(within(sheet).getByRole("textbox", { name: /^PAN again/ }), "PQRST6789K");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    expect(await within(sheet).findByText("Already on a removed customer.")).toBeTruthy();
    expect(within(sheet).queryByText(/4321/)).toBeNull();
  });

  it("sends Form 60 in place of the PAN, and requires a PAN when switching back", async () => {
    const save = vi.fn(() => ({ outcome: "saved", kyc: person({ version: 4, pan: null, noPanForm60: true }) }));
    const api = renderSection({ save: save as Handler });
    const { user, sheet } = await openSheet();
    await user.click(within(sheet).getByRole("radio", { name: /No PAN, Form 60 given/ }));
    expect(within(sheet).queryByRole("button", { name: "Change PAN" })).toBeNull();
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("KYC details saved"));
    expect(api.inputsOf("kyc.savePerson")).toEqual([
      { siteId: IDS.site, bookingId: IDS.booking, person: "buyer", expectedVersion: 3, pan: { form60: true } },
    ]);

    await user.click(editButton());
    const again = await screen.findByRole("dialog", { name: "Buyer KYC" });
    await user.click(within(again).getByRole("radio", { name: "PAN" }));
    await user.click(within(again).getByRole("button", { name: "Save" }));
    expect(await within(again).findByText("Enter the 10 character PAN.")).toBeTruthy();
    expect(api.inputsOf("kyc.savePerson")).toHaveLength(1);
  });

  it("sends only what changed: the address and occupation, trimmed", async () => {
    const api = renderSection({ save: () => ({ outcome: "saved", kyc: person({ version: 4 }) }) });
    const { user, sheet } = await openSheet();
    const occupation = within(sheet).getByRole("textbox", { name: "Occupation" });
    await user.clear(occupation);
    await user.type(occupation, "  Retired  ");
    const address = within(sheet).getByRole("textbox", { name: "Address" });
    await user.clear(address);
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("KYC details saved"));
    expect(api.inputsOf("kyc.savePerson")).toEqual([
      {
        siteId: IDS.site,
        bookingId: IDS.booking,
        person: "buyer",
        expectedVersion: 3,
        address: null,
        occupation: "Retired",
      },
    ]);
  });

  it("says nothing changed rather than saving an empty edit", async () => {
    const api = renderSection({ save: () => ({ outcome: "saved", kyc: person() }) });
    const { user, sheet } = await openSheet();
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(await within(sheet).findByRole("alert")).toHaveProperty(
      "textContent",
      "Nothing has changed yet. Change a field, then save.",
    );
    expect(api.inputsOf("kyc.savePerson")).toEqual([]);
  });

  it("tells a stale save to reload, writing nothing", async () => {
    const api = renderSection({ save: () => ({ outcome: "stale" }) });
    const { user, sheet } = await openSheet();
    await user.clear(within(sheet).getByRole("textbox", { name: "Occupation" }));
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    const alert = await within(sheet).findByRole("alert");
    expect(alert.textContent).toContain("Changed by someone else. Reload to see the latest.");
    await user.click(within(alert).getByRole("button", { name: "Reload" }));
    expect(screen.queryByRole("dialog", { name: "Buyer KYC" })).toBeNull();
    expect(api.inputsOf("kyc.forBooking").length).toBeGreaterThanOrEqual(2);
  });
});
