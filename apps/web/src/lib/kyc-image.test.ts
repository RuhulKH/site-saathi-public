import { describe, expect, it } from "vitest";

import { shrunkSize } from "./kyc-image";

describe("shrunkSize (spec 0017, AC-5)", () => {
  it("shrinks the longest side to 2000 px, keeping the shape", () => {
    expect(shrunkSize(4000, 3000)).toEqual({ width: 2000, height: 1500 });
    expect(shrunkSize(3000, 4032)).toEqual({ width: 1488, height: 2000 });
  });

  it("never enlarges a small photo", () => {
    expect(shrunkSize(1200, 800)).toEqual({ width: 1200, height: 800 });
    expect(shrunkSize(2000, 2000)).toEqual({ width: 2000, height: 2000 });
  });
});
