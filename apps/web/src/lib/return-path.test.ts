import { describe, expect, it } from "vitest";

import { safeReturnPath } from "./return-path";

// Spec 0018, AC-7: a sign in returns to the register form, and the parameter is never an open redirect.
describe("safeReturnPath", () => {
  it("keeps a relative path under /launch/ or /sites/", () => {
    expect(safeReturnPath("/launch/aladdin-park/register")).toBe("/launch/aladdin-park/register");
    expect(safeReturnPath("/sites/0193c9a2-7e4b-7000-8000-0000000000a1/registration")).toBe(
      "/sites/0193c9a2-7e4b-7000-8000-0000000000a1/registration",
    );
  });

  it("drops anything else: other paths, other hosts, schemes, backslashes, and lists", () => {
    for (const value of [
      undefined,
      null,
      "",
      "/",
      "/dashboard",
      "https://evil.example/launch/x",
      "//evil.example/launch/x",
      "/launch//evil.example",
      "/launch/x\\@evil.example",
      "javascript:alert(1)",
      "/launch/x\nLocation: https://evil.example",
    ]) {
      expect(safeReturnPath(value), String(value)).toBeNull();
    }
    expect(safeReturnPath(["/launch/a/register", "/launch/b/register"])).toBeNull();
  });
});
