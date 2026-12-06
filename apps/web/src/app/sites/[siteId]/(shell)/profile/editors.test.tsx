import { toast } from "@site-saathi/ui/components/sonner";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { FakeEventSource, fakeApi, mapRefusal, renderWithApi, type Handler } from "@/test/trpc";

import { ProfileScreen } from "./profile-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

const RERA_ID = "0193c9a2-7e4b-7000-8000-0000000000c1";
const FIRE_ID = "0193c9a2-7e4b-7000-8000-0000000000c2";

const SITE = {
  name: "Aladdin Park",
  code: "AP",
  slug: "aladdin-park",
  status: "pre_launch",
  statusChangedAt: new Date("2026-11-20T06:30:00.000Z"),
  address: { line: "Survey 214", locality: null, taluka: null, district: "Ahmedabad", state: "GJ", pin: "382330" },
  location: { lat: "23.022500", lng: "72.571400" },
  totalAreaSqft: "120000.50",
  surveyNumbers: ["214/2", "215"],
};

const APPROVALS = [
  {
    id: RERA_ID,
    kind: "rera",
    label: null,
    number: "PR/GJ/1",
    issuedOn: "2026-01-10",
    expiresOn: "2026-12-31",
    expiry: { state: "expiring", expiresOn: "2026-12-31", daysLeft: 36 },
  },
  { id: FIRE_ID, kind: "other", label: "Fire NOC", number: "F-1", issuedOn: null, expiresOn: null, expiry: null },
];

const ASHA_ROW_ID = "0193c9a2-7e4b-7000-8000-0000000000d1";

const CANDIDATES = [
  { userId: "user-asha", name: "Asha Patel" },
  { userId: "user-meera", name: "Meera Joshi" },
  { userId: "user-ravi", name: "Ravi Shah" },
];

const ASHA = {
  id: ASHA_ROW_ID,
  userId: "user-asha",
  name: "Asha Patel",
  sharePct: "100.00",
  canApproveReserved: true,
};

/** What `sites.profile` answers a builder admin, or a reader with no `admin`. */
function profile({
  status = "pre_launch",
  reader = false,
  codeFrozen = false,
  slugFrozen = true,
  owners = [] as (typeof ASHA)[],
  ownerCandidates = [] as typeof CANDIDATES,
} = {}) {
  return {
    site: { ...SITE, status },
    // Spec 0016: the site's hold rules, as every reader of the profile gets them.
    holdRules: { holdMinutes: 120, tokenHoldMinutes: 2880, tokenPaise: 11_000_00n, brokerHoldCap: 5 },
    approvals: APPROVALS,
    ...(reader
      ? {}
      : {
          owners,
          admin: {
            codeFrozen,
            slugFrozen,
            ownerCandidates,
            missing: [],
            warnings: [],
            plots: { available: 2, held: 0 },
          },
        }),
    today: "2026-11-25",
  };
}

function renderProfile(handlers: Record<string, Handler>) {
  const api = fakeApi(handlers);
  renderWithApi(<ProfileScreen siteId={IDS.site} canMove />, api.link);
  return api;
}

async function openEditor(user: ReturnType<typeof userEvent.setup>, card: string, title: string) {
  await user.click(await screen.findByRole("button", { name: `Edit ${card}` }));
  return screen.findByRole("dialog", { name: title });
}

/**
 * Runs `act` with animation frames held back. In a browser the dialog takes focus back on the frame after the
 * focused button disappears (Base UI's `restoreFocus`), so focus after a removal must be in place before any frame.
 */
async function withoutFrames(act: () => Promise<void>) {
  const frames = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 0);
  try {
    await act();
  } finally {
    frames.mockRestore();
  }
}

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.mocked(toast.success).mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("who edits the record (spec 0012, AC-2, AC-14)", () => {
  it("gives a builder admin an Edit button on each record card", async () => {
    renderProfile({ "sites.profile": () => profile() });
    for (const card of ["Details", "Address and location", "Land", "Approvals", "Owners"]) {
      expect(await screen.findByRole("button", { name: `Edit ${card}` })).toBeInTheDocument();
    }
  });

  it("gives a reader no Edit buttons, and an admin none on a Closed site", async () => {
    renderProfile({ "sites.profile": () => profile({ reader: true }) });
    expect(await screen.findByRole("heading", { name: "Details" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Edit/ })).not.toBeInTheDocument();
  });

  it("hides Edit on a Closed site", async () => {
    renderProfile({ "sites.profile": () => profile({ status: "closed" }) });
    expect(await screen.findByRole("heading", { name: "Details" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Edit/ })).not.toBeInTheDocument();
  });

  it("opens a bottom sheet on a phone and a dialog from the md breakpoint", async () => {
    const user = userEvent.setup();
    renderProfile({ "sites.profile": () => profile() });
    const sheet = await openEditor(user, "Land", "Edit land");
    expect(sheet).toHaveAttribute("data-slot", "sheet-content");
    await user.click(within(sheet).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(min-width: 768px)",
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    await user.click(screen.getByRole("button", { name: "Edit Land" }));
    expect(await screen.findByRole("dialog", { name: "Edit land" })).toHaveAttribute("data-slot", "dialog-content");
  });
});

describe("the Details sheet (AC-3)", () => {
  it("saves only this card, with what it was read at, then says so and closes", async () => {
    const user = userEvent.setup();
    const api = renderProfile({
      "sites.profile": () => profile(),
      "sites.updateProfile": () => ({ outcome: "saved", site: { ...SITE, name: "Aladdin Park Phase 1" } }),
    });
    const sheet = await openEditor(user, "Details", "Edit details");
    expect(within(sheet).getByLabelText(/Launch page address/)).toBeDisabled();
    expect(within(sheet).getByLabelText(/Launch page address/)).toHaveAccessibleDescription(
      "Fixed once the site left Draft, so shared links keep working.",
    );
    const name = within(sheet).getByLabelText(/^Name/);
    await user.clear(name);
    await user.type(name, "Aladdin Park Phase 1");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Details saved."));
    expect(api.inputsOf("sites.updateProfile")).toEqual([
      {
        siteId: IDS.site,
        card: "details",
        expected: { name: "Aladdin Park", code: "AP", slug: "aladdin-park" },
        values: { name: "Aladdin Park Phase 1", code: "AP", slug: "aladdin-park" },
      },
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("puts a taken code on its field and keeps what was typed", async () => {
    const user = userEvent.setup();
    renderProfile({
      "sites.profile": () => profile(),
      "sites.updateProfile": () => ({ outcome: "code_taken" }),
    });
    const sheet = await openEditor(user, "Details", "Edit details");
    const code = within(sheet).getByLabelText(/^Code/);
    await user.clear(code);
    await user.type(code, "sgn1");
    expect(code).toHaveValue("SGN1");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    expect(await within(sheet).findByText("You used this code on another site. Pick a new one.")).toBeInTheDocument();
    expect(code).toHaveValue("SGN1");
    expect(code).toHaveAttribute("aria-invalid", "true");
    expect(code).toHaveFocus();
  });

  it("refuses a code that is not 2 to 6 capitals or digits without calling the server", async () => {
    const user = userEvent.setup();
    const api = renderProfile({ "sites.profile": () => profile() });
    const sheet = await openEditor(user, "Details", "Edit details");
    const code = within(sheet).getByLabelText(/^Code/);
    await user.clear(code);
    await user.type(code, "A");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(
      await within(sheet).findByText("Use 2 to 6 capital letters or digits, like AP or SGN1."),
    ).toBeInTheDocument();
    expect(api.inputsOf("sites.updateProfile")).toEqual([]);
  });
});

describe("the Address and location sheet (AC-4, AC-5, AC-19)", () => {
  it("reads a pasted Google Maps link, and saves the parts with the state's code", async () => {
    const user = userEvent.setup();
    const api = renderProfile({
      "sites.profile": () => profile(),
      "sites.updateProfile": () => ({ outcome: "saved", site: SITE }),
    });
    const sheet = await openEditor(user, "Address and location", "Edit address and location");
    const location = within(sheet).getByLabelText("Location");
    expect(location).toHaveValue("23.022500, 72.571400");
    await user.clear(location);
    await user.click(location);
    await user.paste("https://www.google.com/maps/place/X/@23.1,72.6,17z/data=!3m1!4b1!8m2!3d23.0301!4d72.5802");
    expect(await within(sheet).findByText("Reads as 23.030100, 72.580200.")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(api.inputsOf("sites.updateProfile")).toHaveLength(1));
    expect(api.inputsOf("sites.updateProfile")[0]).toMatchObject({
      card: "address",
      values: {
        line: "Survey 214",
        locality: null,
        district: "Ahmedabad",
        state: "GJ",
        pin: "382330",
        lat: "23.030100",
        lng: "72.580200",
      },
    });
  });

  it("asks for the full link when a short one is pasted, and does not save", async () => {
    const user = userEvent.setup();
    const api = renderProfile({ "sites.profile": () => profile() });
    const sheet = await openEditor(user, "Address and location", "Edit address and location");
    const location = within(sheet).getByLabelText("Location");
    await user.clear(location);
    await user.type(location, "https://maps.app.goo.gl/AbC123");
    await user.tab();
    const message =
      "A short link hides the location. Open it, then paste the full link from the address bar, or the coordinates.";
    expect(await within(sheet).findByText(message)).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(location).toHaveAttribute("aria-invalid", "true");
    expect(api.inputsOf("sites.updateProfile")).toEqual([]);
  });

  it("shows the stored values to start again from when another save came first", async () => {
    const user = userEvent.setup();
    renderProfile({
      "sites.profile": () => profile(),
      "sites.updateProfile": () => ({
        outcome: "stale",
        current: {
          card: "address",
          values: { ...SITE.address, district: "Gandhinagar", lat: null, lng: null },
        },
      }),
    });
    const sheet = await openEditor(user, "Address and location", "Edit address and location");
    await user.type(within(sheet).getByLabelText("Taluka"), "Dehgam");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    expect(await within(sheet).findByRole("alert")).toHaveTextContent(
      "Someone changed this card a moment ago. The form now shows their values. Make your change again, then save.",
    );
    expect(within(sheet).getByLabelText("District")).toHaveValue("Gandhinagar");
    expect(within(sheet).getByLabelText("Taluka")).toHaveValue("");
    expect(within(sheet).getByLabelText("Location")).toHaveValue("");
  });

  it("says so when the site was closed meanwhile", async () => {
    const user = userEvent.setup();
    renderProfile({
      "sites.profile": () => profile(),
      "sites.updateProfile": () => {
        throw mapRefusal("site_closed");
      },
    });
    const sheet = await openEditor(user, "Address and location", "Edit address and location");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(await within(sheet).findByRole("alert")).toHaveTextContent(
      "This site is closed, so its record can't change.",
    );
  });
});

describe("the Land sheet (AC-6)", () => {
  it("adds survey numbers on Enter, refuses a repeat, removes one, and saves them in order", async () => {
    const user = userEvent.setup();
    const api = renderProfile({
      "sites.profile": () => profile(),
      "sites.updateProfile": () => ({ outcome: "saved", site: SITE }),
    });
    const sheet = await openEditor(user, "Land", "Edit land");
    const entry = within(sheet).getByLabelText("Survey or khasra number");
    await user.type(entry, "216{Enter}");
    expect(within(sheet).getByRole("status")).toHaveTextContent("216 added. 3 numbers in the list.");
    await user.type(entry, "215{Enter}");
    expect(within(sheet).getByText("215 is already in the list.")).toBeInTheDocument();
    await user.clear(entry);
    await withoutFrames(() => user.click(within(sheet).getByRole("button", { name: "Remove 214/2" })));
    expect(within(sheet).getByRole("button", { name: "Remove 215" })).toHaveFocus();

    const area = within(sheet).getByLabelText("Total area (sq ft)");
    await user.clear(area);
    await user.type(area, "1,20,000.5");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.inputsOf("sites.updateProfile")).toHaveLength(1));
    expect(api.inputsOf("sites.updateProfile")[0]).toMatchObject({
      card: "land",
      expected: { totalAreaSqft: "120000.50", surveyNumbers: ["214/2", "215"] },
      values: { totalAreaSqft: "120000.5", surveyNumbers: ["215", "216"] },
    });
  });

  it("refuses an area of 0 on its field", async () => {
    const user = userEvent.setup();
    const api = renderProfile({ "sites.profile": () => profile() });
    const sheet = await openEditor(user, "Land", "Edit land");
    const area = within(sheet).getByLabelText("Total area (sq ft)");
    await user.clear(area);
    await user.type(area, "0");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(await within(sheet).findByText("Write an area above 0, with up to 2 decimal places.")).toBeInTheDocument();
    expect(area).toHaveFocus();
    expect(api.inputsOf("sites.updateProfile")).toEqual([]);
  });
});

describe("the Approvals sheet (AC-7)", () => {
  it("sends the whole list, empty fixed slots left out, and existing rows with their ids", async () => {
    const user = userEvent.setup();
    const api = renderProfile({
      "sites.profile": () => profile(),
      "sites.setApprovals": () => ({ outcome: "saved", approvals: APPROVALS }),
    });
    const sheet = await openEditor(user, "Approvals", "Edit approvals");
    const na = within(sheet).getByRole("group", { name: "NA order" });
    await user.type(within(na).getByLabelText("Number"), "NA/2026/7");
    await withoutFrames(() => user.click(within(sheet).getByRole("button", { name: "Remove Fire NOC" })));
    // The only own approval is gone, so focus goes to Add an approval.
    expect(within(sheet).getByRole("button", { name: "Add an approval" })).toHaveFocus();
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Approvals saved."));
    expect(api.inputsOf("sites.setApprovals")).toEqual([
      {
        siteId: IDS.site,
        expected: APPROVALS.map(({ expiry: _expiry, ...row }) => row),
        approvals: [
          {
            id: RERA_ID,
            kind: "rera",
            label: null,
            number: "PR/GJ/1",
            issuedOn: "2026-01-10",
            expiresOn: "2026-12-31",
          },
          { kind: "na_order", label: null, number: "NA/2026/7", issuedOn: null, expiresOn: null },
        ],
      },
    ]);
  });

  it("marks the row the server refused by its place in the list, keeping every typed value", async () => {
    const user = userEvent.setup();
    renderProfile({
      "sites.profile": () => profile(),
      "sites.setApprovals": () => ({ outcome: "duplicate_label", rowIndex: 2 }),
    });
    const sheet = await openEditor(user, "Approvals", "Edit approvals");
    await user.click(within(sheet).getByRole("button", { name: "Add an approval" }));
    const added = within(sheet).getByRole("group", { name: "Other approval 2" });
    const label = within(added).getByLabelText(/Approval name/);
    await waitFor(() => expect(label).toHaveFocus());
    await user.type(label, "Water");
    await user.type(within(added).getByLabelText(/^Number/), "W-1");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    // RERA is row 0, Fire NOC row 1, the new one row 2.
    expect(await within(added).findByText("Another approval has this name.")).toBeInTheDocument();
    expect(label).toHaveValue("Water");
    expect(label).toHaveFocus();
  });

  it("asks for a name and a number on an own approval before sending", async () => {
    const user = userEvent.setup();
    const api = renderProfile({ "sites.profile": () => profile() });
    const sheet = await openEditor(user, "Approvals", "Edit approvals");
    await user.click(within(sheet).getByRole("button", { name: "Add an approval" }));
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    const added = within(sheet).getByRole("group", { name: "Other approval 2" });
    expect(await within(added).findByText("Name this approval.")).toBeInTheDocument();
    expect(within(added).getByText("Write the approval number.")).toBeInTheDocument();
    expect(api.inputsOf("sites.setApprovals")).toEqual([]);
  });

  it("refuses an expiry before the issue date on its field", async () => {
    const user = userEvent.setup();
    const api = renderProfile({ "sites.profile": () => profile() });
    const sheet = await openEditor(user, "Approvals", "Edit approvals");
    const rera = within(sheet).getByRole("group", { name: "RERA" });
    fireEvent.change(rera.querySelector(`input[type="date"][id$="expiresOn"]`)!, { target: { value: "2026-01-09" } });
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(await within(rera).findByText("The expiry date can't be before the issue date.")).toBeInTheDocument();
    expect(api.inputsOf("sites.setApprovals")).toEqual([]);
  });
});

describe("the Owners sheet (AC-9)", () => {
  const withOwners = (owners = [ASHA]) => profile({ owners, ownerCandidates: CANDIDATES });
  const shareIn = (group: HTMLElement) => within(group).getByLabelText(/Share \(%\)/);

  it("adds a land owner not yet listed, starting at what is left to reach 100, and sends the whole list", async () => {
    const user = userEvent.setup();
    const api = renderProfile({
      "sites.profile": () => withOwners(),
      "sites.setOwners": () => ({ outcome: "saved", owners: [ASHA] }),
    });
    const sheet = await openEditor(user, "Owners", "Edit owners");
    const share = shareIn(within(sheet).getByRole("group", { name: "Owner 1" }));
    await user.clear(share);
    await user.type(share, "60");
    expect(within(sheet).getByText("40.00% left to reach 100.00%.")).toBeInTheDocument();

    await user.click(within(sheet).getByRole("button", { name: "Add an owner" }));
    const added = within(sheet).getByRole("group", { name: "Owner 2" });
    const person = within(added).getByRole("combobox", { name: /Land owner/ });
    await waitFor(() => expect(person).toHaveFocus());
    expect(shareIn(added)).toHaveValue("40.00");
    await user.click(person);
    // Asha is already listed, so only the other two are offered.
    expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
      "Meera Joshi",
      "Ravi Shah",
    ]);
    await user.click(screen.getByRole("option", { name: "Ravi Shah" }));
    await user.click(within(added).getByRole("switch", { name: "Can approve reserved plot requests" }));
    expect(within(sheet).getByText("Adds up to exactly 100.00%.")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Owners saved."));
    expect(api.inputsOf("sites.setOwners")).toEqual([
      {
        siteId: IDS.site,
        expected: [{ id: ASHA_ROW_ID, userId: "user-asha", sharePct: "100.00", canApproveReserved: true }],
        owners: [
          { userId: "user-asha", sharePct: "60", canApproveReserved: true },
          { userId: "user-ravi", sharePct: "40.00", canApproveReserved: true },
        ],
      },
    ]);
  });

  it("refuses shares that do not add up to exactly 100.00 without calling the server", async () => {
    const user = userEvent.setup();
    const api = renderProfile({ "sites.profile": () => withOwners() });
    const sheet = await openEditor(user, "Owners", "Edit owners");
    const share = shareIn(within(sheet).getByRole("group", { name: "Owner 1" }));
    await user.clear(share);
    await user.type(share, "105");
    expect(within(sheet).getByText("5.00% over 100.00%.")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(
      await within(sheet).findByText("Write a share above 0 and up to 100, with up to 2 decimal places."),
    ).toBeInTheDocument();
    expect(share).toHaveFocus();

    await user.clear(share);
    await user.type(share, "99.99");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(await within(sheet).findByRole("alert")).toHaveTextContent(
      "The shares add up to 99.99%. They must add up to exactly 100.00%.",
    );
    expect(api.inputsOf("sites.setOwners")).toEqual([]);
  });

  it("asks for a person on a new row before sending", async () => {
    const user = userEvent.setup();
    const api = renderProfile({ "sites.profile": () => withOwners([]) });
    const sheet = await openEditor(user, "Owners", "Edit owners");
    expect(within(sheet).getByText("No owners listed")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Add an owner" }));
    // Nothing is listed yet, so the new owner starts at the whole 100.00.
    const added = within(sheet).getByRole("group", { name: "Owner 1" });
    expect(shareIn(added)).toHaveValue("100.00");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(await within(added).findByText("Pick a land owner.")).toBeInTheDocument();
    expect(within(added).getByRole("combobox", { name: /Land owner/ })).toHaveFocus();
    expect(api.inputsOf("sites.setOwners")).toEqual([]);
  });

  it("names a person the server says is no longer a land owner, on their row", async () => {
    const user = userEvent.setup();
    renderProfile({
      "sites.profile": () => withOwners(),
      "sites.setOwners": () => ({ outcome: "not_land_owner", userIds: ["user-asha"] }),
    });
    const sheet = await openEditor(user, "Owners", "Edit owners");
    const first = within(sheet).getByRole("group", { name: "Owner 1" });
    const toggle = within(first).getByRole("switch", { name: "Can approve reserved plot requests" });
    await user.click(toggle);
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(
      await within(first).findByText(
        "Asha Patel no longer has the land owner role on this site. Remove this row or pick someone else.",
      ),
    ).toBeInTheDocument();
    expect(toggle).not.toBeChecked();
  });

  it("removes an owner and saves an empty list", async () => {
    const user = userEvent.setup();
    const api = renderProfile({
      "sites.profile": () => withOwners(),
      "sites.setOwners": () => ({ outcome: "saved", owners: [] }),
    });
    const sheet = await openEditor(user, "Owners", "Edit owners");
    await withoutFrames(() => user.click(within(sheet).getByRole("button", { name: "Remove Asha Patel" })));
    expect(within(sheet).getByRole("status")).toHaveTextContent("Asha Patel removed from the list.");
    expect(within(sheet).getByRole("button", { name: "Add an owner" })).toHaveFocus();
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.inputsOf("sites.setOwners")).toHaveLength(1));
    expect(api.inputsOf("sites.setOwners")[0]).toMatchObject({ owners: [] });
  });

  // Spec 0014, AC-18: an owner with Owner share plots stays until those plots are dealt with.
  it("names the owner and the Owner share plots that keep them from being removed", async () => {
    const user = userEvent.setup();
    renderProfile({
      "sites.profile": () => withOwners(),
      "sites.setOwners": () => ({ outcome: "owner_has_plots", userId: "user-asha", plotNumbers: ["12", "15"] }),
    });
    const sheet = await openEditor(user, "Owners", "Edit owners");
    await withoutFrames(() => user.click(within(sheet).getByRole("button", { name: "Remove Asha Patel" })));
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    expect(
      await within(sheet).findByText(
        "Asha Patel still has Owner share plots: 12, 15. Make those plots available, or tag them to another owner, before removing Asha Patel.",
      ),
    ).toBeInTheDocument();
  });

  it("says owners come once people have the land owner role, when the site has none", async () => {
    const user = userEvent.setup();
    renderProfile({ "sites.profile": () => profile() });
    const sheet = await openEditor(user, "Owners", "Edit owners");
    expect(within(sheet).getByRole("button", { name: "Add an owner" })).toBeDisabled();
    expect(
      within(sheet).getByText("Owners can be added once people have the land owner role on this site."),
    ).toBeInTheDocument();
  });

  it("shows the stored owners to start again from when another save came first", async () => {
    const user = userEvent.setup();
    renderProfile({
      "sites.profile": () => withOwners(),
      "sites.setOwners": () => ({
        outcome: "stale",
        current: [
          { ...ASHA, sharePct: "70.00" },
          {
            id: "0193c9a2-7e4b-7000-8000-0000000000d2",
            userId: "user-ravi",
            name: "Ravi Shah",
            sharePct: "30.00",
            canApproveReserved: false,
          },
        ],
      }),
    });
    const sheet = await openEditor(user, "Owners", "Edit owners");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(await within(sheet).findByRole("alert")).toHaveTextContent("Someone changed this card a moment ago.");
    expect(within(sheet).getByRole("group", { name: "Owner 2" })).toBeInTheDocument();
    expect(shareIn(within(sheet).getByRole("group", { name: "Owner 1" }))).toHaveValue("70.00");
  });
});

// Spec 0016, AC-11: the Holds and tokens card, read by everyone, edited by a builder admin.
describe("the Holds and tokens card (spec 0016, AC-11)", () => {
  it("shows the lengths, the token, and the broker cap to a reader, with no Edit", async () => {
    renderProfile({ "sites.profile": () => profile({ reader: true }) });

    const card = (await screen.findByRole("heading", { name: "Holds and tokens" })).closest<HTMLElement>(
      "[data-slot=card]",
    )!;
    expect(within(card).getByText("2 h")).toBeInTheDocument();
    expect(within(card).getByText("48 h")).toBeInTheDocument();
    expect(within(card).getByText("₹11,000")).toBeInTheDocument();
    expect(within(card).getByText("5 active holds per broker")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit Holds and tokens" })).not.toBeInTheDocument();
  });

  it("saves the rules an admin types, with No tokens for an empty token", async () => {
    const user = userEvent.setup();
    const api = renderProfile({
      "sites.profile": () => profile(),
      "sites.setHoldRules": () => ({ outcome: "saved" }),
    });
    const sheet = await openEditor(user, "Holds and tokens", "Edit holds and tokens");
    const [holdHours, tokenHours] = within(sheet).getAllByLabelText("Hours");
    const [holdMinutes] = within(sheet).getAllByLabelText("Minutes");
    await user.clear(holdHours!);
    await user.type(holdHours!, "0");
    await user.clear(holdMinutes!);
    await user.type(holdMinutes!, "30");
    await user.clear(tokenHours!);
    await user.type(tokenHours!, "24");
    await user.clear(within(sheet).getByLabelText("Token amount (₹)"));
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(api.inputsOf("sites.setHoldRules")).toHaveLength(1));
    expect(api.inputsOf("sites.setHoldRules")[0]).toEqual({
      siteId: IDS.site,
      holdMinutes: 30,
      tokenHoldMinutes: 24 * 60,
      tokenPaise: null,
      brokerHoldCap: 5,
    });
  });

  it("refuses a token length shorter than the hold length without calling the server", async () => {
    const user = userEvent.setup();
    const api = renderProfile({ "sites.profile": () => profile() });
    const sheet = await openEditor(user, "Holds and tokens", "Edit holds and tokens");
    const [, tokenHours] = within(sheet).getAllByLabelText("Hours");
    await user.clear(tokenHours!);
    await user.type(tokenHours!, "1");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    expect(
      await within(sheet).findByText("The hold length with token cannot be shorter than the hold length."),
    ).toBeInTheDocument();
    expect(api.inputsOf("sites.setHoldRules")).toEqual([]);
  });
});
