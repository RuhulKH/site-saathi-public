import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HOLD_EXPIRES_AT, HOLDS_NOW, IDS, tokenReceipt } from "@/test/bookings";
import { FakeEventSource, fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { CounterScreen } from "./counter-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const SITE = IDS.site;
const PLOT = IDS.plot;

/** Plot 1 of one site, Available; the queue answers with `holds`. */
function counterHandlers(others: Record<string, Handler> = {}, holds: unknown[] = []): Record<string, Handler> {
  return {
    "plots.list": () => ({
      plots: [{ id: PLOT, number: "1", sortOrder: 1, widthFt: 12, depthFt: 40, areaSqft: 480, facing: null }],
    }),
    "plots.statusSnapshot": () => ({ plots: [{ id: PLOT, status: "available", statusVersion: 0 }], at: new Date() }),
    "holds.listActive": () => ({ holds, nextCursor: null, now: HOLDS_NOW }),
    "allocations.list": () => ({ allocations: [] }),
    ...others,
  };
}

function renderCounter(handlers: Record<string, Handler>, initialHoldId?: string) {
  const api = fakeApi(handlers);
  renderWithApi(
    <CounterScreen
      siteId={SITE}
      siteName="Aladdin Park"
      canRelease
      canDiscount={false}
      canViewHistory={false}
      canCollect={false}
      initialHoldId={initialHoldId}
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

describe("CounterScreen walk in (spec 0005, AC-4, AC-18)", () => {
  it("starts a fresh walk in when staff press Walk in buyer again after a lost hold", async () => {
    const user = userEvent.setup();
    // Every walk in hold of plot 1 loses its race.
    renderCounter(
      counterHandlers({
        "customers.lookupByMobile": () => null,
        "holds.createForBuyer": () => ({ outcome: "just_taken", plotNumber: "1" }),
      }),
    );

    await user.click((await screen.findAllByRole("button", { name: "Walk in buyer" }))[0]!);
    await user.type(await screen.findByLabelText(/^Plot number/), "1");
    await screen.findByText("Plot 1", { selector: "span" });
    await user.type(screen.getByLabelText(/^Mobile/), "9000000001");
    await user.type(screen.getByLabelText(/^Buyer name/), "First Buyer");
    await user.click(screen.getByRole("button", { name: "Hold for this buyer" }));
    expect(await screen.findByText("Plot 1 was just taken")).toBeInTheDocument();

    await user.click(screen.getAllByRole("button", { name: "Walk in buyer" })[0]!);

    await waitFor(() => expect(screen.queryByText("Plot 1 was just taken")).not.toBeInTheDocument());
    expect(screen.getByLabelText(/^Plot number/)).toHaveValue("");
    expect(screen.getByLabelText(/^Buyer name/)).toHaveValue("");
  });
});

describe("CounterScreen opened at a hold (spec 0005, AC-18)", () => {
  const HELD = {
    id: IDS.hold,
    createdAt: new Date("2026-11-03T05:30:00.000Z"),
    expiresAt: HOLD_EXPIRES_AT,
    plot: { id: PLOT, number: "1" },
    customer: { id: "c1", name: "Asha Patel", mobile: "9876543210" },
    heldBy: { id: "u1", name: "Asha Patel" },
    heldByCustomer: true,
  };

  it("opens the hold named in the link with its cash entry, focused on the hold", async () => {
    renderCounter(counterHandlers({}, [HELD]), IDS.hold);

    const heading = await screen.findByRole("heading", { name: "Plot 1 · Asha Patel" });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByRole("form", { name: "Cash entry" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Asha Patel/, pressed: true })).toBeInTheDocument();
  });

  it("opens a hold past the queue's first page by its id, and keeps it while the queue refreshes", async () => {
    const newer = {
      ...HELD,
      id: IDS.otherHold,
      plot: { id: IDS.otherPlot, number: "2" },
      customer: { ...HELD.customer, name: "Ravi Kumar" },
    };
    const api = renderCounter(
      counterHandlers({
        // The first page holds only a newer hold; the linked one is found by its id.
        "holds.listActive": (input: { holdId?: string }) =>
          input.holdId === IDS.hold
            ? { holds: [HELD], nextCursor: null, now: HOLDS_NOW }
            : { holds: [newer], nextCursor: { createdAt: newer.createdAt, id: newer.id }, now: HOLDS_NOW },
      }),
      IDS.hold,
    );

    expect(await screen.findByRole("heading", { name: "Plot 1 · Asha Patel" })).toBeInTheDocument();
    expect(screen.getByRole("form", { name: "Cash entry" })).toBeInTheDocument();
    const lookups = () => api.inputsOf("holds.listActive").filter((input) => (input as { holdId?: string }).holdId);
    expect(lookups()).toEqual([{ siteId: SITE, holdId: IDS.hold }]);

    // A live event refetches the queue and the hold's own lookup (spec 0016: its deadline, token, and extensions as
    // they are now), and the hold chosen stays on screen.
    FakeEventSource.instances.at(-1)!.plotStatus({ siteId: SITE, plotId: PLOT, status: "held", statusVersion: 1 });
    await waitFor(() => expect(lookups().length).toBeGreaterThan(1));
    expect(screen.getByRole("heading", { name: "Plot 1 · Asha Patel" })).toBeInTheDocument();
  });

  it("says the hold is gone when it is no longer in the queue, and offers no cash entry", async () => {
    renderCounter(counterHandlers(), IDS.hold);

    expect(
      await screen.findByText(
        "This hold is no longer in the queue. It may have been booked or released at another counter.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "Cash entry" })).not.toBeInTheDocument();
  });
});

// Spec 0015, AC-11: a hold naming a broker shows them read only; one with none offers the plot's live brokers.
describe("CounterScreen broker credit on a hold (spec 0015)", () => {
  const held = (broker: { id: string; name: string } | null) => ({
    id: IDS.hold,
    createdAt: new Date("2026-11-03T05:30:00.000Z"),
    expiresAt: HOLD_EXPIRES_AT,
    plot: { id: PLOT, number: "1" },
    customer: { id: "c1", name: "Asha Patel", mobile: "9876543210" },
    heldBy: { id: "u1", name: "Broker One" },
    heldByCustomer: false,
    restoreStatus: null,
    broker,
  });
  const onPlot = () => ({
    allocations: [{ plotId: PLOT, brokerId: "b1", brokerName: "Broker One", exclusive: true, expiresAt: null }],
  });

  it("shows the hold's broker read only, with no Broker field to change it", async () => {
    renderCounter(counterHandlers({ "allocations.list": onPlot }, [held({ id: "b1", name: "Broker One" })]), IDS.hold);

    await screen.findByRole("heading", { name: "Plot 1 · Asha Patel" });
    const label = screen.getByText("Broker", { selector: "dt" });
    expect(label.nextElementSibling).toHaveTextContent("Broker One");
    expect(screen.queryByRole("combobox", { name: "Broker" })).toBeNull();
  });

  it("offers the plot's live brokers on a hold that names none", async () => {
    const user = userEvent.setup();
    renderCounter(counterHandlers({ "allocations.list": onPlot }, [held(null)]), IDS.hold);

    await user.click(await screen.findByRole("combobox", { name: "Broker" }));
    expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
      "No broker",
      "Broker One",
    ]);
  });
});

// Spec 0016, AC-4: Take token on a hold with none, and the token line on one that has it.
describe("CounterScreen tokens on a hold (spec 0016, AC-4)", () => {
  const HOLD_ROW = {
    id: IDS.hold,
    createdAt: new Date("2026-11-03T05:30:00.000Z"),
    expiresAt: HOLD_EXPIRES_AT,
    plot: { id: PLOT, number: "1" },
    customer: { id: "c1", name: "Asha Patel", mobile: "9876543210" },
    heldBy: { id: "u1", name: "Asha Patel" },
    heldByCustomer: true,
    restoreStatus: null,
    broker: null,
    token: null as { paymentId: string; amountPaise: bigint; receiptNumber: string } | null,
  };
  const RULES = { holdMinutes: 120, tokenHoldMinutes: 2880, tokenPaise: 11_000_00n, brokerHoldCap: 5 };

  function renderTokenCounter(others: Record<string, Handler>, row = HOLD_ROW) {
    const api = fakeApi(
      counterHandlers(
        {
          "sites.profile": () => ({ holdRules: RULES }),
          "bookings.search": () => ({ bookings: [] }),
          ...others,
        },
        [row],
      ),
    );
    renderWithApi(
      <CounterScreen
        siteId={SITE}
        siteName="Aladdin Park"
        canRelease
        canDiscount={false}
        canViewHistory={false}
        canCollect
        initialHoldId={IDS.hold}
      />,
      api.link,
    );
    return api;
  }

  it("takes the site's token with one clientRef and shows its receipt, then opens the hold again", async () => {
    const user = userEvent.setup();
    const api = renderTokenCounter({
      "holds.recordToken": () => ({
        outcome: "token_recorded",
        replayed: false,
        payment: { id: IDS.payment, receiptNumber: "AP/2026-27/00012" },
        expiresAt: new Date("2026-12-01T06:30:00.000Z"),
        receipt: tokenReceipt(),
      }),
    });

    await user.click(await screen.findByRole("button", { name: "Take ₹11,000 token" }));

    expect(await screen.findByRole("heading", { name: "Token taken for plot 12" })).toBeInTheDocument();
    expect(screen.getByText("Plot held until")).toBeInTheDocument();
    expect(screen.queryByText("Booking no.")).not.toBeInTheDocument();
    expect(api.inputsOf("holds.recordToken")).toEqual([
      { siteId: SITE, holdId: IDS.hold, clientRef: expect.stringMatching(/^[0-9a-f-]{36}$/) },
    ]);
    await user.click(screen.getByRole("button", { name: "Open the hold" }));
    expect(await screen.findByRole("heading", { name: "Plot 1 · Asha Patel" })).toBeInTheDocument();
  });

  it("shows the token line with its receipt to reprint, and offers no Take token", async () => {
    renderTokenCounter(
      {},
      {
        ...HOLD_ROW,
        token: { paymentId: IDS.payment, amountPaise: 11_000_00n, receiptNumber: "AP/2026-27/00012" },
      },
    );

    expect(await screen.findByText("₹11,000 · AP/2026-27/00012")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Reprint token receipt" })).toHaveAttribute(
      "href",
      `/sites/${SITE}/receipts/${IDS.payment}`,
    );
    expect(screen.queryByRole("button", { name: /Take .* token/ })).not.toBeInTheDocument();
  });

  it("says why no token was taken when the hold ended meanwhile", async () => {
    const user = userEvent.setup();
    renderTokenCounter({ "holds.recordToken": () => ({ outcome: "hold_not_active", plotNumber: "1" }) });

    await user.click(await screen.findByRole("button", { name: "Take ₹11,000 token" }));

    expect(await screen.findByText("The hold on plot 1 has ended, so no token was taken.")).toBeInTheDocument();
  });
});

// Spec 0016, AC-6, AC-13: the hold view's deadline, Extend for builder admins, and the extensions.
describe("CounterScreen hold deadline and Extend (spec 0016, AC-6)", () => {
  const ROW = {
    id: IDS.hold,
    createdAt: new Date("2026-11-03T05:30:00.000Z"),
    expiresAt: HOLD_EXPIRES_AT,
    plot: { id: PLOT, number: "1" },
    customer: { id: "c1", name: "Asha Patel", mobile: "9876543210" },
    heldBy: { id: "u1", name: "Asha Patel" },
    heldByCustomer: true,
    restoreStatus: null,
    broker: null,
    token: null,
    extensions: [
      {
        fromExpiresAt: new Date("2026-11-03T06:00:00.000Z"),
        toExpiresAt: HOLD_EXPIRES_AT,
        note: "Buyer stuck in traffic",
        by: { id: "a1", name: "Admin Ann" },
        at: new Date("2026-11-03T05:45:00.000Z"),
      },
    ],
  };

  function renderAdminCounter(extend: Handler = () => ({ outcome: "extended", expiresAt: new Date() })) {
    const api = fakeApi(
      counterHandlers(
        {
          "sites.profile": () => ({
            holdRules: { holdMinutes: 120, tokenHoldMinutes: 2880, tokenPaise: null, brokerHoldCap: 5 },
          }),
          "refunds.listDue": () => ({ refunds: [], nextCursor: null, total: 0 }),
          "holds.extend": extend,
        },
        [ROW],
      ),
    );
    renderWithApi(
      <CounterScreen
        siteId={SITE}
        siteName="Aladdin Park"
        canRelease
        canDiscount={false}
        canViewHistory={false}
        canCollect
        canExtend
        initialHoldId={IDS.hold}
      />,
      api.link,
    );
    return api;
  }

  it("shows when the hold ends in India time, the time left, and every extension with its note", async () => {
    renderAdminCounter();

    const deadline = (await screen.findByRole("heading", { name: "Held until 3 Nov 2026, 1:00 PM" })).closest(
      "section",
    )!;
    expect(deadline).toHaveTextContent("1 h 50 min left");
    expect(deadline).toHaveTextContent("3 Nov 2026, 11:30 AM to 3 Nov 2026, 1:00 PM");
    expect(deadline).toHaveTextContent("Admin Ann");
    expect(deadline).toHaveTextContent("Buyer stuck in traffic");
  });

  it("extends to a later India time with a note", async () => {
    const user = userEvent.setup();
    const api = renderAdminCounter();

    await user.click(await screen.findByRole("button", { name: "Extend the hold on plot 1" }));
    const dialog = await screen.findByRole("dialog", { name: "Extend the hold on plot 1" });
    const time = within(dialog).getByLabelText("Time");
    await user.clear(time);
    await user.type(time, "14:00");
    await user.type(within(dialog).getByLabelText(/^Note/), "Buyer arranging the cash");
    await user.click(within(dialog).getByRole("button", { name: "Extend hold" }));

    await waitFor(() => expect(api.inputsOf("holds.extend")).toHaveLength(1));
    expect(api.inputsOf("holds.extend")[0]).toEqual({
      siteId: SITE,
      holdId: IDS.hold,
      expiresAt: new Date("2026-11-03T08:30:00.000Z"),
      note: "Buyer arranging the cash",
    });
  });

  it("asks for a time after the current deadline and a note, sending nothing", async () => {
    const user = userEvent.setup();
    const api = renderAdminCounter();

    await user.click(await screen.findByRole("button", { name: "Extend the hold on plot 1" }));
    const dialog = await screen.findByRole("dialog", { name: "Extend the hold on plot 1" });
    await user.click(within(dialog).getByRole("button", { name: "Extend hold" }));

    expect(
      await within(dialog).findByText("Choose a time after the current deadline, 3 Nov 2026, 1:00 PM."),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("Write why the hold is extended.")).toBeInTheDocument();
    expect(api.inputsOf("holds.extend")).toEqual([]);
  });
});
