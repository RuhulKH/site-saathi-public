import { describe, expect, it, vi } from "vitest";

vi.mock("./services", () => ({}));
vi.mock("./env.server", () => ({ ENV: {} }));

const { firstForwardedFor } = await import("./context");

// Spec 0018, AC-18: the public launch page counts reads per client address, the first one Caddy forwards.
describe("firstForwardedFor", () => {
  it("takes the first address Caddy forwarded, trimmed, and null when there is none", () => {
    expect(firstForwardedFor("203.0.113.9, 10.0.0.2")).toBe("203.0.113.9");
    expect(firstForwardedFor(" 2001:db8::1 ")).toBe("2001:db8::1");
    expect(firstForwardedFor(undefined)).toBeNull();
    expect(firstForwardedFor("")).toBeNull();
    expect(firstForwardedFor("x".repeat(100))).toHaveLength(64);
  });
});
