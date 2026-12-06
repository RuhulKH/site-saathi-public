import { toast } from "@site-saathi/ui/components/sonner";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { fakeApi, mapRefusal, renderWithApi, type Handler } from "@/test/trpc";

import { PlansScreen } from "./plans-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

const TODAY = "2027-01-23";
const WALL = {
  id: "0193c9a2-7e4b-7000-8000-0000000000a1",
  name: "Boundary wall",
  sortOrder: 1,
  reachedOn: null,
  inUse: true,
};
const REGISTRY = {
  id: "0193c9a2-7e4b-7000-8000-0000000000a2",
  name: "Registry",
  sortOrder: 2,
  reachedOn: "2027-01-10",
  inUse: false,
};
const EMI = {
  id: "0193c9a2-7e4b-7000-8000-0000000000b1",
  name: "25% down, 24 monthly",
  type: "down_payment_emi" as const,
  rules: { downPaymentBp: 2500, downPaymentDueDays: 7, count: 24, dayOfMonth: 5, startGapMonths: 1 },
  version: 3,
  isDefault: true,
  archived: false,
};
const FULL = {
  id: "0193c9a2-7e4b-7000-8000-0000000000b2",
  name: "Full payment",
  type: "full_payment" as const,
  rules: { discountBp: 500, dueDays: 15 },
  version: 1,
  isDefault: false,
  archived: false,
};
const LINKED = {
  id: "0193c9a2-7e4b-7000-8000-0000000000b3",
  name: "Development linked",
  type: "milestone" as const,
  rules: {
    rows: [
      { label: "On booking", shareBp: 1000, due: { kind: "after_start" as const, days: 7 } },
      { label: "Wall", shareBp: 9000, due: { kind: "stage" as const, milestoneId: WALL.id, daysToPay: 15 } },
    ],
  },
  version: 1,
  isDefault: false,
  archived: false,
};

type Plan = typeof EMI | typeof FULL | typeof LINKED;

function overview(plans: readonly Plan[] = [EMI, FULL, LINKED], stages = [WALL, REGISTRY]) {
  return () => ({ plans, stages, today: TODAY });
}

function renderPlans(handlers: Record<string, Handler>, { canEdit = true } = {}) {
  const api = fakeApi({ "paymentPlans.overview": overview(), ...handlers });
  renderWithApi(<PlansScreen siteId={IDS.site} canEdit={canEdit} />, api.link);
  return api;
}

describe("PlansScreen for a reader (spec 0011, AC-1, AC-2)", () => {
  it("lists each plan with its type and one line summary, the default marked, and the stages by status", async () => {
    renderPlans({}, { canEdit: false });

    expect(await screen.findByRole("heading", { name: "25% down, 24 monthly" })).toBeInTheDocument();
    expect(
      screen.getByText("Down payment plus monthly · 25% in 7 days, then 24 monthly on the 5th"),
    ).toBeInTheDocument();
    expect(screen.getByText("Full payment · 5% off, pay in full within 15 days")).toBeInTheDocument();
    expect(screen.getByText("Milestone linked · 2 payments, 1 tied to a stage")).toBeInTheDocument();
    expect(screen.getByText("Default")).toBeInTheDocument();

    expect(screen.getByText("Boundary wall")).toBeInTheDocument();
    expect(screen.getByText("Pending")).toBeInTheDocument();
    expect(screen.getByText("Reached 10 Jan 2027")).toBeInTheDocument();

    // Read only: no editing anywhere.
    expect(screen.queryByRole("button", { name: "New plan" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Edit/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark reached" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("New stage")).not.toBeInTheDocument();
  });

  it("says when no plan is the default, and when there are no plans or stages yet", async () => {
    const { unmount } = renderWithApi(
      <PlansScreen siteId={IDS.site} canEdit={false} />,
      fakeApi({ "paymentPlans.overview": overview([FULL]) }).link,
    );
    expect(
      await screen.findByText("No plan is the default, so staff pick a plan for every booking."),
    ).toBeInTheDocument();
    unmount();

    renderPlans({ "paymentPlans.overview": overview([], []) }, { canEdit: false });
    expect(await screen.findByText("No payment plans yet")).toBeInTheDocument();
    expect(screen.getByText("No stages yet")).toBeInTheDocument();
  });
});

describe("PlansScreen for a builder admin (spec 0011, AC-1, AC-19)", () => {
  it("creates a full payment plan, showing its sample schedule, and returns focus to New plan", async () => {
    const user = userEvent.setup();
    const api = renderPlans({
      "paymentPlans.create": () => ({ outcome: "created", plan: { ...FULL, id: "new-plan", name: "Pay now" } }),
    });

    await user.click(await screen.findByRole("button", { name: "New plan" }));
    expect(screen.getByRole("heading", { name: "New payment plan" })).toHaveFocus();
    await user.type(screen.getByLabelText(/^Plan name/), "Pay now");
    await user.click(screen.getByRole("radio", { name: "Full payment" }));
    const discount = screen.getByLabelText(/^Discount for paying in full/);
    await user.clear(discount);
    await user.type(discount, "5");

    // The sample: ₹9,00,000 plot price and ₹1,00,000 charges, 5% off the plot price only.
    const sample = screen.getByRole("region", { name: "Sample schedule" });
    expect(within(sample).getByText("₹10,00,000")).toBeInTheDocument();
    expect(within(sample).getByText("-₹45,000")).toBeInTheDocument();
    expect(within(sample).getAllByText("₹9,55,000").length).toBeGreaterThan(0);

    await user.click(screen.getByRole("button", { name: "Create plan" }));
    expect(api.inputsOf("paymentPlans.create")).toEqual([
      {
        siteId: IDS.site,
        name: "Pay now",
        isDefault: false,
        type: "full_payment",
        rules: { discountBp: 500, dueDays: 15 },
      },
    ]);
    await waitFor(() => expect(screen.queryByRole("heading", { name: "New payment plan" })).not.toBeInTheDocument());
    expect(toast.success).toHaveBeenCalledWith("Pay now is added.");
    expect(screen.getByRole("button", { name: "New plan" })).toHaveFocus();
  });

  it("marks each mistake on save, moves focus to the first, and sends nothing", async () => {
    const user = userEvent.setup();
    const api = renderPlans({});

    await user.click(await screen.findByRole("button", { name: "New plan" }));
    const count = screen.getByLabelText(/^Monthly installments/);
    await user.clear(count);
    await user.type(count, "300");
    await user.click(screen.getByRole("button", { name: "Create plan" }));

    expect(screen.getByLabelText(/^Plan name/)).toHaveFocus();
    expect(screen.getByLabelText(/^Plan name/)).toHaveAccessibleDescription(/Fill this in\./);
    expect(count).toHaveAccessibleDescription(/Enter 1 to 240\./);
    expect(api.inputsOf("paymentPlans.create")).toEqual([]);
  });

  it("adds and removes payments by keyboard, keeping focus on a sensible field", async () => {
    const user = userEvent.setup();
    renderPlans({});

    await user.click(await screen.findByRole("button", { name: "New plan" }));
    await user.click(screen.getByRole("radio", { name: "Custom" }));
    expect(screen.getByRole("group", { name: "Payment 1" })).toBeInTheDocument();

    screen.getByRole("button", { name: "Add a payment" }).focus();
    await user.keyboard("{Enter}");
    const second = screen.getByRole("group", { name: "Payment 2" });
    expect(within(second).getByLabelText(/^Label/)).toHaveFocus();

    within(second).getByRole("button", { name: "Remove payment 2" }).focus();
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("group", { name: "Payment 2" })).not.toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Payment 1" })).getByLabelText(/^Label/)).toHaveFocus();
  });

  it("offers the latest version when someone else saved the plan first", async () => {
    const user = userEvent.setup();
    const api = renderPlans({ "paymentPlans.update": () => ({ outcome: "stale", version: 4 }) });

    await user.click(await screen.findByRole("button", { name: "Edit 25% down, 24 monthly" }));
    expect(
      screen.getByText("Version 3. Saving makes a new version for later bookings; buyers already booked keep theirs."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(api.inputsOf("paymentPlans.update")).toMatchObject([{ planId: EMI.id, expectedVersion: 3 }]);
    expect(await screen.findByRole("alert")).toHaveTextContent("Someone else changed this plan since you opened it.");
    expect(screen.getByRole("button", { name: "Load their version" })).toBeInTheDocument();
  });

  it("marks a stage reached today and says how many payments got a due date", async () => {
    const user = userEvent.setup();
    const api = renderPlans({ "milestones.markReached": () => ({ outcome: "reached", rowsDated: 2 }) });

    await user.click(await screen.findByRole("button", { name: "Mark reached" }));
    const dialog = await screen.findByRole("dialog", { name: "Mark Boundary wall reached" });
    await user.click(within(dialog).getByRole("button", { name: "Mark reached" }));

    expect(api.inputsOf("milestones.markReached")).toEqual([
      { siteId: IDS.site, milestoneId: WALL.id, reachedOn: TODAY },
    ]);
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Boundary wall is reached. 2 payments got their due dates."),
    );
  });

  // covers: spec 0012 AC-14
  it("says a Closed site refuses a new stage, with no Retry", async () => {
    const user = userEvent.setup();
    renderPlans({
      "milestones.create": () => {
        throw mapRefusal("site_closed");
      },
    });

    await user.type(await screen.findByLabelText("New stage"), "Roads");
    await user.click(screen.getByRole("button", { name: "Add stage" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "This site is closed, so its stages can no longer be added, renamed, moved, or archived. Reopen it from Site profile first.",
      ),
    );
    expect(vi.mocked(toast.error).mock.calls.at(-1)).toHaveLength(1);
  });

  it("asks for a reason before undoing a reached stage", async () => {
    const user = userEvent.setup();
    const api = renderPlans({ "milestones.undo": () => ({ outcome: "undone", rowsCleared: 0 }) });

    await user.click(await screen.findByRole("button", { name: "Undo" }));
    const dialog = await screen.findByRole("dialog", { name: "Undo Registry" });
    await user.click(within(dialog).getByRole("button", { name: "Set back to pending" }));
    expect(within(dialog).getByLabelText(/^Reason/)).toHaveAccessibleDescription(/Say why it is undone\./);
    expect(api.inputsOf("milestones.undo")).toEqual([]);

    await user.type(within(dialog).getByLabelText(/^Reason/), "Typed on the wrong stage");
    await user.click(within(dialog).getByRole("button", { name: "Set back to pending" }));
    expect(api.inputsOf("milestones.undo")).toEqual([
      { siteId: IDS.site, milestoneId: REGISTRY.id, reason: "Typed on the wrong stage" },
    ]);
  });
});
