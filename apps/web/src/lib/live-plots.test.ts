import type { PlotStatusEvent, SiteEvent } from "@site-saathi/api/lib/events";
import { describe, expect, it } from "vitest";

import { applyPlotEvent, mergeSnapshot, type StatusSnapshot } from "./live-plots";

const AT = new Date("2026-11-03T05:00:00.000Z");

function snapshot(plots: [string, StatusSnapshot["plots"][number]["status"], number][]): StatusSnapshot {
  return { plots: plots.map(([id, status, statusVersion]) => ({ id, status, statusVersion })), at: AT };
}

const event = (plotId: string, status: string, statusVersion: number): PlotStatusEvent => ({
  type: "plot.status",
  siteId: "site-1",
  plotId,
  status,
  statusVersion,
  at: AT.toISOString(),
});

// Spec 0005, AC-10: events and snapshots merge per plot, the higher statusVersion winning.
describe("mergeSnapshot", () => {
  it("takes the first snapshot as it is", () => {
    const next = snapshot([["p1", "available", 0]]);
    expect(mergeSnapshot(undefined, next)).toBe(next);
  });

  it("keeps a newer status the screen already applied from an event", () => {
    const current = snapshot([
      ["p1", "held", 3],
      ["p2", "available", 0],
    ]);
    const stale = snapshot([
      ["p1", "available", 2],
      ["p2", "booked", 4],
    ]);

    expect(mergeSnapshot(current, stale).plots).toEqual([
      { id: "p1", status: "held", statusVersion: 3 },
      { id: "p2", status: "booked", statusVersion: 4 },
    ]);
  });

  it("returns the same object when nothing changed, so screens do not render again", () => {
    const current = snapshot([["p1", "held", 3]]);
    expect(mergeSnapshot(current, snapshot([["p1", "held", 3]]))).toBe(current);
  });

  it("lets the snapshot decide which plots exist", () => {
    const current = snapshot([
      ["p1", "held", 3],
      ["gone", "available", 0],
    ]);
    expect(mergeSnapshot(current, snapshot([["p1", "held", 3]])).plots.map((plot) => plot.id)).toEqual(["p1"]);
  });
});

describe("applyPlotEvent", () => {
  it("applies a newer event to its plot only", () => {
    const current = snapshot([
      ["p1", "available", 0],
      ["p2", "available", 0],
    ]);
    expect(applyPlotEvent(current, event("p1", "held", 1))?.plots).toEqual([
      { id: "p1", status: "held", statusVersion: 1 },
      { id: "p2", status: "available", statusVersion: 0 },
    ]);
  });

  it("drops an event that is not newer, one for an unknown plot, and other event types", () => {
    const current = snapshot([["p1", "booked", 5]]);
    expect(applyPlotEvent(current, event("p1", "held", 4))).toBe(current);
    expect(applyPlotEvent(current, event("p1", "held", 5))).toBe(current);
    expect(applyPlotEvent(current, event("p9", "held", 9))).toBe(current);
    const published: SiteEvent = {
      type: "map.published",
      siteId: "site-1",
      layoutMapId: "m1",
      version: 2,
      at: "2026-11-10T05:00:00.000Z",
    };
    expect(applyPlotEvent(current, published)).toBe(current);
  });
});
