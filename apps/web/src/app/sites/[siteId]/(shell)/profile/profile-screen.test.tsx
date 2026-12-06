import { toast } from "@site-saathi/ui/components/sonner";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { FakeEventSource, fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { ProfileScreen } from "./profile-screen";

const router = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

const NO_ADDRESS = { line: null, locality: null, taluka: null, district: null, state: null, pin: null };

type Status = "draft" | "pre_launch" | "launched" | "sold_out" | "closed";

/** What `sites.profile` answers; `owners` and `admin` only for callers who hold them. */
function profile(status: Status, { missing = [] as string[], plots = { available: 0, held: 0 }, reader = false } = {}) {
  return {
    site: {
      name: "Aladdin Park",
      code: "AP",
      slug: "aladdin-park",
      status,
      statusChangedAt: new Date("2026-11-20T06:30:00.000Z"),
      address: { ...NO_ADDRESS, line: "Survey 214", district: "Ahmedabad", state: "GJ", pin: "382330" },
      location: { lat: "23.022500", lng: "72.571400" },
      totalAreaSqft: "120000.50",
      surveyNumbers: ["214/2", "215"],
    },
    // Spec 0016: the site's hold rules, as every reader of the profile gets them.
    holdRules: { holdMinutes: 120, tokenHoldMinutes: 2880, tokenPaise: 11_000_00n, brokerHoldCap: 5 },
    approvals: [
      {
        id: "0193c9a2-7e4b-7000-8000-0000000000c1",
        kind: "rera",
        label: null,
        number: "PR/GJ/AHMEDABAD/2026/1",
        issuedOn: "2026-01-10",
        expiresOn: "2026-12-31",
        expiry: { state: "expiring", expiresOn: "2026-12-31", daysLeft: 36 },
      },
    ],
    ...(reader
      ? {}
      : {
          owners: [
            {
              id: "0193c9a2-7e4b-7000-8000-0000000000d1",
              userId: "owner-1",
              name: "Imran Shaikh",
              sharePct: "100.00",
              canApproveReserved: true,
            },
          ],
          admin: {
            codeFrozen: true,
            slugFrozen: true,
            ownerCandidates: [],
            missing,
            warnings: ["no_na_order"],
            plots,
          },
        }),
    today: "2026-11-25",
  };
}

function renderProfile(handlers: Record<string, Handler>, { canMove = true } = {}) {
  const api = fakeApi(handlers);
  renderWithApi(<ProfileScreen siteId={IDS.site} canMove={canMove} />, api.link);
  return api;
}

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.mocked(toast).mockClear();
  vi.mocked(toast.success).mockClear();
  router.replace.mockClear();
  router.refresh.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the status card (spec 0012, AC-1, AC-11, AC-21)", () => {
  it("shows the path as an ordered list with each step in words, and since when", async () => {
    renderProfile({ "sites.profile": () => profile("launched", { plots: { available: 4, held: 1 } }) });

    const path = await screen.findByRole("list", { name: "Status path" });
    const steps = within(path).getAllByRole("listitem");
    expect(steps.map((step) => step.textContent)).toEqual([
      "DraftDone",
      "Pre launchDone",
      "LaunchedCurrent",
      "4Sold outNext",
      "5ClosedNext",
    ]);
    expect(steps[2]).toHaveAttribute("aria-current", "step");
    expect(screen.getByText("Launched since 20 Nov 2026")).toBeInTheDocument();
  });

  it("keeps Launch site off while a check is missing, and links to the page that fixes it", async () => {
    renderProfile({ "sites.profile": () => profile("pre_launch", { missing: ["price_list"] }) });

    const checklist = await screen.findByRole("region", { name: "Launch checklist" });
    expect(within(checklist).getAllByText("Ready")).toHaveLength(2);
    expect(within(checklist).getByText("Missing")).toBeInTheDocument();
    expect(within(checklist).getByRole("link", { name: "Prices, to fix: A price list in force" })).toHaveAttribute(
      "href",
      `/sites/${IDS.site}/prices`,
    );
    expect(within(checklist).getByText("No NA order is added.")).toBeInTheDocument();
    const launch = screen.getByRole("button", { name: "Launch site" });
    expect(launch).toBeDisabled();
    expect(launch).toHaveAccessibleDescription("Launch site needs all three. Bookings stay open either way.");
  });

  it("waits for every plot to sell before Mark sold out, which leads Undo launch", async () => {
    renderProfile({ "sites.profile": () => profile("launched", { plots: { available: 4, held: 1 } }) });

    expect(await screen.findByText("4 Available, 1 Held")).toBeInTheDocument();
    const moves = within(screen.getByRole("group", { name: "Status actions" })).getAllByRole("button");
    expect(moves.map((button) => button.textContent)).toEqual(["Mark sold out", "Undo launch"]);
    expect(moves[0]).toBeDisabled();
  });

  it("shows no moves, owners, or checks to a reader", async () => {
    renderProfile({ "sites.profile": () => profile("pre_launch", { reader: true }) }, { canMove: false });

    expect(await screen.findByRole("list", { name: "Status path" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Status actions" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Launch checklist" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Owners" })).not.toBeInTheDocument();
  });
});

describe("the moves (AC-10, AC-15)", () => {
  it("launches with the status the admin saw and the note, then says so", async () => {
    const user = userEvent.setup();
    const api = renderProfile({
      "sites.profile": () => profile("pre_launch"),
      "sites.changeStatus": () => ({ outcome: "changed", status: "launched", statusChangedAt: new Date() }),
    });

    await user.click(await screen.findByRole("button", { name: "Launch site" }));
    const dialog = await screen.findByRole("dialog", { name: "Launch Aladdin Park?" });
    await user.type(within(dialog).getByLabelText("Note"), "Opening day");
    await user.click(within(dialog).getByRole("button", { name: "Launch site" }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Aladdin Park is now Launched."));
    expect(api.inputsOf("sites.changeStatus")).toEqual([
      { siteId: IDS.site, move: "launch", expectedStatus: "pre_launch", note: "Opening day" },
    ]);
  });

  it("asks a reason for Undo launch before sending anything", async () => {
    const user = userEvent.setup();
    const api = renderProfile({
      "sites.profile": () => profile("launched", { plots: { available: 2, held: 0 } }),
      "sites.changeStatus": () => ({ outcome: "changed", status: "pre_launch", statusChangedAt: new Date() }),
    });

    await user.click(await screen.findByRole("button", { name: "Undo launch" }));
    const dialog = await screen.findByRole("dialog", { name: "Undo the launch of Aladdin Park?" });
    await user.type(within(dialog).getByLabelText(/Reason/), "ok");
    await user.click(within(dialog).getByRole("button", { name: "Undo launch" }));
    expect(within(dialog).getByText("Write a reason of at least 3 characters.")).toBeInTheDocument();
    expect(api.inputsOf("sites.changeStatus")).toEqual([]);

    await user.type(within(dialog).getByLabelText(/Reason/), " now, map fix");
    await user.click(within(dialog).getByRole("button", { name: "Undo launch" }));
    await waitFor(() =>
      expect(api.inputsOf("sites.changeStatus")).toEqual([
        { siteId: IDS.site, move: "undo_launch", expectedStatus: "launched", note: "ok now, map fix" },
      ]),
    );
  });

  it("closes and says so when another admin moved the site first", async () => {
    const user = userEvent.setup();
    renderProfile({
      "sites.profile": () => profile("pre_launch"),
      "sites.changeStatus": () => ({ outcome: "status_changed", status: "launched" }),
    });

    await user.click(await screen.findByRole("button", { name: "Launch site" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Launch site" }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        "Another admin moved Aladdin Park to Launched a moment ago. The card now shows where it stands.",
      ),
    );
  });

  it("keeps the dialog open with what is missing when the server finds the launch not ready", async () => {
    const user = userEvent.setup();
    renderProfile({
      "sites.profile": () => profile("pre_launch"),
      "sites.changeStatus": () => ({ outcome: "not_ready", missing: ["default_plan"] }),
    });

    await user.click(await screen.findByRole("button", { name: "Launch site" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Launch site" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Aladdin Park can't launch yet. Still missing:A default payment plan",
    );
  });
});

describe("Delete site (AC-16)", () => {
  it("confirms by the site's name and code, deletes it, and lands on the site picker", async () => {
    const user = userEvent.setup();
    const api = renderProfile({
      "sites.profile": () => profile("draft"),
      "sites.delete": () => ({ outcome: "deleted" }),
    });

    await user.click(await screen.findByRole("button", { name: "Delete site" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete Aladdin Park?" });
    expect(dialog).toHaveTextContent("Its code AP stays used, so no new site of this builder can take it.");
    await user.click(within(dialog).getByRole("button", { name: "Delete site" }));

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/sites"));
    expect(api.inputsOf("sites.delete")).toEqual([{ siteId: IDS.site }]);
    expect(toast.success).toHaveBeenCalledWith("Aladdin Park was deleted.");
  });

  it("closes and says so when the site left Draft meanwhile, staying on the profile", async () => {
    const user = userEvent.setup();
    renderProfile({
      "sites.profile": () => profile("draft"),
      "sites.delete": () => ({ outcome: "not_draft", status: "pre_launch" }),
    });

    await user.click(await screen.findByRole("button", { name: "Delete site" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete site" }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        "Aladdin Park is no longer a Draft, so it can't be deleted. The card now shows where it stands.",
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("is offered only on a Draft site, and only to a builder admin", async () => {
    renderProfile({ "sites.profile": () => profile("pre_launch") });
    expect(await screen.findByRole("button", { name: "Launch site" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete site" })).not.toBeInTheDocument();
  });

  it("is not offered to a reader of a Draft site", async () => {
    renderProfile({ "sites.profile": () => profile("draft", { reader: true }) }, { canMove: false });
    expect(await screen.findByRole("list", { name: "Status path" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete site" })).not.toBeInTheDocument();
  });
});

describe("the record and live refresh (AC-1, AC-8, AC-17)", () => {
  it("shows the record, the expiry in words, and the owners", async () => {
    renderProfile({ "sites.profile": () => profile("pre_launch") });

    expect(await screen.findByText("Gujarat")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open in maps/ })).toHaveAttribute(
      "href",
      "https://www.google.com/maps/search/?api=1&query=23.022500,72.571400",
    );
    expect(screen.getByText("1,20,000.5 sq ft")).toBeInTheDocument();
    expect(screen.getByText("Expires in 36 days")).toBeInTheDocument();
    // Locality and taluka, then the NA order and layout approval slots.
    expect(screen.getAllByText("Not added")).toHaveLength(4);
    expect(screen.getByText("Imran Shaikh")).toBeInTheDocument();
    expect(screen.getAllByText("100.00%")).toHaveLength(2);
  });

  it("reads the profile and the server rendered switcher again when the site's status moves", async () => {
    const api = renderProfile({ "sites.profile": () => profile("pre_launch") });
    await screen.findByRole("list", { name: "Status path" });
    const before = api.inputsOf("sites.profile").length;

    expect(router.refresh).not.toHaveBeenCalled();

    FakeEventSource.instances.at(-1)!.statusChanged(IDS.site, "launched");
    await waitFor(() => expect(api.inputsOf("sites.profile").length).toBeGreaterThan(before));
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });
});
