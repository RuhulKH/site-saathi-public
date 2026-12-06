import { toast } from "@site-saathi/ui/components/sonner";
import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { booked, counterPlan, counterPlans, IDS } from "@/test/bookings";
import { fakeApi, refusal, renderWithApi, type Handler } from "@/test/trpc";

import { CashEntry } from "./cash-entry";

vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

const BUYER = { name: "Asha Patel", mobile: "9876543210" };
const PRICE = 180_000_000n;

type CreateInput = {
  clientRef: string;
  source: unknown;
  expectedListPricePaise: bigint;
  discount?: { amountPaise: bigint; reason: string };
  plan: { planId: string; expectedVersion: number };
  amountPaise: bigint;
  releaseOtherHold?: boolean;
};

/** A token the quote lists as applying ahead of the cash (spec 0016, AC-10). */
type QuotedToken = { paymentId: string; receiptNumber: string; amountPaise: bigint; plotNumber: string };

/**
 * The server's quote for the plot: ₹18,00,000 under version 1, a base line and one charge, and by default no tokens
 * (spec 0016).
 */
function quoteOf(listPricePaise = PRICE, version = 1, tokens: QuotedToken[] = []) {
  return {
    outcome: "priced",
    tokens: { totalPaise: tokens.reduce((sum, token) => sum + token.amountPaise, 0n), items: tokens },
    priceListId: IDS.site,
    version,
    lines: [
      {
        group: "base",
        basis: "per_sqft",
        ratePaisePerSqft: listPricePaise / 480n - 1_500_00n,
        amountPaise: listPricePaise - 15_000_00n,
      },
      { group: "charge", code: "legal", basis: "flat", amountPaise: 15_000_00n },
    ],
    listPricePaise,
  };
}

function renderEntry(
  create: Handler,
  plotStatus: PlotStatus = "held",
  quote: Handler = () => quoteOf(),
  {
    canDiscount = false,
    plans = () => counterPlans(),
    brokerId = null,
  }: { canDiscount?: boolean; plans?: Handler; brokerId?: string | null } = {},
) {
  const api = fakeApi({ "bookings.create": create, "prices.quote": quote, "paymentPlans.forCounter": plans });
  const onBooked = vi.fn();
  renderWithApi(
    <CashEntry
      siteId={IDS.site}
      plot={{ id: IDS.plot, number: "12" }}
      buyer={BUYER}
      source={{ kind: "hold", holdId: IDS.hold }}
      plotStatus={plotStatus}
      canDiscount={canDiscount}
      brokerId={brokerId}
      onBooked={onBooked}
    />,
    api.link,
  );
  return {
    onBooked,
    sent: () => api.inputsOf("bookings.create") as CreateInput[],
    quotes: () => api.inputsOf("prices.quote"),
  };
}

/** Waits for the quote, types ₹1,00,000 (or the amount given), and presses Book. */
async function book(user: ReturnType<typeof userEvent.setup>, amount = "100000", heading = "Total price") {
  await screen.findByRole("heading", { name: heading });
  if (amount) await user.type(screen.getByLabelText(/^Booking amount/), amount);
  await user.click(screen.getByRole("button", { name: "Book and print receipt" }));
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("CashEntry (spec 0005; spec 0010, AC-13, AC-14)", () => {
  // covers: spec 0005 AC-5, spec 0010 AC-13, AC-14
  it("books the hold at the quoted list price with the typed booking amount, and hands back the booking", async () => {
    const user = userEvent.setup();
    const { onBooked, sent, quotes } = renderEntry(() => booked());

    await book(user);

    await vi.waitFor(() => expect(onBooked).toHaveBeenCalledWith(booked()));
    expect(quotes()).toEqual([{ siteId: IDS.site, source: { kind: "hold", holdId: IDS.hold } }]);
    expect(sent()).toEqual([
      {
        siteId: IDS.site,
        clientRef: expect.stringMatching(/^[0-9a-f-]{36}$/),
        source: { kind: "hold", holdId: IDS.hold },
        expectedListPricePaise: PRICE,
        plan: { planId: IDS.plan, expectedVersion: 1 },
        amountPaise: 10_000_000n,
        note: undefined,
        releaseOtherHold: undefined,
        // Spec 0016, AC-10: the quote listed no tokens, so none are expected.
        expectedTokenPaymentIds: [],
      },
    ]);
  });

  // covers: spec 0010 AC-13
  it("shows the total from the server, never a price field, and the breakup behind a toggle", async () => {
    const user = userEvent.setup();
    renderEntry(() => booked());

    const price = await screen.findByRole("region", { name: "Total price" });
    expect(price).toHaveTextContent("₹18,00,000");
    expect(price).toHaveTextContent("Price list version 1");
    expect(screen.queryByRole("textbox", { name: /^Total price/ })).not.toBeInTheDocument();
    const toggle = within(price).getByRole("button", { name: "Show breakup" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(within(price).queryByText("Legal")).not.toBeVisible();

    await user.click(toggle);

    expect(within(price).getByRole("button", { name: "Hide breakup" })).toHaveAttribute("aria-expanded", "true");
    expect(within(price).getByText("Legal")).toBeVisible();
    expect(within(price).getByText("₹15,000")).toBeVisible();
  });

  // covers: spec 0010 AC-13
  it("turns Book off with the reason in words when no price list is in force", async () => {
    renderEntry(
      () => booked(),
      "held",
      () => ({ outcome: "no_price_list" }),
    );

    const reason = await screen.findByText(/^No price list is in force/);
    const button = screen.getByRole("button", { name: "Book and print receipt" });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(reason.textContent ?? "");
  });

  // covers: spec 0010 AC-14
  it("names the new price when it changed, keeps the amount, and asks for the quote again", async () => {
    const user = userEvent.setup();
    const quote = vi.fn().mockReturnValueOnce(quoteOf()).mockReturnValue(quoteOf(190_000_000n, 2));
    const { sent, quotes } = renderEntry(
      () => ({ outcome: "price_changed", plotNumber: "12", quote: quoteOf(190_000_000n, 2) }),
      "held",
      quote,
    );

    await book(user);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The price changed");
    expect(alert).toHaveTextContent("Plot 12 is now ₹19,00,000 (price list version 2).");
    expect(screen.getByLabelText(/^Booking amount/)).toHaveValue("1,00,000");
    await vi.waitFor(() => expect(quotes()).toHaveLength(2));
    expect(await screen.findByRole("region", { name: "Total price" })).toHaveTextContent("₹19,00,000");
    expect(sent()).toHaveLength(1);
  });

  // covers: spec 0005 AC-5
  it("asks for the amount, and sends nothing while it is missing", async () => {
    const user = userEvent.setup();
    const { sent } = renderEntry(() => booked());

    await book(user, "");

    expect(await screen.findByText("Enter the cash received.")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Booking amount/)).toHaveAttribute("aria-invalid", "true");
    expect(sent()).toEqual([]);
  });

  // covers: spec 0005 AC-5
  it("refuses a booking amount above the total, and sends nothing", async () => {
    const user = userEvent.setup();
    const { sent } = renderEntry(() => booked());

    await book(user, "1900000");

    expect(await screen.findByText("The booking amount cannot be more than the total price.")).toBeInTheDocument();
    expect(sent()).toEqual([]);
  });

  // covers: spec 0005 AC-7
  it("sends the same clientRef again when staff retry after a failed send, so a resend never books twice", async () => {
    const user = userEvent.setup();
    const create = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockReturnValueOnce(booked());
    const { onBooked, sent } = renderEntry(create);

    await book(user);
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    const [message, options] = vi.mocked(toast.error).mock.calls[0]!;
    expect(message).toBe("That did not go through. Check your connection and try again.");
    act(() => (options?.action as unknown as { onClick: () => void }).onClick());

    await vi.waitFor(() => expect(onBooked).toHaveBeenCalledTimes(1));
    const [first, retry] = sent();
    expect(retry).toEqual(first);
  });

  // covers: spec 0005 AC-18
  it("keeps the amount when the hold ends, and books the same plot for the same buyer directly while it is Available", async () => {
    const user = userEvent.setup();
    const create = vi
      .fn()
      .mockReturnValueOnce({ outcome: "hold_not_active", plotNumber: "12" })
      .mockReturnValueOnce(booked());
    const { onBooked, sent } = renderEntry(create, "available");

    await book(user);
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("This hold has ended")).toBeInTheDocument();
    expect(alert).toHaveTextContent("Plot 12 is no longer held for Asha Patel. Your amounts are kept.");
    expect(screen.getByLabelText(/^Booking amount/)).toHaveValue("1,00,000");
    await user.click(within(alert).getByRole("button", { name: "Book now for the same buyer" }));

    await vi.waitFor(() => expect(onBooked).toHaveBeenCalledTimes(1));
    const [, direct] = sent();
    expect(direct).toMatchObject({
      clientRef: sent()[0]!.clientRef,
      source: { kind: "direct", plotId: IDS.plot, buyer: BUYER },
      expectedListPricePaise: PRICE,
      plan: { planId: IDS.plan, expectedVersion: 1 },
      amountPaise: 10_000_000n,
    });
  });

  // covers: spec 0005 AC-18
  it("offers no Book now when the plot of the ended hold is no longer Available", async () => {
    const user = userEvent.setup();
    renderEntry(() => ({ outcome: "hold_not_active", plotNumber: "12" }), "held");

    await book(user);

    expect(await screen.findByText("Plot 12 is not available any more.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Book now for the same buyer" })).not.toBeInTheDocument();
  });

  // covers: spec 0005 AC-6
  it("asks before a desk swap, and releases the other hold only after staff confirm", async () => {
    const user = userEvent.setup();
    const create = vi.fn((input: CreateInput) =>
      input.releaseOtherHold ? booked() : { outcome: "buyer_has_hold", holdId: IDS.otherHold, heldPlotNumber: "7" },
    );
    const { onBooked, sent } = renderEntry(create);

    await book(user);
    const dialog = await screen.findByRole("dialog", { name: "Release plot 7 and book plot 12?" });
    await user.click(within(dialog).getByRole("button", { name: "Keep plot 7" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onBooked).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Book and print receipt" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Release and book" }));

    await vi.waitFor(() => expect(onBooked).toHaveBeenCalledTimes(1));
    expect(sent().map((input) => input.releaseOtherHold)).toEqual([undefined, undefined, true]);
  });

  // covers: spec 0005 AC-2
  it("says the plot was just taken when someone else got it first", async () => {
    const user = userEvent.setup();
    renderEntry(() => ({ outcome: "just_taken", plotNumber: "12" }));

    await book(user);

    expect(await screen.findByText("Plot 12 was just taken")).toBeInTheDocument();
  });

  // covers: spec 0010 AC-13
  it("offers staff no discount: the quote is the total, and no Discount or Reason field shows", async () => {
    renderEntry(() => booked());

    await screen.findByRole("heading", { name: "Total price" });
    expect(screen.queryByLabelText(/^Discount/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Reason for the discount/)).not.toBeInTheDocument();
  });

  // covers: spec 0010 AC-13, AC-14
  it("gives a builder admin Discount and Reason, shows the total less the discount, and books with both", async () => {
    const user = userEvent.setup();
    const { onBooked, sent } = renderEntry(
      () => booked(),
      "held",
      () => quoteOf(),
      { canDiscount: true },
    );

    await screen.findByRole("heading", { name: "List price" });
    await user.type(screen.getByLabelText(/^Discount/), "50000");
    await user.type(screen.getByLabelText(/^Reason for the discount/), "  Paid in full on launch day  ");
    const total = screen.getByText("Total price", { selector: "dt" });
    expect(total.nextElementSibling).toHaveTextContent("₹17,50,000");
    // Spec 0011: the default plan has no discount, so the payable is that total.
    expect(screen.getByText("Payable", { selector: "dt" }).nextElementSibling).toHaveTextContent("₹17,50,000");
    await user.type(screen.getByLabelText(/^Booking amount/), "1750000");
    await user.click(screen.getByRole("button", { name: "Book and print receipt" }));

    await vi.waitFor(() => expect(onBooked).toHaveBeenCalledTimes(1));
    expect(sent()).toEqual([
      expect.objectContaining({
        expectedListPricePaise: PRICE,
        plan: { planId: IDS.plan, expectedVersion: 1 },
        discount: { amountPaise: 5_000_000n, reason: "Paid in full on launch day" },
        amountPaise: 175_000_000n,
      }),
    ]);
  });

  // covers: spec 0010 AC-13
  it("sends no discount for an empty Discount, whatever the reason says", async () => {
    const user = userEvent.setup();
    const { sent } = renderEntry(
      () => booked(),
      "held",
      () => quoteOf(),
      { canDiscount: true },
    );

    await screen.findByRole("heading", { name: "List price" });
    await user.type(screen.getByLabelText(/^Reason for the discount/), "Typed by mistake");
    await book(user, "100000", "List price");

    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]!.discount).toBeUndefined();
  });

  // covers: spec 0010 AC-13
  it("needs a reason with a discount, refuses one at the list price, and checks the amount against the discounted total", async () => {
    const user = userEvent.setup();
    const { sent } = renderEntry(
      () => booked(),
      "held",
      () => quoteOf(),
      { canDiscount: true },
    );

    await screen.findByRole("heading", { name: "List price" });
    await user.type(screen.getByLabelText(/^Discount/), "1800000");
    await book(user, "100000", "List price");

    expect(await screen.findByText("The discount must be less than the list price, ₹18,00,000.")).toBeInTheDocument();
    expect(screen.getByText("Say why this buyer gets a discount.")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Reason for the discount/)).toHaveAttribute("aria-invalid", "true");

    // Each submit follows a fix to every field it flagged.
    await user.type(screen.getByLabelText(/^Reason for the discount/), "Neighbour discount");
    await user.clear(screen.getByLabelText(/^Discount/));
    await user.type(screen.getByLabelText(/^Discount/), "50000.50");
    await user.click(screen.getByRole("button", { name: "Book and print receipt" }));
    expect(await screen.findByText("Enter the discount in whole rupees.")).toBeInTheDocument();

    await user.clear(screen.getByLabelText(/^Discount/));
    await user.type(screen.getByLabelText(/^Discount/), "50000");
    await user.clear(screen.getByLabelText(/^Booking amount/));
    await user.type(screen.getByLabelText(/^Booking amount/), "1760000");
    await user.click(screen.getByRole("button", { name: "Book and print receipt" }));
    expect(await screen.findByText("The booking amount cannot be more than the total price.")).toBeInTheDocument();
    expect(sent()).toEqual([]);
  });

  // covers: spec 0010 AC-14
  it("names the list price when the server answers discount_too_large", async () => {
    const user = userEvent.setup();
    renderEntry(
      () => ({ outcome: "discount_too_large", listPricePaise: PRICE }),
      "held",
      () => quoteOf(),
      {
        canDiscount: true,
      },
    );

    await screen.findByRole("heading", { name: "List price" });
    await user.type(screen.getByLabelText(/^Discount/), "50000");
    await user.type(screen.getByLabelText(/^Reason for the discount/), "Neighbour discount");
    await book(user, "100000", "List price");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The discount must be less than the list price, ₹18,00,000.",
    );
  });

  // covers: spec 0005 AC-14
  it("shows the refusal in words, with no retry offer, when bookings are not open", async () => {
    const user = userEvent.setup();
    renderEntry(() => {
      throw refusal("site_not_open");
    });

    await book(user);

    expect(await screen.findByRole("alert")).toHaveTextContent("Bookings are not open on this site right now.");
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("CashEntry's payment plan (spec 0011, AC-4)", () => {
  const emi = counterPlan({
    id: IDS.otherPlan,
    name: "25% down, 24 monthly",
    type: "down_payment_emi",
    rules: { downPaymentBp: 2500, downPaymentDueDays: 7, count: 24, dayOfMonth: 5, startGapMonths: 1 },
  });

  it("preselects the default, previews the schedule the server will write, and books with the plan and version shown", async () => {
    const user = userEvent.setup();
    const { sent } = renderEntry(
      () => booked(),
      "held",
      () => quoteOf(),
      {
        plans: () => counterPlans([{ ...emi, isDefault: true }, counterPlan({ isDefault: false })]),
      },
    );

    await screen.findByRole("heading", { name: "Schedule" });
    expect(screen.getByRole("combobox", { name: "Payment plan" })).toHaveTextContent("25% down, 24 monthly (default)");
    const schedule = screen.getByRole("list");
    expect(within(schedule).getByText("Down payment")).toBeInTheDocument();
    expect(within(schedule).getByText("₹4,50,000")).toBeInTheDocument();
    expect(within(schedule).getByText("24 × ₹56,250 monthly from 5 Feb 2027")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show all 25 rows" }));
    expect(within(schedule).getByText("Installment 24 of 24")).toBeInTheDocument();

    await book(user);
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]?.plan).toEqual({ planId: IDS.otherPlan, expectedVersion: 1 });
  });

  it("shows a full payment plan's discount and payable, and refuses a booking amount above the payable", async () => {
    const user = userEvent.setup();
    const { sent } = renderEntry(
      () => booked(),
      "held",
      () => quoteOf(),
      {
        plans: () => counterPlans([counterPlan({ name: "Full payment", rules: { discountBp: 500, dueDays: 15 } })]),
      },
    );

    // 5% of the base line (₹17,85,000; the ₹15,000 charge is left out) is ₹89,250.
    await screen.findByRole("heading", { name: "Schedule" });
    expect(screen.getByText("Plan discount", { selector: "dt" }).nextElementSibling).toHaveTextContent("-₹89,250");
    expect(screen.getByText("Payable", { selector: "dt" }).nextElementSibling).toHaveTextContent("₹17,10,750");
    await book(user, "1750000");

    expect(
      await screen.findByText("The booking amount cannot be more than the payable, ₹17,10,750."),
    ).toBeInTheDocument();
    expect(sent()).toEqual([]);
  });

  it("says there is no plan and keeps Book off when the site has none", async () => {
    renderEntry(
      () => booked(),
      "held",
      () => quoteOf(),
      { plans: () => counterPlans([]) },
    );

    expect(await screen.findByText("No payment plan; ask an admin.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Book and print receipt" })).toBeDisabled();
  });

  it("refreshes the preview when an admin changed the plan, keeping what was typed", async () => {
    const user = userEvent.setup();
    const changed = counterPlan({ version: 2, rules: { discountBp: 0, dueDays: 30 } });
    renderEntry(() => ({ outcome: "plan_changed", plan: changed }));

    await book(user);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Pay in full was changed by an admin. Check the new schedule with the buyer, then book again.",
    );
    expect(screen.getByText("22 Feb 2027")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Booking amount/)).toHaveValue("1,00,000");
  });
});

// Spec 0015, AC-11: the broker staff chose rides with the booking; the server's refusals read in words.
describe("CashEntry broker credit (spec 0015)", () => {
  it("credits the broker staff chose", async () => {
    const user = userEvent.setup();
    const { sent } = renderEntry(
      () => booked(),
      "held",
      () => quoteOf(),
      { brokerId: "b1" },
    );

    await book(user);

    await vi.waitFor(() => expect(sent()).toEqual([expect.objectContaining({ brokerId: "b1" })]));
  });

  it("says when the broker lost the plot, or the hold already credits another", async () => {
    const user = userEvent.setup();
    renderEntry(
      () => ({ outcome: "broker_not_on_plot" }),
      "held",
      () => quoteOf(),
      { brokerId: "b1" },
    );
    await book(user);
    expect(await screen.findByText(/That broker no longer has this plot/)).toBeInTheDocument();
  });

  it("says the hold's broker stays credited", async () => {
    const user = userEvent.setup();
    renderEntry(
      () => ({ outcome: "broker_locked", brokerId: "b2" }),
      "held",
      () => quoteOf(),
      { brokerId: "b1" },
    );
    await book(user);
    expect(await screen.findByText("This hold already credits a broker, who stays credited.")).toBeInTheDocument();
  });
});

// Spec 0016, AC-10: the buyer's tokens on the site apply ahead of the cash.
describe("CashEntry's tokens (spec 0016, AC-10)", () => {
  const TOKEN = {
    paymentId: IDS.payment,
    receiptNumber: "AP/2026-27/00012",
    amountPaise: 11_000_00n,
    plotNumber: "12",
  };
  const withToken = () => quoteOf(PRICE, 1, [TOKEN]);

  it("lists each token before Book and sends the ids it showed", async () => {
    const user = userEvent.setup();
    const { sent } = renderEntry(() => booked(), "held", withToken);

    expect(await screen.findByText("Token received: ₹11,000 (AP/2026-27/00012)")).toBeInTheDocument();
    await book(user);

    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({ expectedTokenPaymentIds: [IDS.payment] });
  });

  it("counts the tokens in the most the cash may be, and sends nothing above it", async () => {
    const user = userEvent.setup();
    const { sent } = renderEntry(() => booked(), "held", withToken);

    // ₹17,90,000 cash and the ₹11,000 token come to more than the ₹18,00,000 total.
    await book(user, "1790000");

    expect(
      await screen.findByText(
        "With the tokens, the booking amount can be at most ₹17,89,000, the total price less the tokens.",
      ),
    ).toBeInTheDocument();
    expect(sent()).toEqual([]);
  });

  it("warns when the tokens changed since the quote, and asks for the quote again", async () => {
    const user = userEvent.setup();
    const { quotes } = renderEntry(() => ({ outcome: "tokens_changed", tokens: [] }), "held", withToken);

    await book(user);

    expect(await screen.findByText("The buyer's tokens changed")).toBeInTheDocument();
    await vi.waitFor(() => expect(quotes().length).toBeGreaterThan(1));
  });
});
