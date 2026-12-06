import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { IDS, receipt } from "@/test/bookings";
import { fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { ReceiptScreen } from "./receipt-screen";

vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

let print: Mock<() => void>;

function renderReceipt({ canPrint = false, canViewHistory = false, read = (() => receipt()) as Handler } = {}) {
  const api = fakeApi({ "payments.receipt": read, "payments.logReprint": () => ({ ok: true }) });
  renderWithApi(
    <ReceiptScreen siteId={IDS.site} paymentId={IDS.payment} canPrint={canPrint} canViewHistory={canViewHistory} />,
    api.link,
  );
  return { reprints: () => api.inputsOf("payments.logReprint") };
}

beforeEach(() => {
  print = vi.fn();
  vi.spyOn(window, "print").mockImplementation(print);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ReceiptScreen (spec 0005, AC-11, AC-15)", () => {
  it("shows a land owner the receipt as a duplicate copy, with no Print button", async () => {
    renderReceipt({ canPrint: false });

    expect(await screen.findByRole("heading", { name: "Receipt AP/2026-27/00001" })).toBeInTheDocument();
    expect(screen.getByText("Booking AP-B-0001 · Plot 12")).toBeInTheDocument();
    expect(screen.getByText("Duplicate copy")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Print receipt" })).not.toBeInTheDocument();
  });

  it("records a staff member's reprint before it prints, every time", async () => {
    const user = userEvent.setup();
    const { reprints } = renderReceipt({ canPrint: true });

    await user.click(await screen.findByRole("button", { name: "Print receipt" }));

    await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    expect(reprints()).toEqual([{ siteId: IDS.site, paymentId: IDS.payment }]);
    expect(screen.getByText("Prints on one A5 page, marked as a duplicate copy.")).toBeInTheDocument();
  });

  // covers: AC-13
  it("links the payment's history only for those who may see it", async () => {
    renderReceipt({ canViewHistory: true });

    expect(await screen.findByRole("link", { name: "History" })).toHaveAttribute(
      "href",
      `/sites/${IDS.site}/history/payment/${IDS.payment}`,
    );
  });

  it("offers Try again when the receipt does not load, and shows it once it does", async () => {
    const user = userEvent.setup();
    const read = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockReturnValue(receipt());
    renderReceipt({ read });

    expect(
      await screen.findByText("The receipt did not load. Check your connection and try again."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("heading", { name: "Receipt AP/2026-27/00001" })).toBeInTheDocument();
  });
});
