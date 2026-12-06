import type { AppRouter } from "@site-saathi/api/routers/index";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { inferRouterOutputs } from "@trpc/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HOLDS_NOW, IDS, receipt } from "@/test/bookings";
import { FakeEventSource, fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { CounterScreen } from "./counter-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

type BookingDetail = inferRouterOutputs<AppRouter>["bookings"]["detail"];
type BookingMatch = inferRouterOutputs<AppRouter>["bookings"]["search"]["bookings"][number];

const SITE = IDS.site;
const OTHER_BOOKING = "01a17293-46c8-7292-99f1-495712c09602";
const rupees = (value: number) => BigInt(value) * 100n;

/** Plot 12 on "25% down, 24 monthly": two monthly rows overdue, the first of them next. */
const DETAIL: BookingDetail = {
  booking: {
    id: IDS.booking,
    number: "AP-B-0007",
    status: "active",
    bookedAt: new Date("2026-12-20T05:00:00Z"),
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
  plotPricePaise: rupees(10_00_000),
  plan: {
    seq: 1,
    source: "site_plan",
    name: "25% down, 24 monthly",
    type: "down_payment_emi",
    discountPaise: 0n,
    payablePaise: rupees(10_00_000),
    startsOn: "2026-12-20",
  },
  rows: [],
  totals: {
    payablePaise: rupees(10_00_000),
    paidPaise: rupees(2_50_000),
    balancePaise: rupees(7_50_000),
    overduePaise: rupees(62_500),
  },
  nextDue: { kind: "monthly", number: 1, count: 24, dueDate: "2027-01-05", stageName: null, leftPaise: rupees(31_250) },
  payments: [],
  planHistory: [],
  today: "2027-02-10",
  kycStatus: "incomplete",
};

const FULLY_PAID: BookingDetail = {
  ...DETAIL,
  booking: { ...DETAIL.booking, status: "completed" },
  totals: { payablePaise: rupees(10_00_000), paidPaise: rupees(10_00_000), balancePaise: 0n, overduePaise: 0n },
  nextDue: null,
};

const MATCHES: BookingMatch[] = [
  {
    id: IDS.booking,
    number: "AP-B-0007",
    status: "active",
    plot: { id: IDS.plot, number: "12" },
    buyer: { name: "Asha Patel", mobile: "9876543210" },
    balancePaise: rupees(7_50_000),
    hasPlan: true,
  },
  {
    id: OTHER_BOOKING,
    number: "AP-B-0003",
    status: "completed",
    plot: { id: IDS.otherPlot, number: "4" },
    buyer: { name: "Asha Patel", mobile: "9876543210" },
    balancePaise: 0n,
    hasPlan: true,
  },
];

const collected = (bookingStatus: "active" | "completed" = "active") => ({
  outcome: "collected" as const,
  replayed: false,
  payment: { id: IDS.payment, receiptNumber: "AP/2026-27/00002" },
  receipt: { ...receipt("original"), receiptNumber: "AP/2026-27/00002", purpose: "installment" as const },
  bookingStatus,
});

/** The Book tab stays mounted behind the Collect payment tab, so its queries answer too. */
function handlersWith(others: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    "plots.list": () => ({ plots: [] }),
    "plots.statusSnapshot": () => ({ plots: [], at: new Date() }),
    "holds.listActive": () => ({ holds: [], nextCursor: null, now: HOLDS_NOW }),
    "bookings.search": () => ({ bookings: MATCHES }),
    "bookings.detail": () => DETAIL,
    ...others,
  };
}

function renderCollect(handlers: Record<string, Handler>, initialBookingId?: string) {
  const api = fakeApi(handlers);
  renderWithApi(
    <CounterScreen
      siteId={SITE}
      siteName="Aladdin Park"
      canRelease
      canDiscount={false}
      canViewHistory={false}
      canCollect
      initialTab="collect"
      initialBookingId={initialBookingId}
    />,
    api.link,
  );
  return api;
}

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Collect payment tab (spec 0011, AC-12)", () => {
  it("opens the booking named in the link, with its dues, quick fills, and a link to the booking page", async () => {
    const api = renderCollect(handlersWith(), IDS.booking);

    const heading = await screen.findByRole("heading", { name: "Booking AP-B-0007 · Plot 12" });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByRole("tab", { name: "Collect payment", selected: true })).toBeInTheDocument();
    expect(screen.getByText("25% down, 24 monthly")).toBeInTheDocument();
    expect(screen.getByText("Installment 1 of 24")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Overdue ₹62,500" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next due ₹31,250" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open booking AP-B-0007" })).toHaveAttribute(
      "href",
      `/sites/${SITE}/bookings/${IDS.booking}`,
    );
    expect(api.inputsOf("bookings.detail")).toEqual([{ siteId: SITE, bookingId: IDS.booking }]);
  });

  it("finds bookings in every status, and lets staff choose only an active one", async () => {
    const user = userEvent.setup();
    const api = renderCollect(handlersWith());

    expect(screen.getByText("Search for a booking")).toBeInTheDocument();
    await user.type(screen.getByRole("searchbox", { name: "Search bookings" }), "asha");
    const active = await screen.findByRole("button", { name: /AP-B-0007/ });
    expect(screen.getByText("Plot 4 · AP-B-0003")).toBeInTheDocument();
    expect(screen.getByText("Fully paid")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /AP-B-0003/ })).not.toBeInTheDocument();
    expect(api.inputsOf("bookings.search")).toEqual([{ siteId: SITE, q: "asha" }]);

    await user.click(active);
    expect(await screen.findByRole("heading", { name: "Booking AP-B-0007 · Plot 12" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /AP-B-0007/, pressed: true })).toBeInTheDocument();
  });

  it("fills the overdue amount, collects it, and shows the receipt", async () => {
    const user = userEvent.setup();
    const api = renderCollect(handlersWith({ "payments.collect": () => collected() }), IDS.booking);

    await user.click(await screen.findByRole("button", { name: "Overdue ₹62,500" }));
    expect(screen.getByLabelText(/^Amount/)).toHaveValue("62,500");
    await user.click(screen.getByRole("button", { name: "Next due ₹31,250" }));
    expect(screen.getByLabelText(/^Amount/)).toHaveValue("31,250");
    await user.click(screen.getByRole("button", { name: "Collect and print receipt" }));

    expect(await screen.findByRole("heading", { name: "Payment collected" })).toBeInTheDocument();
    expect(api.inputsOf("payments.collect")).toEqual([
      { siteId: SITE, bookingId: IDS.booking, clientRef: expect.any(String), amountPaise: rupees(31_250) },
    ]);
  });

  it("shows the new balance on amount_above_balance, keeps the typed amount, and retries with the same clientRef", async () => {
    const user = userEvent.setup();
    let calls = 0;
    const api = renderCollect(
      handlersWith({
        "payments.collect": () =>
          (calls += 1) === 1 ? { outcome: "amount_above_balance", balancePaise: rupees(40_000) } : collected(),
      }),
      IDS.booking,
    );

    const amount = await screen.findByLabelText(/^Amount/);
    await user.type(amount, "50000");
    await user.click(screen.getByRole("button", { name: "Collect and print receipt" }));
    expect(await screen.findByText("More than the balance. The balance is now ₹40,000.")).toBeInTheDocument();
    expect(amount).toHaveValue("50,000");

    await user.clear(amount);
    await user.type(amount, "40000");
    await user.click(screen.getByRole("button", { name: "Collect and print receipt" }));
    expect(await screen.findByRole("heading", { name: "Payment collected" })).toBeInTheDocument();
    const [first, second] = api.inputsOf("payments.collect") as { clientRef: string; amountPaise: bigint }[];
    expect(second!.clientRef).toBe(first!.clientRef);
    expect(second!.amountPaise).toBe(rupees(40_000));
  });

  it("keeps the receipt on screen when the payment completes the booking", async () => {
    const user = userEvent.setup();
    let paid = false;
    const api = renderCollect(
      handlersWith({
        "bookings.detail": () => (paid ? FULLY_PAID : DETAIL),
        "payments.collect": () => {
          paid = true;
          return collected("completed");
        },
      }),
      IDS.booking,
    );

    await user.type(await screen.findByLabelText(/^Amount/), "750000");
    await user.click(screen.getByRole("button", { name: "Collect and print receipt" }));
    expect(await screen.findByRole("heading", { name: "Payment collected" })).toBeInTheDocument();

    // The booking refetches as Fully paid; the receipt stays, ready to print.
    await waitFor(() => expect(api.inputsOf("bookings.detail").length).toBeGreaterThan(1));
    await waitFor(() => expect(screen.getAllByText("Fully paid").length).toBeGreaterThan(0));
    expect(screen.getByRole("heading", { name: "Payment collected" })).toBeInTheDocument();
    expect(screen.queryByText("This booking is Fully paid, so no payment can be collected.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Collect another payment" })).not.toBeInTheDocument();
  });
});
