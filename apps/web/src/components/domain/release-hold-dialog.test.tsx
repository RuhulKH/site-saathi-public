import { toast } from "@site-saathi/ui/components/sonner";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { fakeApi, refusal, renderWithApi, type Handler } from "@/test/trpc";

import { ReleaseHoldDialog } from "./release-hold-dialog";

vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

function renderDialog(mode: "customer" | "staff", release: Handler = () => ({ outcome: "released" })) {
  const api = fakeApi({ "holds.release": release });
  const props = { onOpenChange: vi.fn(), onReleased: vi.fn() };
  renderWithApi(
    <ReleaseHoldDialog siteId={IDS.site} hold={{ id: IDS.hold, plotNumber: "12" }} mode={mode} open {...props} />,
    api.link,
  );
  return { ...props, releases: () => api.inputsOf("holds.release") };
}

const dialog = () => screen.getByRole("dialog", { name: "Release plot 12?" });
const confirm = () => within(dialog()).getByRole("button", { name: "Release plot" });

afterEach(() => {
  vi.clearAllMocks();
});

describe("ReleaseHoldDialog (spec 0005, AC-9)", () => {
  it("asks staff for a reason before anything is sent", async () => {
    const user = userEvent.setup();
    const { releases } = renderDialog("staff");

    await user.click(confirm());

    expect(within(dialog()).getByText("Choose a reason.")).toBeInTheDocument();
    expect(within(dialog()).getByRole("radiogroup", { name: "Reason" })).toHaveAttribute("aria-invalid", "true");
    expect(releases()).toEqual([]);
  });

  it("asks for a note when staff choose Other, then sends the reason and the trimmed note", async () => {
    const user = userEvent.setup();
    const { releases, onReleased, onOpenChange } = renderDialog("staff");

    await user.click(within(dialog()).getByRole("radio", { name: "Other" }));
    await user.click(confirm());
    expect(within(dialog()).getByText("Write a note for Other.")).toBeInTheDocument();
    expect(releases()).toEqual([]);

    await user.type(within(dialog()).getByLabelText(/^Note/), "  Paid by cheque ");
    await user.click(confirm());

    await vi.waitFor(() => expect(onReleased).toHaveBeenCalledTimes(1));
    expect(releases()).toEqual([{ siteId: IDS.site, holdId: IDS.hold, reason: "other", note: "Paid by cheque" }]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(toast.success).toHaveBeenCalledWith("Plot 12 released.");
  });

  it("sends a listed reason with no note", async () => {
    const user = userEvent.setup();
    const { releases, onReleased } = renderDialog("staff");

    await user.click(within(dialog()).getByRole("radio", { name: "Buyer had no cash" }));
    await user.click(confirm());

    await vi.waitFor(() => expect(onReleased).toHaveBeenCalledTimes(1));
    expect(releases()).toEqual([{ siteId: IDS.site, holdId: IDS.hold, reason: "no_cash", note: undefined }]);
  });

  it("lets a customer just confirm, sending no reason at all", async () => {
    const user = userEvent.setup();
    const { releases, onReleased } = renderDialog("customer");

    expect(within(dialog()).getByText("It goes back to Available and anyone can hold it.")).toBeInTheDocument();
    expect(within(dialog()).queryByRole("radiogroup")).not.toBeInTheDocument();
    await user.click(confirm());

    await vi.waitFor(() => expect(onReleased).toHaveBeenCalledTimes(1));
    expect(releases()).toEqual([{ siteId: IDS.site, holdId: IDS.hold }]);
  });

  it("closes with a note that nothing changed when the hold had already ended", async () => {
    const user = userEvent.setup();
    const { onReleased, onOpenChange } = renderDialog("customer", () => ({
      outcome: "hold_not_active",
      plotNumber: "12",
    }));

    await user.click(confirm());

    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith("That hold had already ended. Nothing changed."));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onReleased).not.toHaveBeenCalled();
  });

  // covers: AC-16
  it("stays open with the refusal in words when the customer tried too many times", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog("customer", () => {
      throw refusal("rate_limited");
    });

    await user.click(confirm());

    expect(await within(dialog()).findByRole("alert")).toHaveTextContent(
      "Too many tries in a minute. Wait a moment, then try again.",
    );
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("keeps the hold and sends nothing on Keep the hold", async () => {
    const user = userEvent.setup();
    const { releases, onOpenChange } = renderDialog("staff");

    await user.click(within(dialog()).getByRole("button", { name: "Keep the hold" }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(releases()).toEqual([]);
  });
});

// Spec 0016, AC-7: staff releasing a hold with a token choose, with no default, to refund it now or leave it due.
describe("ReleaseHoldDialog on a token hold (spec 0016, AC-7)", () => {
  function renderTokenDialog(release: Handler) {
    const api = fakeApi({ "holds.release": release });
    const props = { onOpenChange: vi.fn(), onReleased: vi.fn() };
    renderWithApi(
      <ReleaseHoldDialog
        siteId={IDS.site}
        hold={{ id: IDS.hold, plotNumber: "12", tokenPaise: 11_000_00n }}
        mode="staff"
        open
        {...props}
      />,
      api.link,
    );
    return { ...props, releases: () => api.inputsOf("holds.release") as { refundNow?: { clientRef: string } }[] };
  }

  it("asks what happens to the token before it releases", async () => {
    const user = userEvent.setup();
    const { releases } = renderTokenDialog(() => ({ outcome: "released" }));

    await user.click(within(dialog()).getByRole("radio", { name: "Buyer had no cash" }));
    await user.click(within(dialog()).getByRole("button", { name: "Release plot" }));

    expect(await within(dialog()).findByText("Choose what happens to the token.")).toBeInTheDocument();
    expect(within(dialog()).getByRole("radiogroup", { name: "Token of ₹11,000" })).toBeInTheDocument();
    expect(releases()).toEqual([]);
  });

  it("refunds the token in the same release and hands the refund on", async () => {
    const user = userEvent.setup();
    const refund = { paymentId: IDS.payment, receiptNumber: "AP/RF/2026-27/00001", receipt: { purpose: "refund" } };
    const { releases, onReleased } = renderTokenDialog(() => ({ outcome: "released", refund }));

    await user.click(within(dialog()).getByRole("radio", { name: "Buyer had no cash" }));
    await user.click(within(dialog()).getByRole("radio", { name: "Refund ₹11,000 now" }));
    await user.click(within(dialog()).getByRole("button", { name: "Release plot" }));

    await vi.waitFor(() => expect(onReleased).toHaveBeenCalledWith(refund));
    expect(releases()[0]?.refundNow?.clientRef).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("leaves the token Refund due when staff choose so, sending no refund", async () => {
    const user = userEvent.setup();
    const { releases, onReleased } = renderTokenDialog(() => ({ outcome: "released" }));

    await user.click(within(dialog()).getByRole("radio", { name: "Buyer had no cash" }));
    await user.click(within(dialog()).getByRole("radio", { name: "Leave as Refund due" }));
    await user.click(within(dialog()).getByRole("button", { name: "Release plot" }));

    await vi.waitFor(() => expect(onReleased).toHaveBeenCalledWith(undefined));
    expect(releases()[0]).not.toHaveProperty("refundNow");
  });
});
