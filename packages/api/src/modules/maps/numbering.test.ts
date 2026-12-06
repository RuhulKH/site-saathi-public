import { describe, expect, it } from "vitest";

import { rectangle } from "./geometry";
import { naturalCompare, normalizeNumber, numberGaps, parseRange, pickRow, rangesOf } from "./numbering";

describe("rangesOf (spec 0008, AC-8)", () => {
  it("writes runs of consecutive numbers per prefix as ranges parseRange reads", () => {
    const ranges = rangesOf(["3", "1", "2", "7", "A-2", "A-1", "a-3", "001", "Gate"]);
    expect(ranges).toEqual(["1 to 3", "7 to 7", "A-1 to a-3"]);
    expect(ranges.every((range) => parseRange(range).ok)).toBe(true);
  });

  it("is empty for no numbers", () => {
    expect(rangesOf([])).toEqual([]);
  });
});

// Spec 0007's number rules (AC-9, AC-12, AC-13): ranges, the auto number strip, natural order, gaps.

describe("normalizeNumber and naturalCompare", () => {
  it("treats case, inner spaces, and leading zeros as one number", () => {
    expect(new Set(["A-12", "a-12", "A -12"].map(normalizeNumber)).size).toBe(1);
    expect(normalizeNumber("001")).toBe(normalizeNumber("1"));
  });

  it("orders 2 before 10, A-2 before A-10 before B-1, and digits before letters", () => {
    expect(["B-1", "10", "A-10", "A-2", "2", "45"].toSorted(naturalCompare)).toEqual([
      "2",
      "10",
      "45",
      "A-2",
      "A-10",
      "B-1",
    ]);
  });
});

describe("parseRange (AC-9)", () => {
  it("reads ascending and descending ranges, keeps the prefix as typed and the start's padding", () => {
    expect(parseRange("95 to 110")).toEqual({
      ok: true,
      numbers: Array.from({ length: 16 }, (_, index) => String(95 + index)),
    });
    expect(parseRange("110 TO 95")).toMatchObject({ ok: true, numbers: expect.arrayContaining(["110", "95"]) });
    const descending = parseRange("110 to 95");
    expect(descending.ok && descending.numbers.slice(0, 2)).toEqual(["110", "109"]);
    const prefixed = parseRange("A-1 to a-20");
    expect(prefixed.ok && [prefixed.numbers.length, prefixed.numbers[0], prefixed.numbers[19]]).toEqual([
      20,
      "A-1",
      "A-20",
    ]);
    const padded = parseRange("001 to 010");
    expect(padded.ok && [padded.numbers[0], padded.numbers[9]]).toEqual(["001", "010"]);
  });

  it("refuses two prefixes, a missing end, and more numbers than a map holds", () => {
    expect(parseRange("A-1 to B-5")).toEqual({ ok: false, problem: "prefix" });
    expect(parseRange("1-10")).toEqual({ ok: false, problem: "format" });
    expect(parseRange("1 to 5000")).toEqual({ ok: false, problem: "too_many" });
  });
});

describe("pickRow (AC-9)", () => {
  const row = Array.from({ length: 6 }, (_, index) => ({
    id: `p${index}`,
    points: rectangle([index * 12, 0], [index * 12 + 12, 40]),
  }));
  const below = { id: "below", points: rectangle([24, 40], [36, 80]) };

  it("picks the plots in the strip between the two clicked plots, in order from the first", () => {
    expect(pickRow([below, ...row].reverse(), "p0", "p5")).toEqual(["p0", "p1", "p2", "p3", "p4", "p5"]);
    expect(pickRow([...row, below], "p5", "p1")).toEqual(["p5", "p4", "p3", "p2", "p1"]);
  });

  it("picks the one plot when the first is also the last, and nothing for unknown ids", () => {
    expect(pickRow(row, "p2", "p2")).toEqual(["p2"]);
    expect(pickRow(row, "p2", "nope")).toEqual([]);
  });
});

describe("numberGaps (AC-12)", () => {
  it("names the gaps of a prefix no range covers", () => {
    expect(numberGaps(["1", "2", "4", "7"], [])).toEqual([
      { prefix: "", kind: "missing", numbers: ["3", "5", "6"], count: 3 },
    ]);
  });

  it("names a range's absent numbers and the map's numbers outside it", () => {
    expect(numberGaps(["A-1", "A-9"], ["A-1 to A-4"])).toEqual([
      { prefix: "A-", kind: "missing", numbers: ["A-2", "A-3", "A-4"], count: 3 },
      { prefix: "A-", kind: "outside", numbers: ["A-9"], count: 1 },
    ]);
  });

  it("names the first 12 and counts the rest of a large gap", () => {
    const [gap] = numberGaps(["1", "10000"], []);
    expect(gap).toMatchObject({ count: 9998, numbers: expect.arrayContaining(["2", "13"]) });
    expect(gap!.numbers).toHaveLength(12);
  });
});
