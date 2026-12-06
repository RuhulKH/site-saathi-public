import type { BoardPlot } from "@site-saathi/api/modules/plots/service";
import { toast } from "@site-saathi/ui/components/sonner";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { fakeApi, refusal, renderWithApi, type Handler } from "@/test/trpc";

import { WalkIn } from "./walk-in";

vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

const plot = (id: string, number: string): BoardPlot => ({
  id,
  number,
  sortOrder: Number(number),
  widthFt: 12,
  depthFt: 40,
  areaSqft: 480,
  facing: null,
  isCorner: false,
  roadWidthM: null,
  gardenFacing: false,
  mainRoad: false,
  tags: [],
});
const PLOTS = [plot(IDS.plot, "12"), plot(IDS.otherPlot, "13")];
/** Plot 12 is Available; plot 13 is held for someone else. */
const statusOf = (plotId: string) => (plotId === IDS.plot ? "available" : "held");

function renderWalkIn({
  known = null,
  createForBuyer = () => ({ outcome: "held", hold: { id: IDS.hold, plotId: IDS.plot, plotNumber: "12" } }),
  initialPlotNumber,
  statusOf: status = statusOf,
  takesSetAside,
  allocations = [],
}: {
  known?: { id: string; name: string } | null;
  createForBuyer?: Handler;
  /** Spec 0015: live allocations, as `allocations.list` gives them to staff. */
  allocations?: { plotId: string; brokerId: string; brokerName: string | null; exclusive: boolean; expiresAt: null }[];
  initialPlotNumber?: string;
  statusOf?: (plotId: string) => "available" | "held" | "reserved";
  takesSetAside?: boolean;
} = {}) {
  const api = fakeApi({
    "customers.lookupByMobile": () => known,
    "holds.createForBuyer": createForBuyer,
    "allocations.list": () => ({ allocations }),
  });
  const props = { onHeld: vi.fn(), onBookNow: vi.fn(), onCancel: vi.fn() };
  renderWithApi(
    <WalkIn
      siteId={IDS.site}
      plots={PLOTS}
      statusOf={status}
      takesSetAside={takesSetAside}
      initialPlotNumber={initialPlotNumber}
      {...props}
    />,
    api.link,
  );
  return { ...props, holds: () => api.inputsOf("holds.createForBuyer") };
}

const field = (label: RegExp) => screen.getByLabelText(label);

afterEach(() => {
  vi.clearAllMocks();
});

describe("WalkIn (spec 0005)", () => {
  // covers: AC-4
  it("holds the plot for a returning buyer under their saved name, whatever name was typed", async () => {
    const user = userEvent.setup();
    const { onHeld, holds } = renderWalkIn({ known: { id: "c1", name: "Asha Patel" } });

    await user.type(field(/^Plot number/), "12");
    await user.type(field(/^Buyer name/), "Someone Else");
    await user.type(field(/^Mobile/), "9876543210");
    expect(await screen.findByText("Returning buyer")).toBeInTheDocument();
    expect(screen.getByText("Asha Patel")).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Buyer name/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Hold for this buyer" }));

    await vi.waitFor(() => expect(onHeld).toHaveBeenCalledWith(IDS.hold));
    expect(holds()).toEqual([
      { siteId: IDS.site, plotId: IDS.plot, buyer: { mobile: "9876543210", name: "Asha Patel" } },
    ]);
    expect(toast.success).toHaveBeenCalledWith("Plot 12 is held for Asha Patel.");
  });

  // covers: AC-4
  it("asks a new buyer for a name, and checks the plot number and mobile before holding", async () => {
    const user = userEvent.setup();
    const { holds } = renderWalkIn();

    await user.click(screen.getByRole("button", { name: "Hold for this buyer" }));

    expect(await screen.findByText("Enter a plot number.")).toBeInTheDocument();
    expect(screen.getByText("Enter a 10 digit mobile starting with 6, 7, 8, or 9.")).toBeInTheDocument();
    expect(screen.getByText("Enter the buyer's name.")).toBeInTheDocument();
    expect(holds()).toEqual([]);
  });

  // covers: AC-3, AC-4
  it("refuses a plot the site does not have, and one that is not Available", async () => {
    const user = userEvent.setup();
    const { holds } = renderWalkIn();
    await user.type(field(/^Mobile/), "9000000001");
    await user.type(field(/^Buyer name/), "Ravi Kumar");

    await user.type(field(/^Plot number/), "99");
    await user.click(screen.getByRole("button", { name: "Hold for this buyer" }));
    expect(await screen.findByText("There is no plot 99 on this site.")).toBeInTheDocument();

    await user.clear(field(/^Plot number/));
    await user.type(field(/^Plot number/), "13");
    await user.click(screen.getByRole("button", { name: "Hold for this buyer" }));
    expect(await screen.findByText("Plot 13 is Held. Choose an Available plot.")).toBeInTheDocument();
    expect(holds()).toEqual([]);
  });

  // Spec 0014, AC-15: a builder admin may hold a Reserved plot directly; staff are told to choose an Available one.
  it.each([
    [true, "holds it"],
    [false, "refuses it"],
  ] as const)("with takesSetAside %s, %s for a Reserved plot", async (takesSetAside, _outcome) => {
    const user = userEvent.setup();
    const { holds } = renderWalkIn({ statusOf: () => "reserved", takesSetAside });
    await user.type(field(/^Mobile/), "9000000001");
    await user.type(field(/^Buyer name/), "Ravi Kumar");
    await user.type(field(/^Plot number/), "13");
    await user.click(screen.getByRole("button", { name: "Hold for this buyer" }));

    if (takesSetAside) {
      await vi.waitFor(() => expect(holds()).toHaveLength(1));
    } else {
      expect(await screen.findByText("Plot 13 is Reserved. Choose an Available plot.")).toBeInTheDocument();
      expect(holds()).toEqual([]);
    }
  });

  // covers: AC-6, AC-18
  it("hands the plot and the buyer to the cash entry on Book now, trimmed, without holding", async () => {
    const user = userEvent.setup();
    const { onBookNow, holds } = renderWalkIn();

    await user.type(field(/^Plot number/), "12");
    await user.type(field(/^Mobile/), "9000000001");
    await user.type(field(/^Buyer name/), "  Ravi Kumar ");
    await user.type(field(/^Address/), " 12 MG Road ");
    await user.click(screen.getByRole("button", { name: "Book now" }));

    await vi.waitFor(() =>
      expect(onBookNow).toHaveBeenCalledWith({
        plot: { id: IDS.plot, number: "12" },
        buyer: { mobile: "9000000001", name: "Ravi Kumar", address: "12 MG Road", email: undefined },
        brokerId: null,
      }),
    );
    expect(holds()).toEqual([]);
  });

  // covers: AC-3
  it("names the plot a buyer already holds when staff try to hold another for them", async () => {
    const user = userEvent.setup();
    const { onHeld } = renderWalkIn({
      known: { id: "c1", name: "Asha Patel" },
      createForBuyer: () => ({ outcome: "hold_limit", heldPlotNumber: "7" }),
    });

    await user.type(field(/^Plot number/), "12");
    await user.type(field(/^Mobile/), "9876543210");
    await screen.findByText("Returning buyer");
    await user.click(screen.getByRole("button", { name: "Hold for this buyer" }));

    expect(await screen.findByText("You already hold plot 7")).toBeInTheDocument();
    expect(onHeld).not.toHaveBeenCalled();
  });

  // covers: AC-14
  it("shows the refusal in words when holds are not open on the site", async () => {
    const user = userEvent.setup();
    renderWalkIn({
      createForBuyer: () => {
        throw refusal("site_not_open");
      },
    });

    await user.type(field(/^Plot number/), "12");
    await user.type(field(/^Mobile/), "9000000001");
    await user.type(field(/^Buyer name/), "Ravi Kumar");
    await user.click(screen.getByRole("button", { name: "Hold for this buyer" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Bookings are not open on this site right now.");
    expect(toast.error).not.toHaveBeenCalled();
  });

  // covers: AC-18
  it("starts at its title, with the plot chosen on the board filled in", async () => {
    renderWalkIn({ initialPlotNumber: "12" });

    expect(screen.getByRole("heading", { name: "Walk in buyer" })).toHaveFocus();
    expect(field(/^Plot number/)).toHaveValue("12");
    expect(screen.getByText("Plot 12", { selector: "span" })).toBeInTheDocument();
  });
});

// Spec 0015, AC-11: an optional Broker field listing only the plot's live brokers.
describe("WalkIn broker credit (spec 0015)", () => {
  const sharing = [
    { plotId: IDS.plot, brokerId: "b1", brokerName: "Broker One", exclusive: false, expiresAt: null },
    { plotId: IDS.plot, brokerId: "b2", brokerName: "Broker Two", exclusive: false, expiresAt: null },
    { plotId: IDS.otherPlot, brokerId: "b3", brokerName: "Broker Three", exclusive: true, expiresAt: null },
  ];

  it("lists only the typed plot's brokers, No broker first, and credits the one chosen", async () => {
    const user = userEvent.setup();
    const { holds } = renderWalkIn({ allocations: sharing, initialPlotNumber: "12" });

    await user.click(await screen.findByRole("combobox", { name: "Broker" }));
    const options = await screen.findAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual(["No broker", "Broker One", "Broker Two"]);
    await user.click(screen.getByRole("option", { name: "Broker Two" }));
    await user.type(field(/^Mobile/), "9000000001");
    await user.type(field(/^Buyer name/), "Ravi Kumar");
    await user.click(screen.getByRole("button", { name: "Hold for this buyer" }));

    await vi.waitFor(() => expect(holds()).toEqual([expect.objectContaining({ plotId: IDS.plot, brokerId: "b2" })]));
  });

  it("shows no Broker field for a pool plot, and sends no broker", async () => {
    const user = userEvent.setup();
    const { holds } = renderWalkIn({ allocations: [], initialPlotNumber: "12" });

    await user.type(field(/^Mobile/), "9000000001");
    await user.type(field(/^Buyer name/), "Ravi Kumar");
    expect(screen.queryByRole("combobox", { name: "Broker" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Hold for this buyer" }));

    await vi.waitFor(() => expect(holds()).toEqual([expect.objectContaining({ brokerId: undefined })]));
  });

  it("says when the chosen broker lost the plot meanwhile", async () => {
    const user = userEvent.setup();
    renderWalkIn({
      allocations: sharing,
      initialPlotNumber: "12",
      createForBuyer: () => ({ outcome: "broker_not_on_plot" }),
    });

    await user.click(await screen.findByRole("combobox", { name: "Broker" }));
    await user.click(await screen.findByRole("option", { name: "Broker One" }));
    await user.type(field(/^Mobile/), "9000000001");
    await user.type(field(/^Buyer name/), "Ravi Kumar");
    await user.click(screen.getByRole("button", { name: "Hold for this buyer" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("That broker no longer has this plot.");
  });
});

// Spec 0016, AC-5: Hold with token, for staff and builder admins on a site that takes tokens.
describe("WalkIn Hold with token (spec 0016, AC-5)", () => {
  const RECEIPT = { receiptNumber: "AP/2026-27/00012", copy: "original", purpose: "token" };

  function renderWithToken(tokenPaise: bigint | null, createForBuyer: Handler) {
    const api = fakeApi({
      "customers.lookupByMobile": () => null,
      "holds.createForBuyer": createForBuyer,
      "allocations.list": () => ({ allocations: [] }),
    });
    const props = { onHeld: vi.fn(), onTokenHeld: vi.fn(), onBookNow: vi.fn(), onCancel: vi.fn() };
    renderWithApi(
      <WalkIn siteId={IDS.site} plots={PLOTS} statusOf={statusOf} tokenPaise={tokenPaise} {...props} />,
      api.link,
    );
    return { ...props, holds: () => api.inputsOf("holds.createForBuyer") as { token?: { clientRef: string } }[] };
  }

  const fillBuyer = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.type(field(/^Plot number/), "12");
    await user.type(field(/^Mobile/), "9000016201");
    await user.type(field(/^Buyer name/), "Token Buyer");
  };

  it("holds with the site's token and goes on to its receipt, with one clientRef across retries", async () => {
    const user = userEvent.setup();
    const expiresAt = new Date("2026-12-01T06:30:00.000Z");
    let calls = 0;
    const { onTokenHeld, onHeld, holds } = renderWithToken(11_000_00n, () => {
      calls += 1;
      // The first send is lost on the way; staff press again.
      if (calls === 1) throw new Error("connection reset");
      return {
        outcome: "held",
        hold: { id: IDS.hold, plotId: IDS.plot, plotNumber: "12", expiresAt },
        token: { paymentId: IDS.payment, receiptNumber: RECEIPT.receiptNumber },
        receipt: RECEIPT,
        replayed: false,
      };
    });
    await fillBuyer(user);

    await user.click(screen.getByRole("button", { name: "Hold with ₹11,000 token" }));
    await vi.waitFor(() => expect(holds()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Hold with ₹11,000 token" }));

    await vi.waitFor(() =>
      expect(onTokenHeld).toHaveBeenCalledWith({
        holdId: IDS.hold,
        paymentId: IDS.payment,
        expiresAt,
        replayed: false,
        receipt: RECEIPT,
      }),
    );
    expect(onHeld).not.toHaveBeenCalled();
    const [first, second] = holds();
    expect(first?.token?.clientRef).toMatch(/^[0-9a-f-]{36}$/);
    expect(second?.token).toEqual(first?.token);
  });

  it("offers no token on a site that takes none", () => {
    renderWithToken(null, () => ({ outcome: "tokens_off" }));
    expect(screen.queryByRole("button", { name: /token/ })).not.toBeInTheDocument();
  });

  it("words tokens_off when an admin cleared the token since the screen loaded", async () => {
    const user = userEvent.setup();
    const { onTokenHeld } = renderWithToken(11_000_00n, () => ({ outcome: "tokens_off" }));
    await fillBuyer(user);

    await user.click(screen.getByRole("button", { name: "Hold with ₹11,000 token" }));

    expect(await screen.findByText(/This site does not take tokens now/)).toBeInTheDocument();
    expect(onTokenHeld).not.toHaveBeenCalled();
  });
});

// Spec 0016, AC-8: a returning buyer with a token to pay back shows it at Walk in.
describe("WalkIn Refund due (spec 0016, AC-8)", () => {
  it("shows a returning buyer's Refund due token, found by mobile", async () => {
    const user = userEvent.setup();
    const api = fakeApi({
      "customers.lookupByMobile": () => ({ id: "c1", name: "Asha Patel" }),
      "holds.createForBuyer": () => ({ outcome: "tokens_off" }),
      "allocations.list": () => ({ allocations: [] }),
      "refunds.listDue": () => ({
        refunds: [
          {
            tokenPaymentId: IDS.payment,
            amountPaise: 11_000_00n,
            receiptNumber: "AP/2026-27/00012",
            customer: { id: "c1", name: "Asha Patel", mobile: "9876543210" },
            plot: { id: IDS.plot, number: "12" },
            endedAs: "expired",
            endedAt: new Date("2026-11-29T06:30:00.000Z"),
          },
        ],
        nextCursor: null,
        total: 1,
      }),
    });
    const props = { onHeld: vi.fn(), onBookNow: vi.fn(), onCancel: vi.fn() };
    renderWithApi(<WalkIn siteId={IDS.site} plots={PLOTS} statusOf={statusOf} showsRefunds {...props} />, api.link);

    await user.type(field(/^Mobile/), "9876543210");

    expect(await screen.findByText("Refund due: ₹11,000 (plot 12)")).toBeInTheDocument();
    expect(api.inputsOf("refunds.listDue")).toEqual([{ siteId: IDS.site, q: "9876543210" }]);
  });
});
