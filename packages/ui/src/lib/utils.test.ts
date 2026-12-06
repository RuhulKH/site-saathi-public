import { describe, expect, it } from "vitest";

import { cn } from "./utils";

describe("cn", () => {
  it("keeps the amount font size next to a text color", () => {
    expect(cn("text-heading", "text-amount")).toBe("text-heading text-amount");
  });

  it("lets the amount font size replace another font size", () => {
    expect(cn("text-sm", "text-amount")).toBe("text-amount");
  });

  it("merges the 48px hit size like any other spacing value", () => {
    expect(cn("h-12", "h-hit")).toBe("h-hit");
    expect(cn("min-h-hit", "min-h-16")).toBe("min-h-16");
  });

  it("drops falsy values", () => {
    expect(cn("flex", false, undefined, null, "gap-2")).toBe("flex gap-2");
  });
});
