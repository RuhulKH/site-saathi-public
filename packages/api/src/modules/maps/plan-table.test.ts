import { describe, expect, it } from "vitest";

import { parsePastedRows, readRowArea, readRowNumber } from "./plan-table";
import { MAX_PLAN_ROWS } from "./rules";

// Spec 0008, AC-16: typed and pasted plan table rows.

describe("readRowNumber and readRowArea", () => {
  it("keeps numbers the stored rule allows, trimmed", () => {
    expect(readRowNumber(" A-12 ")).toBe("A-12");
    expect(readRowNumber("#7")).toBeNull();
    expect(readRowNumber("")).toBeNull();
  });

  it("reads areas as positive square feet, empty as no area", () => {
    expect(readRowArea("504.00")).toBe(504);
    expect(readRowArea("1,250.5")).toBe(1250.5);
    expect(readRowArea("  ")).toBeNull();
    expect(["0", "-5", "5O4", "100000001", "1e3"].map(readRowArea)).toEqual([
      "invalid",
      "invalid",
      "invalid",
      "invalid",
      "invalid",
    ]);
  });

  // covers: AC-16 (areas are positive, at most 100,000,000 sq ft)
  it("takes the largest area allowed and a bare decimal", () => {
    expect(readRowArea("100,000,000")).toBe(100_000_000);
    expect(readRowArea(".5")).toBe(0.5);
  });

  it("takes a number up to 20 characters and refuses a longer one", () => {
    expect(readRowNumber("A".repeat(20))).toBe("A".repeat(20));
    expect(readRowNumber("A".repeat(21))).toBeNull();
  });
});

describe("parsePastedRows", () => {
  it("reads a number then an area per line, split by a tab, a comma, or spaces", () => {
    const pasted = "1\t752.00\n2, 504\n\n12 B 1,250.5\n7\nA-3   600\r\n";
    expect(parsePastedRows(pasted, 0)).toEqual({
      ok: true,
      rows: [
        { number: "1", areaSqft: 752 },
        { number: "2", areaSqft: 504 },
        { number: "12 B", areaSqft: 1250.5 },
        { number: "7", areaSqft: null },
        { number: "A-3", areaSqft: 600 },
      ],
    });
  });

  it("refuses the whole paste when any line does not read, naming the lines", () => {
    expect(parsePastedRows("PLOT NO.\tAREA\n1\t752\n2\t-4", 0)).toEqual({ ok: false, problem: "lines", lines: [1, 3] });
    expect(parsePastedRows(" \n\n", 0)).toEqual({ ok: false, problem: "empty" });
  });

  it("refuses rows past the table's cap", () => {
    expect(parsePastedRows("1\t500\n2\t500", MAX_PLAN_ROWS - 1)).toEqual({ ok: false, problem: "too_many", room: 1 });
  });

  it("fills the table exactly to its cap, and says there is no room once it is full", () => {
    expect(parsePastedRows("1\t500\n2\t500", MAX_PLAN_ROWS - 2)).toMatchObject({ ok: true });
    expect(parsePastedRows("1\t500", MAX_PLAN_ROWS)).toEqual({ ok: false, problem: "too_many", room: 0 });
  });

  it("splits at the first comma when the last space does not give a number and an area", () => {
    expect(parsePastedRows("45,1,250\n12 B, 600", 0)).toEqual({
      ok: true,
      rows: [
        { number: "45", areaSqft: 1250 },
        { number: "12 B", areaSqft: 600 },
      ],
    });
  });

  it("names bad lines by their place in the paste, blank lines counted", () => {
    expect(parsePastedRows("1\t500\n\n2\tabc", 0)).toEqual({ ok: false, problem: "lines", lines: [3] });
  });
});
