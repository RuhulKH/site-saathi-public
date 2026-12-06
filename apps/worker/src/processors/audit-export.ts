import { stat } from "node:fs/promises";
import { join } from "node:path";

import { auditedTransaction, type AuditActorType, type AuditContext, type Database } from "@site-saathi/db";
import { buildAuditFields, signed, type AuditActor, type DrainContext, type WideEvent } from "evlog";
import { createFsDrain } from "evlog/fs";

// The audit export (spec 0006, AC-11): every audit_event entry is copied, in seq order, into evlog's
// hash chained file. Postgres stays the record; the file is the tamper evident copy audit:verify
// checks it against. Kept free of the worker's services so tests can run it on any database and folder.

/** The one chain; audit_export_state holds its last hash and low water line. */
export const AUDIT_CHAIN = "main";
export const EXPORT_BATCH_SIZE = 500;

type ExportLog = {
  set(fields: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(error: Error | string, fields?: Record<string, unknown>): void;
};

type EntryRow = {
  id: string;
  seq: bigint;
  tenant_id: string | null;
  site_id: string | null;
  kind: "row_change" | "event";
  entity_type: string;
  entity_id: string | null;
  op: string | null;
  action: string | null;
  outcome: "success" | "denied";
  reason: string | null;
  actor_type: AuditActorType;
  actor_id: string | null;
  request_id: string | null;
  changed_fields: string[] | null;
  content_hash: string;
  recorded_at: Date;
};

/** The file's view of an actor: users by id; everything else is a system actor (evlog has no other kinds). */
function actorOf(row: EntryRow): AuditActor {
  switch (row.actor_type) {
    case "user":
      return { type: "user", id: row.actor_id ?? "unknown" };
    case "system":
      return { type: "system", id: row.actor_id ?? "unknown" };
    case "database":
      return { type: "system", id: `db:${row.actor_id ?? "unknown"}` };
    case "unknown":
      return { type: "system", id: "unknown" };
  }
}

/**
 * One line's wide event: ids, the action, outcome, reason, changed field names, the content hash,
 * and recorded_at. Never before or after values, so no personal value leaves Postgres (AC-13).
 * Built with buildAuditFields, never the global audit(), which would go through the worker's logger.
 * Made JSON clean, because evlog hashes `undefined` keys that the file then drops.
 */
export function auditEventOf(row: EntryRow, writtenAt: Date): WideEvent {
  const fields = buildAuditFields({
    action: row.kind === "row_change" ? `${row.entity_type}.${row.op}` : (row.action ?? "event"),
    actor: actorOf(row),
    target: { type: row.entity_type, id: row.entity_id ?? "", fields: row.changed_fields ?? [] },
    outcome: row.outcome,
    reason: row.reason ?? undefined,
  });
  const event = {
    timestamp: writtenAt.toISOString(),
    level: "info",
    service: "site-saathi-worker",
    audit: {
      ...fields,
      idempotencyKey: row.id,
      context: {
        tenantId: row.tenant_id,
        siteId: row.site_id,
        requestId: row.request_id,
        auditEventId: row.id,
        contentHash: row.content_hash,
        recordedAt: row.recorded_at.toISOString(),
        seq: row.seq.toString(),
        contextAction: row.action,
      },
    },
  };
  return JSON.parse(JSON.stringify(event)) as WideEvent;
}

type Written = { ok: true; hash: string } | { ok: false; error: unknown };

const utcDate = () => new Date().toISOString().slice(0, 10);

async function sizeOf(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

/**
 * evlog's fs drain, confirmed: it swallows write errors and quietly turns itself off on a read only
 * folder, so a line counts as written only when today's file (`YYYY-MM-DD.jsonl`, UTC, the name the
 * drain picks) grew by exactly that line. The exporter is the folder's one writer. A write that
 * straddles midnight UTC is treated as failed; the next run writes it again.
 */
export function confirmingFsDrain(dir: string, record: (written: Written) => void) {
  const fs = createFsDrain({ dir });
  return async (ctx: DrainContext) => {
    try {
      const date = utcDate();
      const path = join(dir, `${date}.jsonl`);
      const before = await sizeOf(path);
      await fs(ctx);
      const grown = (await sizeOf(path)) - before;
      const expected = Buffer.byteLength(`${JSON.stringify(ctx.event)}\n`, "utf8");
      const hash = (ctx.event.audit as { hash?: string } | undefined)?.hash;
      if (utcDate() !== date) throw new Error("the UTC date changed during the write");
      if (grown !== expected) throw new Error(`${path} grew by ${grown} bytes, not the line's ${expected}`);
      if (!hash) throw new Error("the line has no hash");
      record({ ok: true, hash });
    } catch (error) {
      record({ ok: false, error });
    }
  };
}

export type ExportResult = {
  exported: number;
  failed: boolean;
  lastHash: string | null;
  lowWaterSeq: bigint;
  backlog: number;
};

/**
 * One run of `audit:export`: the next batch of unmarked entries above the low water line, each line
 * awaited through a fresh `signed` chain over the confirming drain. Only when every line of the batch
 * is confirmed are the marks and the last line's hash saved, in one transaction. evlog's `signed`
 * moves its own pointer before the write and swallows drain errors, so its state is never trusted:
 * it loads the saved hash and saves nothing.
 */
export async function exportAuditEntries(
  db: Database,
  {
    dir,
    log,
    audit,
    batchSize = EXPORT_BATCH_SIZE,
    drain = confirmingFsDrain,
  }: {
    dir: string;
    log: ExportLog;
    audit: AuditContext;
    batchSize?: number;
    /** The confirming drain; tests swap in one that fails partway. */
    drain?: typeof confirmingFsDrain;
  },
): Promise<ExportResult> {
  const [state] = await db.$queryRaw<{ last_hash: string | null; low_water_seq: bigint }[]>`
    SELECT last_hash, low_water_seq FROM audit_export_state WHERE chain = ${AUDIT_CHAIN}`;
  const lowWater = state?.low_water_seq ?? 0n;
  const savedHash = state?.last_hash ?? null;

  const rows = await db.$queryRaw<EntryRow[]>`
    SELECT e.id::text AS id, e.seq, e.tenant_id::text AS tenant_id, e.site_id::text AS site_id, e.kind::text AS kind,
      e.entity_type, e.entity_id, e.op::text AS op, e.action, e.outcome::text AS outcome, e.reason,
      e.actor_type::text AS actor_type, e.actor_id, e.request_id, e.changed_fields, e.content_hash, e.recorded_at
    FROM audit_event e
    WHERE e.seq > ${lowWater}
      AND NOT EXISTS (SELECT 1 FROM audit_export_mark m WHERE m.audit_event_id = e.id)
    ORDER BY e.seq
    LIMIT ${batchSize}`;

  const written: Written[] = [];
  const chain = signed(
    drain(dir, (outcome) => written.push(outcome)),
    { strategy: "hash-chain", state: { load: () => savedHash, save: () => {} } },
  );
  for (const row of rows) {
    await chain({ event: auditEventOf(row, new Date()) });
    if (!written.at(-1)?.ok) break;
  }

  const failure = written.find((outcome): outcome is Extract<Written, { ok: false }> => !outcome.ok);
  let lastHash = savedHash;
  if (failure) {
    log.error(failure.error instanceof Error ? failure.error : String(failure.error), {
      audit: {
        export: "line not confirmed; no marks saved, the next run writes the batch again",
        attempted: written.length,
      },
    });
  } else if (rows.length > 0) {
    lastHash = (written.at(-1) as Extract<Written, { ok: true }>).hash;
    const ids = rows.map((row) => row.id);
    await auditedTransaction(db, audit, async (tx) => {
      await tx.$executeRaw`
        INSERT INTO audit_export_mark (audit_event_id) SELECT unnest(${ids}::uuid[]) ON CONFLICT DO NOTHING`;
      await tx.$executeRaw`
        INSERT INTO audit_export_state (chain, last_hash) VALUES (${AUDIT_CHAIN}, ${lastHash})
        ON CONFLICT (chain) DO UPDATE SET last_hash = EXCLUDED.last_hash, updated_at = now()`;
    });
    for (const row of rows) {
      if (row.actor_type === "unknown")
        log.warn("audit entry written without a context", { audit: { unknownEntry: row.id } });
    }
  }

  const lowWaterSeq = await advanceLowWater(db, audit, lowWater);
  const [backlog] = await db.$queryRaw<{ count: bigint }[]>`
    SELECT count(*) AS count FROM audit_event e
    WHERE e.seq > ${lowWaterSeq} AND e.recorded_at < now() - interval '5 minutes'
      AND NOT EXISTS (SELECT 1 FROM audit_export_mark m WHERE m.audit_event_id = e.id)`;
  const unexported = Number(backlog?.count ?? 0n);
  if (unexported > 0) log.warn("audit entries unexported for more than 5 minutes", { audit: { backlog: unexported } });

  const exported = failure ? 0 : rows.length;
  log.set({ audit: { exported, lowWaterSeq: lowWaterSeq.toString(), backlog: unexported } });
  return { exported, failed: Boolean(failure), lastHash, lowWaterSeq, backlog: unexported };
}

/**
 * The low water line: the highest seq such that every entry at or below it was recorded more than
 * 10 minutes ago and is marked. No app login transaction lives longer than 60 seconds (AC-1), so an
 * entry older than that margin has committed or is gone: the line never passes one still to come.
 */
async function advanceLowWater(db: Database, audit: AuditContext, current: bigint): Promise<bigint> {
  const [row] = await db.$queryRaw<{ low: bigint | null }[]>`
    WITH blocker AS (
      SELECT min(b.seq) AS seq FROM audit_event b
      WHERE b.seq > ${current}
        AND (b.recorded_at >= now() - interval '10 minutes'
          OR NOT EXISTS (SELECT 1 FROM audit_export_mark m WHERE m.audit_event_id = b.id))
    )
    SELECT max(e.seq) AS low FROM audit_event e, blocker
    WHERE e.seq > ${current} AND (blocker.seq IS NULL OR e.seq < blocker.seq)`;
  const low = row?.low ?? null;
  if (low === null || low <= current) return current;
  await auditedTransaction(
    db,
    audit,
    (tx) => tx.$executeRaw`
    UPDATE audit_export_state SET low_water_seq = ${low}, updated_at = now()
    WHERE chain = ${AUDIT_CHAIN} AND low_water_seq < ${low}`,
  );
  return low;
}
