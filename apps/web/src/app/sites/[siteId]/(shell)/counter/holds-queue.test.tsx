import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { HOLD_EXPIRES_AT, HOLDS_NOW, IDS } from "@/test/bookings";
import { fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { HoldsQueue } from "./holds-queue";

const hold = (id: string, plotNumber: string, name: string, mobile: string) => ({
  id,
  createdAt: new Date("2026-11-03T05:30:00.000Z"),
  expiresAt: HOLD_EXPIRES_AT,
  plot: { id: `${id}-plot`, number: plotNumber },
  customer: { id: `${id}-customer`, name, mobile },
  heldBy: { id: "u1", name },
  heldByCustomer: true,
  token: null,
});

const ASHA = hold(IDS.hold, "12", "Asha Patel", "9876543210");
const RAVI = hold(IDS.otherHold, "7", "Ravi Kumar", "9000000001");

type ListInput = { q?: string; cursor?: unknown };

function renderQueue(listActive: Handler) {
  const api = fakeApi({ "holds.listActive": listActive });
  const onSelect = vi.fn();
  renderWithApi(<HoldsQueue siteId={IDS.site} selectedId={IDS.hold} onSelect={onSelect} />, api.link);
  return { onSelect, lists: () => api.inputsOf("holds.listActive") as ListInput[] };
}

describe("HoldsQueue (spec 0005, AC-18)", () => {
  it("lists each held plot with its buyer, marks the open one, and opens the one staff choose", async () => {
    const user = userEvent.setup();
    const { onSelect } = renderQueue(() => ({ holds: [ASHA, RAVI], nextCursor: null, now: HOLDS_NOW }));

    const asha = await screen.findByRole("button", { name: /Asha Patel/ });
    expect(asha).toHaveTextContent("98765 43210");
    expect(asha).toHaveTextContent("Plot 12");
    expect(asha).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("2 holds")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Ravi Kumar/ }));

    expect(onSelect).toHaveBeenCalledWith(RAVI);
  });

  // Spec 0014: a hold from an approved request says the plot came from Reserved, and goes back there on release.
  it("marks a hold that came from a set aside plot", async () => {
    renderQueue(() => ({ holds: [{ ...ASHA, restoreStatus: "reserved" }, RAVI], nextCursor: null, now: HOLDS_NOW }));

    expect(await screen.findByRole("button", { name: /Asha Patel/ })).toHaveTextContent("From Reserved");
    expect(screen.getByRole("button", { name: /Ravi Kumar/ })).not.toHaveTextContent("From");
  });

  it("searches with what staff type, trimmed, once they pause", async () => {
    const user = userEvent.setup();
    const { lists } = renderQueue((input: ListInput) => ({
      holds: input.q ? [RAVI] : [ASHA, RAVI],
      nextCursor: null,
      now: HOLDS_NOW,
    }));
    await screen.findByRole("button", { name: /Asha Patel/ });

    await user.type(screen.getByRole("searchbox", { name: "Search held plots" }), " 90000 ");

    await vi.waitFor(() => expect(screen.queryByRole("button", { name: /Asha Patel/ })).not.toBeInTheDocument());
    expect(lists()[0]?.q).toBeUndefined();
    expect(lists().at(-1)?.q).toBe("90000");
  });

  it("says when no plot is held, and when no held plot matches the search", async () => {
    const user = userEvent.setup();
    renderQueue(() => ({ holds: [], nextCursor: null, now: HOLDS_NOW }));

    expect(await screen.findByRole("heading", { name: "No plots are held right now" })).toBeInTheDocument();
    await user.type(screen.getByRole("searchbox", { name: "Search held plots" }), "zz");

    expect(await screen.findByRole("heading", { name: "No held plot matches" })).toBeInTheDocument();
  });

  it("loads the next page on Load more, after the last row's cursor", async () => {
    const user = userEvent.setup();
    const cursor = { createdAt: ASHA.createdAt, id: ASHA.id };
    const { lists } = renderQueue((input: ListInput) =>
      input.cursor
        ? { holds: [RAVI], nextCursor: null, now: HOLDS_NOW }
        : { holds: [ASHA], nextCursor: cursor, now: HOLDS_NOW },
    );

    await user.click(await screen.findByRole("button", { name: "Load more" }));

    expect(await screen.findByRole("button", { name: /Ravi Kumar/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Asha Patel/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
    expect(lists().at(-1)?.cursor).toEqual(cursor);
  });

  it("shows the count as a floor while more held plots wait behind Load more", async () => {
    const user = userEvent.setup();
    const cursor = { createdAt: ASHA.createdAt, id: ASHA.id };
    renderQueue((input: ListInput) =>
      input.cursor
        ? { holds: [RAVI], nextCursor: null, now: HOLDS_NOW }
        : { holds: [ASHA], nextCursor: cursor, now: HOLDS_NOW },
    );

    expect(await screen.findByText("1+ holds")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Load more" }));

    expect(await screen.findByText("2 holds")).toBeInTheDocument();
  });

  it("offers Try again when the list does not load, and shows it once it does", async () => {
    const user = userEvent.setup();
    const listActive = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockReturnValue({ holds: [ASHA], nextCursor: null, now: HOLDS_NOW });
    renderQueue(listActive);

    expect(
      await screen.findByText("The held plots did not load. Check your connection and try again."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("button", { name: /Asha Patel/ })).toBeInTheDocument();
  });
});

describe("HoldsQueue time left (spec 0016, AC-13)", () => {
  it("shows each hold's time left on the server's clock, and Expiring soon in words near the end", async () => {
    const soon = { ...RAVI, expiresAt: new Date(HOLDS_NOW.getTime() + 9.5 * 60_000) };
    renderQueue(() => ({ holds: [ASHA, soon], nextCursor: null, now: HOLDS_NOW }));

    expect(await screen.findByRole("button", { name: /Asha Patel/ })).toHaveTextContent("1 h 50 min left");
    const ravi = screen.getByRole("button", { name: /Ravi Kumar/ });
    expect(ravi).toHaveTextContent("10 min left");
    expect(ravi).toHaveTextContent("Expiring soon");
  });
});

describe("HoldsQueue sort (spec 0016, AC-13)", () => {
  it("asks for the soonest deadline first when staff choose Ending soonest", async () => {
    const user = userEvent.setup();
    const { lists } = renderQueue(() => ({ holds: [ASHA, RAVI], nextCursor: null, now: HOLDS_NOW }));

    await user.click(await screen.findByRole("button", { name: "Ending soonest" }));

    await vi.waitFor(() => expect(lists().at(-1)).toMatchObject({ sort: "ending" }));
  });
});
