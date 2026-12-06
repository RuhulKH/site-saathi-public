import { formatDateTime } from "@site-saathi/i18n/format";
import { toast } from "@site-saathi/ui/components/sonner";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { priceVersion } from "@/test/prices";
import { fakeApi, mapRefusal, renderWithApi, type Handler } from "@/test/trpc";

import { UpcomingCard } from "./upcoming-card";

vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

/** Version 8, scheduled for 1 December at ₹1,500 per sq.ft, with a note. */
const UPCOMING = priceVersion({
  version: 8,
  note: "December hike",
  baseRatePaisePerSqft: 1_500_00n,
  effectiveFrom: new Date("2026-12-01T00:30:00Z"),
  publishedByName: "Ravi Admin",
});

function renderCard({ canEdit = true, withdraw }: { canEdit?: boolean; withdraw?: Handler } = {}) {
  const api = fakeApi(withdraw ? { "prices.withdraw": withdraw } : {});
  renderWithApi(<UpcomingCard siteId={IDS.site} upcoming={UPCOMING} canEdit={canEdit} />, api.link);
  return api;
}

async function openConfirmation(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Withdraw" }));
  return screen.findByRole("dialog", { name: "Withdraw version 8?" });
}

beforeEach(() => {
  vi.mocked(toast.success).mockClear();
});

describe("UpcomingCard (spec 0010, AC-1, AC-8)", () => {
  it("shows the version, when it takes effect, who scheduled it, its note, and its rates", () => {
    renderCard({ canEdit: false });

    expect(screen.getByText("Upcoming")).toBeInTheDocument();
    expect(screen.getByText("Version 8")).toBeInTheDocument();
    expect(
      screen.getByText(`Takes effect ${formatDateTime(UPCOMING.effectiveFrom!)} Scheduled by Ravi Admin`),
    ).toBeInTheDocument();
    expect(screen.getByText("December hike")).toBeInTheDocument();
    expect(screen.getByText("₹1,500 per sq.ft")).toBeInTheDocument();
  });

  it("gives a reader no Withdraw", () => {
    renderCard({ canEdit: false });

    expect(screen.queryByRole("button", { name: /withdraw/i })).not.toBeInTheDocument();
  });

  it("asks before withdrawing, and Keep it withdraws nothing", async () => {
    const user = userEvent.setup();
    const api = renderCard({ withdraw: () => ({ outcome: "withdrawn" }) });

    const dialog = await openConfirmation(user);
    expect(within(dialog).getByText(/It will never take effect, and prices stay as they are now/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Keep it" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(api.inputsOf("prices.withdraw")).toEqual([]);
  });

  it("withdraws the version once confirmed, closes, and says it will not take effect", async () => {
    const user = userEvent.setup();
    const api = renderCard({ withdraw: () => ({ outcome: "withdrawn" }) });

    const dialog = await openConfirmation(user);
    await user.click(within(dialog).getByRole("button", { name: "Withdraw version" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(api.inputsOf("prices.withdraw")).toEqual([{ siteId: IDS.site, priceListId: UPCOMING.id }]);
    expect(toast.success).toHaveBeenCalledWith("Version 8 withdrawn. It will not take effect.");
  });

  it("keeps the dialog open and says why when the version already took effect (not_upcoming)", async () => {
    const user = userEvent.setup();
    renderCard({ withdraw: () => ({ outcome: "not_upcoming" }) });

    const dialog = await openConfirmation(user);
    await user.click(within(dialog).getByRole("button", { name: "Withdraw version" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "It already took effect, so it can't be withdrawn.",
    );
    expect(screen.getByRole("dialog", { name: "Withdraw version 8?" })).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  // covers: spec 0012 AC-14
  it("says a Closed site's prices can no longer change", async () => {
    const user = userEvent.setup();
    renderCard({
      withdraw: () => {
        throw mapRefusal("site_closed");
      },
    });

    const dialog = await openConfirmation(user);
    await user.click(within(dialog).getByRole("button", { name: "Withdraw version" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "This site is closed, so its prices can no longer change. Reopen it from Site profile first.",
    );
  });

  it("says a failed withdraw can be tried again, and clears that once the dialog is closed", async () => {
    const user = userEvent.setup();
    renderCard({
      withdraw: () => {
        throw new Error("network down");
      },
    });

    const dialog = await openConfirmation(user);
    await user.click(within(dialog).getByRole("button", { name: "Withdraw version" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Couldn't withdraw. Try again.");

    await user.click(within(dialog).getByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const reopened = await openConfirmation(user);
    expect(within(reopened).queryByRole("alert")).not.toBeInTheDocument();
  });
});
