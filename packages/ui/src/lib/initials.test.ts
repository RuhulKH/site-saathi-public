import { describe, expect, it } from "vitest";

import { initials } from "./initials";

describe("initials", () => {
  it("takes the first letter of the first two words", () => {
    expect(initials("Asha Verma")).toBe("AV");
  });

  it("gives one letter for a one word name", () => {
    expect(initials("Kavya")).toBe("K");
  });

  it("ignores words after the second and extra spaces", () => {
    expect(initials("  asha   verma  kumar ")).toBe("AV");
  });

  it("uppercases lowercase names", () => {
    expect(initials("ravi kumar")).toBe("RK");
  });

  it("works with Devanagari names", () => {
    expect(initials("अनिल शर्मा")).toBe("अश");
  });

  it("keeps a vowel sign with its letter, as one grapheme", () => {
    expect(initials("किरण")).toBe("कि");
    expect(initials("કાવ્યા પટેલ")).toBe("કાપ");
  });

  it("returns an empty string for an empty or missing name, so the caller shows an icon", () => {
    expect(initials("")).toBe("");
    expect(initials("   ")).toBe("");
    expect(initials(null)).toBe("");
    expect(initials(undefined)).toBe("");
  });
});
