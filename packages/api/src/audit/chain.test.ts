import { describe, expect, it } from "vitest";

import { lineHash, stableStringify, type AuditLine } from "./chain";

// The local port of evlog's line hash (spec 0006, AC-12). The round trip against evlog's own
// `signed` lives in apps/worker/src/processors/audit-chain.test.ts; these pin the rules verify relies on.

const line = (audit: AuditLine["audit"], rest: Record<string, unknown> = {}): AuditLine => ({
  timestamp: "2026-10-25T10:00:00.000Z",
  level: "info",
  ...rest,
  audit,
});

describe("stableStringify", () => {
  it("sorts keys at every depth and keeps arrays in their order", () => {
    expect(stableStringify({ b: [3, 1, { d: 1, c: 2 }], a: { z: true, y: null } })).toBe(
      '{"a":{"y":null,"z":true},"b":[3,1,{"c":2,"d":1}]}',
    );
  });

  it("writes undefined as the bare word, as evlog does, which is why exported events are JSON clean", () => {
    expect(stableStringify({ reason: undefined, action: "x" })).toBe('{"action":"x","reason":undefined}');
  });

  it("writes a value seen twice in full each time, and only a true cycle as [Circular]", () => {
    const shared = { id: "e1" };
    const cycle: Record<string, unknown> = { id: "e2" };
    cycle.self = cycle;

    expect(stableStringify({ a: shared, b: shared })).toBe('{"a":{"id":"e1"},"b":{"id":"e1"}}');
    expect(stableStringify(cycle)).toBe('{"id":"e2","self":"[Circular]"}');
  });
});

describe("lineHash", () => {
  it("gives the same hash whatever order the line's keys were written in", () => {
    const written = line({ action: "plot.update", outcome: "success", context: { seq: "41", auditEventId: "e1" } });
    const reordered: AuditLine = {
      audit: { context: { auditEventId: "e1", seq: "41" }, outcome: "success", action: "plot.update" },
      level: "info",
      timestamp: "2026-10-25T10:00:00.000Z",
    };

    expect(lineHash(reordered)).toBe(lineHash(written));
  });

  it("leaves the line's own hash and signature out", () => {
    const plain = line({ action: "plot.update", prevHash: "p1" });

    expect(lineHash({ ...plain, audit: { ...plain.audit, hash: "h", signature: "s" } })).toBe(lineHash(plain));
  });

  it("keeps the link to the line before in, so a line moved to another place in the chain no longer matches", () => {
    expect(lineHash(line({ action: "plot.update", prevHash: "p1" }))).not.toBe(
      lineHash(line({ action: "plot.update", prevHash: "p2" })),
    );
    expect(lineHash(line({ action: "plot.update", prevHash: "p1" }))).not.toBe(
      lineHash(line({ action: "plot.update" })),
    );
  });

  it("is a sha256 in hex", () => {
    expect(lineHash(line({ action: "plot.update" }))).toMatch(/^[0-9a-f]{64}$/);
  });
});
