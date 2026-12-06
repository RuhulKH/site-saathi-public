import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { fakeApi, renderWithApi } from "@/test/trpc";

import type { BoardTile } from "./board-filters";
import { liveBookingOf, PlotSalePrice } from "./plot-sale-price";

const TILE: BoardTile = {
  id: IDS.plot,
  number: "12",
  sortOrder: 12,
  widthFt: 12,
  depthFt: 40,
  areaSqft: 480,
  facing: "e",
  isCorner: true,
  roadWidthM: null,
  gardenFacing: false,
  mainRoad: false,
  tags: [],
  status: "booked",
  statusVersion: 2,
};

/** Plot 12's booking: ₹18,00,000 list price, a ₹50,000 discount, sold at ₹17,50,000. */
function bookingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: IDS.booking,
    number: "AP-B-0001",
    status: "active",
    bookedAt: new Date("2026-11-24T05:30:00Z"),
    plot: { id: IDS.plot, number: "12" },
    customer: { id: "c1", name: "Asha Patel", mobile: "9876543210" },
    bookingAmount: { paymentId: IDS.payment, amountPaise: 10_000_000n, receiptNumber: "AP/2026-27/00001" },
    listPricePaise: 1_800_000_00n,
    discountPaise: 50_000_00n,
    totalPaise: 1_750_000_00n,
    lines: [
      { group: "base", basis: "per_sqft", ratePaisePerSqft: 350_000n, amountPaise: 1_680_000_00n },
      { group: "premium", when: "corner", basis: "per_sqft", ratePaisePerSqft: 25_000n, amountPaise: 120_000_00n },
    ],
    discountReason: "Paid in full on launch day",
    ...overrides,
  };
}

function renderSale(rows: unknown[], { tile = TILE, enabled = true } = {}) {
  const api = fakeApi({ "bookings.list": () => ({ bookings: rows, nextCursor: null }) });
  renderWithApi(<PlotSalePrice siteId={IDS.site} tile={tile} enabled={enabled} />, api.link);
  return api;
}

/** The Sale price section once its booking has loaded. */
async function loadedSale() {
  const section = await screen.findByRole("region", { name: "Sale price" });
  await within(section).findAllByRole("term");
  return section;
}

const rowsOf = (section: HTMLElement) =>
  within(section)
    .getAllByRole("term")
    .map((term) => [term.textContent, term.nextElementSibling?.textContent]);

describe("PlotSalePrice (spec 0010, AC-11)", () => {
  it("shows the frozen lines, the list price, the discount with its reason, and the total it was sold at", async () => {
    const api = renderSale([bookingRow()]);

    const section = await loadedSale();
    expect(rowsOf(section)).toEqual([
      ["Base rate₹3,500 per sq.ft", "₹16,80,000"],
      ["Corneradds ₹250 per sq.ft", "₹1,20,000"],
      ["List price", "₹18,00,000"],
      ["DiscountPaid in full on launch day", "-₹50,000"],
      ["Total", "₹17,50,000"],
    ]);
    expect(api.inputsOf("bookings.list")).toEqual([{ siteId: IDS.site, plotId: IDS.plot, limit: 1 }]);
  });

  it("leaves the reason out when the server sends none (a buyer's own booking), and the discount when it is zero", async () => {
    renderSale([bookingRow({ discountReason: null })]);
    const section = await loadedSale();
    expect(within(section).getByText("Discount")).toBeInTheDocument();
    expect(within(section).queryByText("Paid in full on launch day")).not.toBeInTheDocument();
  });

  it("shows no Discount line for a sale without one", async () => {
    renderSale([bookingRow({ discountPaise: 0n, totalPaise: 1_800_000_00n, discountReason: null })]);
    const section = await loadedSale();
    expect(rowsOf(section).map(([name]) => name)).toEqual([
      "Base rate₹3,500 per sq.ft",
      "Corneradds ₹250 per sq.ft",
      "List price",
      "Total",
    ]);
  });

  it("shows only the total of a booking made before price lists", async () => {
    renderSale([bookingRow({ listPricePaise: null, discountPaise: 0n, totalPaise: 1_300_000_00n, lines: [] })]);

    const section = await loadedSale();
    expect(section).toHaveTextContent("Booked before price lists, so only the total was kept.");
    expect(rowsOf(section)).toEqual([["Total", "₹13,00,000"]]);
  });

  it("shows nothing when the caller may see no live booking of the plot (a plot another buyer booked)", async () => {
    const api = renderSale([]);

    await vi.waitFor(() => expect(api.inputsOf("bookings.list")).toHaveLength(1));
    await vi.waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
    expect(screen.queryByRole("region", { name: "Sale price" })).not.toBeInTheDocument();
  });

  it("asks nothing for a plot that is not Booked, or for a caller without booking.view", () => {
    const available = renderSale([bookingRow()], { tile: { ...TILE, status: "available" } });
    const noView = renderSale([bookingRow()], { enabled: false });
    expect(available.inputsOf("bookings.list")).toEqual([]);
    expect(noView.inputsOf("bookings.list")).toEqual([]);
    expect(screen.queryByRole("region", { name: "Sale price" })).not.toBeInTheDocument();
  });

  it("picks the live booking, never a cancelled one", () => {
    expect(liveBookingOf([{ status: "cancelled" }, { status: "completed" }])).toEqual({ status: "completed" });
    expect(liveBookingOf([{ status: "cancelled" }, { status: "transferred" }])).toBeNull();
  });
});
