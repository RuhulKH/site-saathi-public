import { toast } from "@site-saathi/ui/components/sonner";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { booked, IDS } from "@/test/bookings";
import { fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { BookingResult } from "./booking-result";

vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

let print: Mock<() => void>;

function renderResult({
  replayed = false,
  canViewHistory = false,
  logReprint = (() => ({ ok: true })) as Handler,
} = {}) {
  const api = fakeApi({ "payments.logReprint": logReprint });
  const onNext = vi.fn();
  renderWithApi(
    <BookingResult siteId={IDS.site} result={booked({ replayed })} canViewHistory={canViewHistory} onNext={onNext} />,
    api.link,
  );
  return { onNext, reprints: () => api.inputsOf("payments.logReprint") };
}

const printButton = () => screen.getByRole("button", { name: "Print receipt" });

beforeEach(() => {
  print = vi.fn();
  vi.spyOn(window, "print").mockImplementation(print);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("BookingResult (spec 0005)", () => {
  // covers: AC-5
  it("names the plot booked with its booking and receipt numbers, and moves focus there", () => {
    renderResult();

    expect(screen.getByRole("heading", { name: "Plot 12 booked" })).toHaveFocus();
    expect(screen.getByText(/Booking AP-B-0001 · Receipt AP\/2026-27\/00001\./)).toBeInTheDocument();
  });

  // covers: AC-11
  it("prints a new booking's original first, then shows a duplicate and records every later print before it prints", async () => {
    const user = userEvent.setup();
    const { reprints } = renderResult();
    expect(screen.queryByText("Duplicate copy")).not.toBeInTheDocument();

    await user.click(printButton());

    expect(print).toHaveBeenCalledTimes(1);
    expect(reprints()).toEqual([]);
    expect(screen.getByText("Duplicate copy")).toBeInTheDocument();

    await user.click(printButton());

    await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(2));
    expect(reprints()).toEqual([{ siteId: IDS.site, paymentId: IDS.payment }]);
  });

  // covers: AC-11
  it("does not print a duplicate whose reprint was not recorded, and offers to try again", async () => {
    const user = userEvent.setup();
    renderResult({
      replayed: true,
      logReprint: () => {
        throw new TypeError("Failed to fetch");
      },
    });

    await user.click(printButton());

    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "The reprint was not recorded, so it did not print. Check your connection and try again.",
        expect.objectContaining({ action: expect.objectContaining({ label: "Try again" }) }),
      ),
    );
    expect(print).not.toHaveBeenCalled();
  });

  // covers: AC-7
  it("says a resent entry was already booked, and starts on a duplicate copy", () => {
    renderResult({ replayed: true });

    expect(
      screen.getByText(
        "This entry was already booked, so nothing new was written. The receipt shows as a duplicate copy.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Duplicate copy")).toBeInTheDocument();
  });

  // covers: AC-13
  it("links the booking's history only for those who may see it, and moves on with Next buyer", async () => {
    const user = userEvent.setup();
    const { onNext } = renderResult({ canViewHistory: true });

    expect(screen.getByRole("link", { name: "Booking history" })).toHaveAttribute(
      "href",
      `/sites/${IDS.site}/history/booking/${IDS.booking}`,
    );
    await user.click(screen.getByRole("button", { name: "Next buyer" }));

    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("shows no history link to those who may not see it", () => {
    renderResult({ canViewHistory: false });

    expect(screen.queryByRole("link", { name: "Booking history" })).not.toBeInTheDocument();
  });
});
