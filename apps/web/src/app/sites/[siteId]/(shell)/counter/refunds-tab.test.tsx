import { toast } from "@site-saathi/ui/components/sonner";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { IDS, tokenReceipt } from "@/test/bookings";
import { fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { RefundsTab } from "./refunds-tab";

vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

// Spec 0016, AC-8, AC-9: the counter's Refunds due tab.

const ROW = {
  tokenPaymentId: IDS.payment,
  amountPaise: 11_000_00n,
  receiptNumber: "AP/2026-27/00012",
  customer: { id: "c1", name: "Asha Patel", mobile: "9876543210" },
  plot: { id: IDS.plot, number: "12" },
  endedAs: "no_cash",
  endedAt: new Date("2026-11-29T06:30:00.000Z"),
};
const EXPIRED = {
  ...ROW,
  tokenPaymentId: IDS.installment,
  endedAs: "expired",
  customer: { ...ROW.customer, name: "Ravi Kumar" },
};
const due = (refunds: unknown[]) => () => ({ refunds, nextCursor: null, total: refunds.length });

function renderTab(
  record: Handler = () => ({ outcome: "not_refund_due", reason: "refunded" }),
  listDue = due([ROW, EXPIRED]),
) {
  const api = fakeApi({
    "refunds.listDue": listDue,
    "refunds.record": record,
    "payments.logReprint": () => ({ ok: true }),
  });
  renderWithApi(<RefundsTab siteId={IDS.site} />, api.link);
  return { records: () => api.inputsOf("refunds.record"), lists: () => api.inputsOf("refunds.listDue") };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("RefundsTab (spec 0016, AC-8, AC-9)", () => {
  it("lists each token to pay back with its buyer, plot, amount, receipt, and how its hold ended", async () => {
    renderTab();

    const list = await screen.findByRole("list", { name: "Refunds due" });
    const [asha, ravi] = within(list).getAllByRole("listitem");
    expect(asha).toHaveTextContent("Asha Patel");
    expect(asha).toHaveTextContent("98765 43210");
    expect(asha).toHaveTextContent("Plot 12 · ₹11,000 · Token AP/2026-27/00012");
    expect(asha).toHaveTextContent("Released: Buyer had no cash");
    expect(ravi).toHaveTextContent("Expired");
  });

  it("asks before paying back, then shows the refund receipt to print", async () => {
    const user = userEvent.setup();
    const refundReceipt = {
      ...tokenReceipt(),
      receiptNumber: "AP/RF/2026-27/00001",
      purpose: "refund",
      token: undefined,
      refund: { tokenReceiptNumber: "AP/2026-27/00012" },
    };
    const { records } = renderTab(() => ({
      outcome: "refunded",
      replayed: false,
      payment: { id: IDS.booking, receiptNumber: "AP/RF/2026-27/00001" },
      receipt: refundReceipt,
    }));

    await user.click(await screen.findByRole("button", { name: "Refund ₹11,000 to Asha Patel" }));
    const confirm = await screen.findByRole("dialog", { name: "Pay back ₹11,000 to Asha Patel?" });
    await user.click(within(confirm).getByRole("button", { name: "Pay back and print" }));

    expect(await screen.findByRole("heading", { name: "Refund AP/RF/2026-27/00001 paid" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Refund receipt" })).toBeInTheDocument();
    expect(screen.getByText("Refund of token")).toBeInTheDocument();
    expect(records()).toEqual([
      { siteId: IDS.site, tokenPaymentId: IDS.payment, clientRef: expect.stringMatching(/^[0-9a-f-]{36}$/) },
    ]);
  });

  it("says why when the token is no longer due", async () => {
    const user = userEvent.setup();
    renderTab(() => ({ outcome: "not_refund_due", reason: "applied" }));

    await user.click(await screen.findByRole("button", { name: "Refund ₹11,000 to Asha Patel" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Pay back and print" }));

    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith("This token was applied to a booking, so it cannot be refunded."),
    );
  });

  it("says when there is nothing to pay back", async () => {
    renderTab(undefined, due([]));

    expect(await screen.findByRole("heading", { name: "No tokens to pay back" })).toBeInTheDocument();
  });
});
