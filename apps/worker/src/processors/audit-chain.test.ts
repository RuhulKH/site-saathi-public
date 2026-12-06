import { lineHash, type AuditLine } from "@site-saathi/api/audit/chain";
import { previousIndiaDay } from "@site-saathi/api/audit/verify";
import { signed, type DrainContext, type WideEvent } from "evlog";
import { describe, expect, it } from "vitest";

import { auditEventOf } from "./audit-export";

const ENTRY = {
  id: "019a2b3c-0000-7000-8000-000000000001",
  seq: 41n,
  tenant_id: "019a2b3c-0000-7000-8000-0000000000aa",
  site_id: "019a2b3c-0000-7000-8000-0000000000bb",
  kind: "row_change" as const,
  entity_type: "plot",
  entity_id: "019a2b3c-0000-7000-8000-0000000000cc",
  op: "update",
  action: "plot.hold",
  outcome: "success" as const,
  reason: null,
  actor_type: "user" as const,
  actor_id: "user-1",
  request_id: "request-1",
  changed_fields: ["status"],
  content_hash: "a".repeat(64),
  recorded_at: new Date("2026-10-24T10:15:00.123Z"),
};

/** Signs events with evlog's own `signed`, and returns the lines exactly as the file stores them. */
async function signWithEvlog(events: WideEvent[]): Promise<AuditLine[]> {
  const lines: AuditLine[] = [];
  const chain = signed(
    (ctx: DrainContext) => {
      lines.push(JSON.parse(JSON.stringify(ctx.event)) as AuditLine);
    },
    { strategy: "hash-chain" },
  );
  for (const event of events) await chain({ event });
  return lines;
}

describe("the hash port against evlog's own signed (AC-12)", () => {
  it("recomputes every line's hash, the first line's (no prevHash) included, and follows the chain", async () => {
    const lines = await signWithEvlog([
      auditEventOf(ENTRY, new Date("2026-10-24T10:15:01.000Z")),
      auditEventOf(
        { ...ENTRY, seq: 42n, kind: "event", op: null, action: "receipt.reprinted", reason: "lost the copy ₹ रसीद" },
        new Date(),
      ),
      auditEventOf(
        { ...ENTRY, seq: 43n, actor_type: "database", actor_id: "postgres", changed_fields: [] },
        new Date(),
      ),
    ]);

    expect(lines.map(lineHash)).toEqual(lines.map((line) => line.audit.hash));
    expect(lines[0]?.audit.prevHash).toBeUndefined();
    expect(lines[1]?.audit.prevHash).toBe(lines[0]?.audit.hash);
    expect(lines[2]?.audit.prevHash).toBe(lines[1]?.audit.hash);
  });

  it("notices a line whose content changed", async () => {
    const [line] = await signWithEvlog([auditEventOf(ENTRY, new Date())]);
    const changed = { ...line!, audit: { ...line!.audit, outcome: "denied" } };

    expect(lineHash(changed)).not.toBe(line!.audit.hash);
  });

  it("shows why every exported event is JSON clean: evlog hashes undefined keys that the file drops", async () => {
    const raw = {
      timestamp: "2026-10-24T10:15:01.000Z",
      level: "info",
      audit: { action: "x", actor: { type: "system", id: "y" }, outcome: "success", reason: undefined },
    };
    const [line] = await signWithEvlog([raw as unknown as WideEvent]);

    expect(lineHash(line!)).not.toBe(line!.audit.hash);
    expect(JSON.stringify(auditEventOf(ENTRY, new Date()))).not.toContain("undefined");
  });
});

describe("the exported line (AC-11, AC-13)", () => {
  it("carries ids, the action, the changed field names, and the content hash, and no values", () => {
    const event = auditEventOf(ENTRY, new Date("2026-10-24T10:15:01.000Z")) as unknown as AuditLine;

    expect(event.audit).toMatchObject({
      action: "plot.update",
      actor: { type: "user", id: "user-1" },
      target: { type: "plot", id: ENTRY.entity_id, fields: ["status"] },
      outcome: "success",
      idempotencyKey: ENTRY.id,
      context: {
        tenantId: ENTRY.tenant_id,
        siteId: ENTRY.site_id,
        requestId: "request-1",
        auditEventId: ENTRY.id,
        contentHash: ENTRY.content_hash,
        recordedAt: "2026-10-24T10:15:00.123Z",
        seq: "41",
        contextAction: "plot.hold",
      },
    });
  });

  it("maps database and unknown writers to system actors", () => {
    expect(
      auditEventOf({ ...ENTRY, actor_type: "database", actor_id: "site_saathi_owner" }, new Date()).audit?.actor,
    ).toEqual({
      type: "system",
      id: "db:site_saathi_owner",
    });
    expect(auditEventOf({ ...ENTRY, actor_type: "unknown", actor_id: null }, new Date()).audit?.actor).toEqual({
      type: "system",
      id: "unknown",
    });
  });
});

describe("the nightly range (AC-12)", () => {
  it("is the previous calendar day in India time, read from that UTC date's file and the day before", () => {
    // 2:00 on 27 Oct in India is 20:30 on 26 Oct in UTC.
    expect(previousIndiaDay(new Date("2026-10-26T20:30:00Z"))).toEqual({
      fromDate: "2026-10-25",
      toDate: "2026-10-26",
      recordedFrom: new Date("2026-10-25T18:30:00Z"),
      recordedTo: new Date("2026-10-26T18:30:00Z"),
    });
  });
});
