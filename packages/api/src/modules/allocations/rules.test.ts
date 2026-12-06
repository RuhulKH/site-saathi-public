import { AllocationEndReason, PlotStatus } from "@site-saathi/db";
import { describe, expect, it } from "vitest";

import {
  ALLOCATABLE_STATUSES,
  ALLOCATION_END_REASONS,
  byBroker,
  fromIndiaDateTime,
  isExpiryTooSoon,
  isLive,
  parsePlotRanges,
  planAllocation,
  planRemoval,
  type AllocationPlot,
  type LiveAllocation,
} from "./rules";
import { allocateInput, removeInput } from "./schema";

const plot = (id: string, status = "available"): AllocationPlot => ({ id, number: id.toUpperCase(), status });

const row = (id: string, plotId: string, brokerId: string, fields: Partial<LiveAllocation> = {}): LiveAllocation => ({
  id,
  plotId,
  brokerId,
  exclusive: true,
  expiresAt: null,
  ...fields,
});

const NOW = new Date("2026-12-01T06:30:00.000Z");
const LATER = new Date("2026-12-05T12:30:00.000Z");

describe("allocation constants", () => {
  it("matches the database's end reasons and plot statuses", () => {
    expect([...ALLOCATION_END_REASONS].toSorted()).toEqual(Object.values(AllocationEndReason).toSorted());
    for (const status of ALLOCATABLE_STATUSES) expect(Object.values(PlotStatus)).toContain(status);
  });
});

describe("isLive and isExpiryTooSoon (AC-6)", () => {
  it("treats a row as live until its expiry, and never once ended", () => {
    expect(isLive({ expiresAt: null }, NOW)).toBe(true);
    expect(isLive({ expiresAt: new Date(NOW.getTime() + 1) }, NOW)).toBe(true);
    expect(isLive({ expiresAt: NOW }, NOW)).toBe(false);
    expect(isLive({ expiresAt: null, endedAt: NOW }, NOW)).toBe(false);
  });

  it("wants an expiry at least 15 minutes ahead", () => {
    expect(isExpiryTooSoon(new Date(NOW.getTime() + 15 * 60_000), NOW)).toBe(false);
    expect(isExpiryTooSoon(new Date(NOW.getTime() + 15 * 60_000 - 1), NOW)).toBe(true);
    expect(isExpiryTooSoon(new Date(NOW.getTime() - 60_000), NOW)).toBe(true);
  });
});

describe("fromIndiaDateTime", () => {
  it("reads the date and time as India time, whatever the zone", () => {
    expect(fromIndiaDateTime("2026-12-05", "18:00")).toEqual(new Date("2026-12-05T12:30:00.000Z"));
    // Just after midnight in India is still the day before in UTC.
    expect(fromIndiaDateTime("2026-12-05", "00:15")).toEqual(new Date("2026-12-04T18:45:00.000Z"));
  });

  it("refuses dates and times that do not exist", () => {
    for (const [date, time] of [
      ["2026-02-30", "10:00"],
      ["2026-13-01", "10:00"],
      ["2026-12-05", "24:00"],
      ["2026-12-05", "10:60"],
      ["", "10:00"],
      ["2026-12-05", ""],
      ["5/12/2026", "10:00"],
    ] as const) {
      expect(fromIndiaDateTime(date, time), `${date} ${time}`).toBeNull();
    }
  });
});

describe("planAllocation (AC-1 to AC-3)", () => {
  const target = { brokerId: "b", exclusive: true, expiresAt: null };

  it("adds the broker on eligible plots and skips the rest, by why, in the order given", () => {
    const plan = planAllocation(
      ["p3", "gone", "p1", "p2"],
      [plot("p1"), plot("p2", "booked"), plot("p3", "held")],
      [],
      target,
    );
    expect(plan.added).toEqual([
      { plotId: "p3", number: "P3" },
      { plotId: "p1", number: "P1" },
    ]);
    expect(plan.skipped).toEqual([
      { plotId: "gone", number: null, reason: "not_found", status: null },
      { plotId: "p2", number: "P2", reason: "not_eligible", status: "booked" },
    ]);
  });

  it("skips set aside plots, even ones the broker already has", () => {
    const plan = planAllocation(["p1"], [plot("p1", "reserved")], [row("r1", "p1", "b")], target);
    expect(plan.skipped).toEqual([{ plotId: "p1", number: "P1", reason: "not_eligible", status: "reserved" }]);
    expect(plan.unchanged).toEqual([]);
  });

  it("ends every other broker's row on an Exclusive save, shared or not", () => {
    const plan = planAllocation(
      ["p1", "p2"],
      [plot("p1"), plot("p2")],
      [row("r1", "p1", "a", { exclusive: false }), row("r2", "p1", "c", { exclusive: false }), row("r3", "p2", "a")],
      target,
    );
    expect(plan.added.map((add) => add.plotId)).toEqual(["p1", "p2"]);
    expect(plan.replaced).toEqual([
      { plotId: "p1", number: "P1", rowId: "r1", brokerId: "a" },
      { plotId: "p1", number: "P1", rowId: "r2", brokerId: "c" },
      { plotId: "p2", number: "P2", rowId: "r3", brokerId: "a" },
    ]);
    expect(plan.madeShared).toEqual([]);
  });

  it("turns another broker's exclusive row shared on a Shared save, and leaves sharing brokers be", () => {
    const shared = { ...target, exclusive: false };
    const plan = planAllocation(
      ["p1", "p2"],
      [plot("p1"), plot("p2")],
      [row("r1", "p1", "a"), row("r2", "p2", "a", { exclusive: false })],
      shared,
    );
    expect(plan.madeShared).toEqual([{ plotId: "p1", number: "P1", rowId: "r1", brokerId: "a" }]);
    expect(plan.replaced).toEqual([]);
    expect(plan.added.map((add) => add.plotId)).toEqual(["p1", "p2"]);
  });

  it("updates the broker's own row in place when the mode or expiry differs, else leaves it unchanged", () => {
    const plan = planAllocation(
      ["p1", "p2", "p3", "p4"],
      [plot("p1"), plot("p2"), plot("p3"), plot("p4")],
      [
        row("r1", "p1", "b"),
        row("r2", "p2", "b", { exclusive: false }),
        row("r3", "p3", "b", { expiresAt: LATER }),
        row("r4", "p4", "b", { expiresAt: new Date(LATER.getTime()) }),
      ],
      { ...target, expiresAt: new Date(LATER.getTime()) },
    );
    expect(plan.updated).toEqual([
      { plotId: "p1", number: "P1", rowId: "r1" },
      { plotId: "p2", number: "P2", rowId: "r2" },
    ]);
    expect(plan.unchanged).toEqual([
      { plotId: "p3", number: "P3" },
      { plotId: "p4", number: "P4" },
    ]);
    expect(plan.expiryCleared).toEqual([]);
  });

  it("clears an old expiry when the save names none, and says so (AC-3)", () => {
    const plan = planAllocation(["p1"], [plot("p1")], [row("r1", "p1", "b", { expiresAt: LATER })], target);
    expect(plan.updated).toEqual([{ plotId: "p1", number: "P1", rowId: "r1" }]);
    expect(plan.expiryCleared).toEqual([{ plotId: "p1", number: "P1" }]);
  });

  it("turning the broker's shared row exclusive ends the other sharing brokers' rows", () => {
    const plan = planAllocation(
      ["p1"],
      [plot("p1")],
      [row("r1", "p1", "b", { exclusive: false }), row("r2", "p1", "a", { exclusive: false })],
      target,
    );
    expect(plan.updated).toEqual([{ plotId: "p1", number: "P1", rowId: "r1" }]);
    expect(plan.replaced).toEqual([{ plotId: "p1", number: "P1", rowId: "r2", brokerId: "a" }]);
  });
});

describe("planRemoval (AC-4)", () => {
  const live = [
    row("r1", "p1", "a", { exclusive: false }),
    row("r2", "p1", "b", { exclusive: false }),
    row("r3", "p2", "a"),
  ];

  it("ends one broker's rows and names the picked plots they had none on", () => {
    const plan = planRemoval(["p1", "p2", "p3", "gone"], [plot("p1"), plot("p2"), plot("p3")], live, "a");
    expect(plan.ending).toEqual([
      { plotId: "p1", number: "P1", rowId: "r1", brokerId: "a" },
      { plotId: "p2", number: "P2", rowId: "r3", brokerId: "a" },
    ]);
    expect(plan.skipped).toEqual([
      { plotId: "p3", number: "P3", reason: "not_allocated" },
      { plotId: "gone", number: null, reason: "not_found" },
    ]);
  });

  it("ends every broker's rows with All brokers, booked plots included", () => {
    const plan = planRemoval(["p1", "p2"], [plot("p1"), plot("p2", "booked")], live, null);
    expect(plan.ending.map((end) => end.rowId)).toEqual(["r1", "r2", "r3"]);
    expect(byBroker(plan.ending)).toEqual([
      { brokerId: "a", plotNumbers: ["P1", "P2"] },
      { brokerId: "b", plotNumbers: ["P1"] },
    ]);
  });
});

describe("allocation inputs", () => {
  const id = "01a17293-46c8-7292-99f1-495712c09227";

  it("takes 1 to 2000 distinct plots", () => {
    expect(allocateInput.safeParse({ plotIds: [], brokerId: "b", exclusive: true }).success).toBe(false);
    expect(allocateInput.safeParse({ plotIds: [id, id], brokerId: "b", exclusive: true }).success).toBe(false);
    expect(allocateInput.safeParse({ plotIds: [id], brokerId: "b", exclusive: true }).success).toBe(true);
    expect(removeInput.safeParse({ plotIds: [id], brokerId: null }).success).toBe(true);
  });
});

describe("parsePlotRanges (AC-5)", () => {
  const plots = ["1", "2", "10", "10A", "11", "12", "A-1", "A-2", "A-12", "B-1"].map((number) => ({
    id: `id-${number}`,
    number,
  }));
  const ids = (...numbers: string[]) => numbers.map((number) => `id-${number}`);

  it("takes exact numbers and spans in natural order, so 10-12 includes 10A", () => {
    expect(parsePlotRanges("10-12", plots)).toEqual({ outcome: "picked", plotIds: ids("10", "10A", "11", "12") });
    expect(parsePlotRanges("2, 10A  1", plots)).toEqual({ outcome: "picked", plotIds: ids("2", "10A", "1") });
    expect(parsePlotRanges("12 - 10", plots)).toEqual({ outcome: "picked", plotIds: ids("10", "10A", "11", "12") });
  });

  it("reads a hyphenated plot number as that plot, and spans between them", () => {
    expect(parsePlotRanges("A-12", plots)).toEqual({ outcome: "picked", plotIds: ids("A-12") });
    expect(parsePlotRanges("a-1-A-12", plots)).toEqual({ outcome: "picked", plotIds: ids("A-1", "A-2", "A-12") });
  });

  it("matches numbers the way the editor links them, and counts each plot once", () => {
    expect(parsePlotRanges("001, 1, 1-2", plots)).toEqual({ outcome: "picked", plotIds: ids("1", "2") });
  });

  it("names unknown numbers and picks nothing from the entry", () => {
    expect(parsePlotRanges("1-2, 99, Z-4", plots)).toEqual({ outcome: "unknown", numbers: ["99", "Z-4"] });
    expect(parsePlotRanges("2-99", plots)).toEqual({ outcome: "unknown", numbers: ["2-99"] });
    expect(parsePlotRanges(" , ", plots)).toEqual({ outcome: "empty" });
  });
});
