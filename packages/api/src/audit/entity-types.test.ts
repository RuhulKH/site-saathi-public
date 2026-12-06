import { describe, expect, it } from "vitest";

import { isHistoryEntityType } from "./entity-types";

// The records with a History page (spec 0006): the page answers not found for anything else (AC-10).

describe("isHistoryEntityType (AC-9, AC-10)", () => {
  it.each(["plot", "booking", "payment", "site"])("accepts %s", (type) => {
    expect(isHistoryEntityType(type)).toBe(true);
  });

  it.each([
    ["a table with no History page yet", "hold"],
    ["another case", "Plot"],
    ["an empty segment", ""],
    ["a name on Object's prototype", "constructor"],
    ["a non string", 1],
    ["nothing", undefined],
  ])("refuses %s", (_name, value) => {
    expect(isHistoryEntityType(value)).toBe(false);
  });
});
