import { toast } from "@site-saathi/ui/components/sonner";
import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { KycSection, type BookingKyc, type PersonKyc } from "./kyc-section";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

const NOMINEE_A = "01a17293-46c8-7292-99f1-495712c09921";
const NOMINEE_B = "01a17293-46c8-7292-99f1-495712c09922";

function person(overrides: Partial<PersonKyc> = {}): PersonKyc {
  return {
    recordId: "01a17293-46c8-7292-99f1-495712c09901",
    version: 2,
    occupation: null,
    aadhaar: null,
    pan: null,
    noPanForm60: false,
    address: "12 MG Road",
    documents: { aadhaar_front: null, aadhaar_back: null, pan: null, form60: null, photo: null },
    consent: null,
    lastWithdrawal: null,
    verified: null,
    status: "incomplete",
    missing: ["aadhaar"],
    ...overrides,
  };
}

const thisYear = new Date().getUTCFullYear();

function render(
  kyc: Partial<BookingKyc> = {},
  { canEditParties = true, handlers = {} as Record<string, Handler> } = {},
) {
  const value: BookingKyc = {
    status: "incomplete",
    buyer: person(),
    coApplicant: null,
    nominees: [],
    partiesVersion: 3,
    ...kyc,
  };
  const api = fakeApi({
    "kyc.forBooking": () => value,
    "kyc.notice": () => ({ version: "1", builderName: "Sample Builder", contact: null }),
    ...handlers,
  });
  renderWithApi(
    <KycSection siteId={IDS.site} bookingId={IDS.booking} canEdit canEditParties={canEditParties} />,
    api.link,
  );
  return api;
}

async function chooseRelation(combobox: HTMLElement, name: string) {
  const user = userEvent.setup();
  await user.click(combobox);
  const options = await screen.findAllByRole("option");
  await user.click(options.find((option) => option.textContent === name)!);
}

afterEach(() => {
  vi.mocked(toast.success).mockReset();
});

describe("the co applicant (spec 0017, AC-12)", () => {
  it("offers Add co applicant, checks the details, and saves them with the parties version", async () => {
    const user = userEvent.setup();
    const api = render(
      {},
      {
        handlers: {
          "kyc.saveCoApplicant": () => ({ outcome: "saved", coApplicantId: "c1", recordId: "r1", partiesVersion: 4 }),
        },
      },
    );
    expect(await screen.findByText(/No co applicant on this booking/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add co applicant" }));
    const sheet = await screen.findByRole("dialog", { name: "Add a co applicant" });

    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(within(sheet).getByText("Enter the co applicant's name.")).toBeTruthy();
    expect(within(sheet).getByText("Choose how they are related to the buyer.")).toBeTruthy();
    expect(api.inputsOf("kyc.saveCoApplicant")).toEqual([]);

    await user.type(within(sheet).getByRole("textbox", { name: "Name" }), "Sunita Rao");
    await user.type(within(sheet).getByRole("textbox", { name: "Mobile" }), "9123400099");
    await chooseRelation(within(sheet).getByRole("combobox", { name: "Relation to the buyer" }), "Spouse");
    await user.type(within(sheet).getByRole("textbox", { name: "Address" }), "12 MG Road");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Co applicant saved"));
    expect(api.inputsOf("kyc.saveCoApplicant")).toEqual([
      {
        siteId: IDS.site,
        bookingId: IDS.booking,
        expectedPartiesVersion: 3,
        name: "Sunita Rao",
        mobile: "9123400099",
        email: null,
        address: "12 MG Road",
        relation: "spouse",
      },
    ]);
  });

  it("shows the co applicant's details beside their own KYC, and removes them behind a confirm", async () => {
    const user = userEvent.setup();
    const api = render(
      {
        coApplicant: {
          id: "c1",
          name: "Sunita Rao",
          mobile: "9123400099",
          email: null,
          address: "12 MG Road",
          relation: "spouse",
          kyc: person({ recordId: "r2", aadhaar: { masked: "XXXX XXXX 5678" } }),
        },
      },
      { handlers: { "kyc.removeCoApplicant": () => ({ outcome: "removed", partiesVersion: 4 }) } },
    );
    const heading = await screen.findByRole("heading", { name: "Co applicant" });
    const card = heading.closest("[data-slot=card]") as HTMLElement;
    expect(within(card).getByText("Sunita Rao")).toBeTruthy();
    expect(within(card).getByText("Spouse")).toBeTruthy();
    expect(within(card).getByText("XXXX XXXX 5678")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Edit contact details of the co applicant" })).toBeTruthy();

    await user.click(within(card).getByRole("button", { name: "Remove the co applicant" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove the co applicant?" });
    expect(within(dialog).getByText(/Sunita Rao leaves this booking/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Remove co applicant" }));
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Co applicant removed"));
    expect(api.inputsOf("kyc.removeCoApplicant")).toEqual([
      { siteId: IDS.site, bookingId: IDS.booking, expectedPartiesVersion: 3 },
    ]);
  });

  it("offers no co applicant or nominee changes without booking.edit_parties", async () => {
    render({}, { canEditParties: false });
    await screen.findByText(/No co applicant on this booking/);
    expect(screen.queryByRole("button", { name: "Add co applicant" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add nominees" })).toBeNull();
  });
});

describe("the nominees (spec 0017, AC-13)", () => {
  const nominees: BookingKyc["nominees"] = [
    {
      id: NOMINEE_A,
      position: 1,
      name: "Arjun Rao",
      relation: "son",
      dateOfBirth: `${thisYear - 30}-01-01`,
      sharePercent: 60,
      guardianName: null,
      mobile: null,
      address: null,
    },
    {
      id: NOMINEE_B,
      position: 2,
      name: "Meera Rao",
      relation: "daughter",
      dateOfBirth: `${thisYear - 10}-01-01`,
      sharePercent: 40,
      guardianName: "Kiran Rao",
      mobile: null,
      address: null,
    },
  ];

  it("lists each nominee's share, relation, age, and guardian", async () => {
    render({ nominees });
    const heading = await screen.findByRole("heading", { name: "Nominees" });
    const card = heading.closest("[data-slot=card]") as HTMLElement;
    expect(within(card).getByText("60% share")).toBeTruthy();
    expect(within(card).getByText("Son, age 30")).toBeTruthy();
    expect(within(card).getByText("Daughter, age 10")).toBeTruthy();
    expect(within(card).getByText("Guardian: Kiran Rao")).toBeTruthy();
  });

  it("keeps a running total, refuses to save until it is 100%, and sends the order shown", async () => {
    const user = userEvent.setup();
    const api = render(
      { nominees },
      { handlers: { "kyc.saveNominees": () => ({ outcome: "saved", nominees, partiesVersion: 4 }) } },
    );
    await user.click(await screen.findByRole("button", { name: "Edit nominees" }));
    const sheet = await screen.findByRole("dialog", { name: "Nominees" });
    expect(within(sheet).getByRole("status").textContent).toBe("Total: 100%");

    const meeraShare = within(sheet).getAllByRole("textbox", { name: "Share (%)" })[1]!;
    await user.clear(meeraShare);
    await user.type(meeraShare, "30");
    expect(within(sheet).getByRole("status").textContent).toBe("Total: 90% (must be 100%)");
    await user.click(within(sheet).getByRole("button", { name: "Save nominees" }));
    expect(api.inputsOf("kyc.saveNominees")).toEqual([]);

    await user.clear(meeraShare);
    await user.type(meeraShare, "40");
    await user.click(within(sheet).getByRole("button", { name: "Move down nominee 1" }));
    await user.click(within(sheet).getByRole("button", { name: "Save nominees" }));
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Nominees saved"));
    expect(api.inputsOf("kyc.saveNominees")).toEqual([
      {
        siteId: IDS.site,
        bookingId: IDS.booking,
        expectedPartiesVersion: 3,
        nominees: [
          expect.objectContaining({ id: NOMINEE_B, name: "Meera Rao", sharePercent: 40, guardianName: "Kiran Rao" }),
          expect.objectContaining({ id: NOMINEE_A, name: "Arjun Rao", sharePercent: 60, guardianName: null }),
        ],
      },
    ]);
  });

  it("asks for a guardian once a new nominee's date makes them under 18, and stops at 4 nominees", async () => {
    const user = userEvent.setup();
    render({ nominees });
    await user.click(await screen.findByRole("button", { name: "Edit nominees" }));
    const sheet = await screen.findByRole("dialog", { name: "Nominees" });
    await user.click(within(sheet).getByRole("button", { name: "Add a nominee" }));
    const dates = sheet.querySelectorAll<HTMLInputElement>('input[type="date"]');
    expect(within(sheet).getAllByRole("textbox", { name: /Guardian's name/ })).toHaveLength(1);
    fireEvent.change(dates[2]!, { target: { value: `${thisYear - 5}-06-01` } });
    expect(within(sheet).getAllByRole("textbox", { name: /Guardian's name/ })).toHaveLength(2);

    await user.click(within(sheet).getByRole("button", { name: "Add a nominee" }));
    expect(within(sheet).queryByRole("button", { name: "Add a nominee" })).toBeNull();
    expect(within(sheet).getByText("A booking has at most 4 nominees.")).toBeTruthy();
  });
});
