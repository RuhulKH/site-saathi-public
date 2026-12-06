import type { AppRouter } from "@site-saathi/api/routers/index";
import { toast } from "@site-saathi/ui/components/sonner";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { inferRouterOutputs } from "@trpc/server";
import { describe, expect, it, vi } from "vitest";

import { counterPlan, counterPlans, IDS } from "@/test/bookings";
import { fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { ChangePlanSheet } from "./change-plan-sheet";

vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

type BookingDetail = inferRouterOutputs<AppRouter>["bookings"]["detail"];

const rupees = (value: number) => BigInt(value) * 100n;
const TODAY = "2027-01-25";

/** "25% down, 2 monthly" on ₹10,00,000 (₹9,00,000 of plot price): the down payment paid, ₹10,000 of installment 1. */
const DETAIL: BookingDetail = {
  booking: {
    id: IDS.booking,
    number: "AP-B-0007",
    status: "active",
    bookedAt: new Date("2027-01-23T05:00:00Z"),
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
  plotPricePaise: rupees(9_00_000),
  plan: {
    seq: 1,
    source: "site_plan",
    name: "25% down, 2 monthly",
    type: "down_payment_emi",
    discountPaise: 0n,
    payablePaise: rupees(10_00_000),
    startsOn: "2027-01-23",
  },
  rows: [
    {
      id: "01a17293-46c8-7292-99f1-495712c09811",
      seq: 1,
      kind: "down_payment",
      dueDate: "2027-01-30",
      stageName: null,
      amountPaise: rupees(2_50_000),
      paidPaise: rupees(2_50_000),
      leftPaise: 0n,
      status: "paid",
      overdue: false,
      originalAmountPaise: null,
    },
    {
      id: "01a17293-46c8-7292-99f1-495712c09812",
      seq: 2,
      kind: "monthly",
      number: 1,
      count: 2,
      dueDate: "2027-02-05",
      stageName: null,
      amountPaise: rupees(3_75_000),
      paidPaise: rupees(10_000),
      leftPaise: rupees(3_65_000),
      status: "partially_paid",
      overdue: false,
      originalAmountPaise: null,
    },
    {
      id: "01a17293-46c8-7292-99f1-495712c09813",
      seq: 3,
      kind: "monthly",
      number: 2,
      count: 2,
      dueDate: "2027-03-05",
      stageName: null,
      amountPaise: rupees(3_75_000),
      paidPaise: 0n,
      leftPaise: rupees(3_75_000),
      status: "due",
      overdue: false,
      originalAmountPaise: null,
    },
  ],
  totals: {
    payablePaise: rupees(10_00_000),
    paidPaise: rupees(2_60_000),
    balancePaise: rupees(7_40_000),
    overduePaise: 0n,
  },
  nextDue: null,
  payments: [],
  planHistory: [],
  today: TODAY,
  kycStatus: "incomplete",
};

const PLANS = counterPlans(
  [
    counterPlan({
      name: "25% down, 2 monthly",
      type: "down_payment_emi",
      rules: { downPaymentBp: 2500, downPaymentDueDays: 7, count: 2, dayOfMonth: 5, startGapMonths: 1 },
    }),
    counterPlan({ id: IDS.otherPlan, name: "Full payment", isDefault: false, rules: { discountBp: 500, dueDays: 15 } }),
  ],
  TODAY,
);

function renderSheet(handlers: Record<string, Handler> = {}, detail = DETAIL) {
  const onOpenChange = vi.fn();
  const api = fakeApi({ "paymentPlans.forCounter": () => PLANS, ...handlers });
  renderWithApi(<ChangePlanSheet siteId={IDS.site} detail={detail} open onOpenChange={onOpenChange} />, api.link);
  return { api, onOpenChange };
}

const confirm = () => screen.getByRole("button", { name: "Change plan" });

describe("ChangePlanSheet (spec 0011, AC-8)", () => {
  it("previews a move to another plan and sends it on the plan number and version shown", async () => {
    const user = userEvent.setup();
    const { api, onOpenChange } = renderSheet({
      "bookings.changePlan": () => ({ outcome: "changed", planSeq: 2, completed: false }),
    });

    await user.click(await screen.findByRole("radio", { name: "Full payment" }));
    expect(screen.getByText("5% off, pay in full within 15 days")).toBeInTheDocument();
    expect(screen.getByText("1 paid row stays as it is.")).toBeInTheDocument();
    expect(
      screen.getByText("Installment 1 of 2 closes at ₹10,000, the part already paid of ₹3,75,000."),
    ).toBeInTheDocument();
    expect(screen.getByText("1 unpaid row is replaced.")).toBeInTheDocument();
    expect(screen.getByText("New payable").nextElementSibling).toHaveTextContent("₹9,55,000");
    expect(screen.getByText("Left to schedule").nextElementSibling).toHaveTextContent("₹6,95,000");

    await user.type(screen.getByLabelText(/^Reason/), "Buyer paying in full");
    await user.click(confirm());

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(api.inputsOf("bookings.changePlan")).toEqual([
      {
        siteId: IDS.site,
        bookingId: IDS.booking,
        expectedPlanSeq: 1,
        target: { kind: "site_plan", planId: IDS.otherPlan, expectedVersion: 1 },
        reason: "Buyer paying in full",
      },
    ]);
    expect(toast.success).toHaveBeenCalledWith("The plan is changed.");
  });

  it("asks for a plan and a reason before sending, moving focus to each", async () => {
    const user = userEvent.setup();
    const { api } = renderSheet();

    await screen.findByRole("radio", { name: "Full payment" });
    await user.click(confirm());
    expect(screen.getByText("Choose a plan, or Custom for this booking.")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "25% down, 2 monthly" })).toHaveFocus();

    await user.click(screen.getByRole("radio", { name: "Full payment" }));
    await user.click(confirm());
    expect(screen.getByText("Give a reason.")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Reason/)).toHaveFocus();
    expect(api.inputsOf("bookings.changePlan")).toEqual([]);
  });

  it("shows a refusal inline and keeps what was typed", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderSheet({
      "bookings.changePlan": () => ({ outcome: "schedule_changed", planSeq: 2 }),
    });

    await user.click(await screen.findByRole("radio", { name: "Full payment" }));
    await user.type(screen.getByLabelText(/^Reason/), "Buyer paying in full");
    await user.click(confirm());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Someone changed this booking's plan since you opened this.",
    );
    expect(screen.getByLabelText(/^Reason/)).toHaveValue("Buyer paying in full");
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("shows why a plan would leave the buyer overpaid, and does not send it", async () => {
    const user = userEvent.setup();
    const [down, one, two] = DETAIL.rows;
    // ₹9,60,000 paid: more than full payment's ₹9,55,000 payable.
    const nearlyPaid: BookingDetail = {
      ...DETAIL,
      rows: [
        down!,
        { ...one!, paidPaise: one!.amountPaise, leftPaise: 0n, status: "paid" },
        { ...two!, paidPaise: rupees(3_35_000), leftPaise: rupees(40_000), status: "partially_paid" },
      ],
      totals: { ...DETAIL.totals, paidPaise: rupees(9_60_000), balancePaise: rupees(40_000) },
    };
    const { api } = renderSheet({}, nearlyPaid);

    await user.click(await screen.findByRole("radio", { name: "Full payment" }));
    expect(
      screen.getByText("₹9,60,000 is already paid, more than this plan's payable of ₹9,55,000. Choose another plan."),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^Reason/), "Try it");
    await user.click(confirm());
    expect(screen.getByRole("heading", { name: "What changes" }).closest("section")).toHaveFocus();
    expect(api.inputsOf("bookings.changePlan")).toEqual([]);
  });
});

describe("ChangePlanSheet, Custom for this booking (spec 0011, AC-9, AC-19)", () => {
  it("starts from the unpaid rows, adds and removes rows by keyboard, and sends rows that add up", async () => {
    const user = userEvent.setup();
    const { api } = renderSheet({
      "bookings.changePlan": () => ({ outcome: "changed", planSeq: 2, completed: false }),
    });

    await user.click(await screen.findByRole("radio", { name: "Custom for this booking" }));
    const labels = () => screen.getAllByRole("textbox", { name: /^Label/ });
    expect(labels().map((input) => (input as HTMLInputElement).value)).toEqual([
      "Installment 1 of 2",
      "Installment 2 of 2",
    ]);
    expect(screen.getByText("The rows add up to ₹7,40,000 of ₹7,40,000 left.")).toBeInTheDocument();

    // Removing the last row puts focus on the row before it.
    screen.getByRole("button", { name: "Remove row 2" }).focus();
    await user.keyboard("{Enter}");
    expect(labels()).toHaveLength(1);
    expect(labels()[0]).toHaveFocus();
    expect(screen.getByText("The rows add up to ₹3,65,000 of ₹7,40,000 left.")).toBeInTheDocument();

    // A new row starts with what no row has yet, and takes focus.
    screen.getByRole("button", { name: "Add a row" }).focus();
    await user.keyboard("{Enter}");
    expect(labels()).toHaveLength(2);
    expect(labels()[1]).toHaveFocus();
    expect(screen.getByText("The rows add up to ₹7,40,000 of ₹7,40,000 left.")).toBeInTheDocument();
    await user.type(labels()[1]!, "Balance");

    await user.type(screen.getByLabelText(/^Reason/), "Agreed two payments");
    await user.click(confirm());
    const dates = () => screen.getAllByLabelText(/^Due date/, { selector: "input" });
    expect(screen.getByText("Fill this in.")).toBeInTheDocument();
    expect(dates()[1]).toHaveFocus();
    expect(api.inputsOf("bookings.changePlan")).toEqual([]);

    await user.type(dates()[1]!, "2027-06-01");
    await user.click(confirm());
    await waitFor(() => expect(api.inputsOf("bookings.changePlan")).toHaveLength(1));
    expect(api.inputsOf("bookings.changePlan")[0]).toMatchObject({
      expectedPlanSeq: 1,
      target: {
        kind: "custom",
        rows: [
          { label: "Installment 1 of 2", dueDate: "2027-02-05", amountPaise: rupees(3_65_000) },
          { label: "Balance", dueDate: "2027-06-01", amountPaise: rupees(3_75_000) },
        ],
      },
      reason: "Agreed two payments",
    });
  });
});

describe("ChangePlanSheet, a first plan (spec 0011, AC-10)", () => {
  it("reads Set a plan, counts what was paid, and sends no plan number", async () => {
    const user = userEvent.setup();
    const first: BookingDetail = {
      ...DETAIL,
      plan: null,
      rows: [],
      totals: {
        payablePaise: rupees(10_00_000),
        paidPaise: rupees(51_000),
        balancePaise: rupees(9_49_000),
        overduePaise: 0n,
      },
    };
    const { api } = renderSheet(
      { "bookings.changePlan": () => ({ outcome: "changed", planSeq: 1, completed: false }) },
      first,
    );

    expect(await screen.findByRole("heading", { name: "Set a plan" })).toBeInTheDocument();
    await user.click(await screen.findByRole("radio", { name: "25% down, 2 monthly" }));
    expect(screen.getByText("₹51,000 already paid goes to the new rows, oldest first.")).toBeInTheDocument();
    expect(screen.getByText("Paid so far").nextElementSibling).toHaveTextContent("₹51,000");
    expect(screen.getByText("Left to schedule").nextElementSibling).toHaveTextContent("₹10,00,000");

    await user.type(screen.getByLabelText(/^Reason/), "Plan agreed");
    await user.click(screen.getByRole("button", { name: "Set plan" }));
    await waitFor(() => expect(api.inputsOf("bookings.changePlan")).toHaveLength(1));
    expect(api.inputsOf("bookings.changePlan")[0]).toMatchObject({ expectedPlanSeq: null });
    expect(toast.success).toHaveBeenCalledWith("The plan is set.");
  });
});
