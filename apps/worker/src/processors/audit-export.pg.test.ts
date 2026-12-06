import { randomUUID } from "node:crypto";
import { appendFile, cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AuditLine } from "@site-saathi/api/audit/chain";
import { auditFiles, verifyAuditTrail } from "@site-saathi/api/audit/verify";
import { createPrismaClient, type AuditContext, type Database } from "@site-saathi/db";
// The ProvidedContext types for the isolated database's URLs.
import type {} from "@site-saathi/db/test/database";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { confirmingFsDrain, exportAuditEntries } from "./audit-export";

// The export reads the whole trail and keeps one chain, so it runs on the isolated test database,
// which no other file writes to. The tests below build on each other, in order.

const appUrl = inject("isolatedDatabaseUrl");
const fixtureUrl = new URL(appUrl);
fixtureUrl.searchParams.set("options", "-c audit.actor_type=system -c audit.actor_id=test:fixtures");

/** The worker's client: the app login, no context of its own (so a write through it is `unknown`). */
const db = createPrismaClient({ DATABASE_URL: appUrl }, { poolMax: 4 });
const fixtures = createPrismaClient({ DATABASE_URL: fixtureUrl.toString() }, { poolMax: 3 });
const owner = createPrismaClient({ DATABASE_URL: inject("isolatedOwnerDatabaseUrl") }, { poolMax: 2 });

const AUDIT: AuditContext = {
  actorType: "system",
  actorId: "job:maintenance:audit:export",
  action: "job:maintenance:audit:export",
};

let dir: string;
const copies: string[] = [];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "audit-export-"));
});

afterAll(async () => {
  await Promise.all([db.$disconnect(), fixtures.$disconnect(), owner.$disconnect()]);
  await Promise.all([dir, ...copies].map((path) => rm(path, { recursive: true, force: true })));
});

const recordingLog = () => ({ set: vi.fn(), warn: vi.fn(), error: vi.fn() });

function run(options: Partial<Parameters<typeof exportAuditEntries>[1]> & { client?: Database } = {}) {
  const { client = db, ...rest } = options;
  return exportAuditEntries(client, { dir, log: recordingLog(), audit: AUDIT, ...rest });
}

const verify = (path = dir) => verifyAuditTrail(db, path);

/** A drain that records a failure, without writing, on its nth line. */
function failingAt(n: number): typeof confirmingFsDrain {
  return (target, record) => {
    const real = confirmingFsDrain(target, record);
    let calls = 0;
    return async (ctx) => {
      calls += 1;
      if (calls === n) {
        record({ ok: false, error: new Error("disk full") });
        return;
      }
      await real(ctx);
    };
  };
}

/** `count` tenants, each one audit entry; returns the tenant ids. */
async function tenants(count: number, client: Database = fixtures): Promise<string[]> {
  const rows = await client.$queryRawUnsafe<{ id: string }[]>(
    `INSERT INTO tenant (name) SELECT 'Export ' || g || ' ' || $1 FROM generate_series(1, $2::int) g RETURNING id::text AS id`,
    randomUUID(),
    count,
  );
  return rows.map((row) => row.id);
}

/** An event entry recorded 20 minutes ago, written by the owner with its proper content hash. */
async function oldEntry(): Promise<{ id: string; seq: bigint }> {
  const rows = await owner.$queryRawUnsafe<{ id: string; seq: string }[]>(`
    INSERT INTO audit_event (id, kind, entity_type, outcome, actor_type, actor_id, content_hash, recorded_at)
    SELECT x.id, 'event', 'test', 'success', 'system', 'test:old',
      audit_content_hash(x.id, NULL, NULL, 'event', 'test', NULL, NULL, NULL, 'success', NULL, 'system', 'test:old',
        false, NULL, '{}', NULL, NULL, x.ts),
      x.ts
    FROM (SELECT uuidv7() AS id, date_trunc('milliseconds', now() - interval '20 minutes') AS ts) x
    RETURNING id::text AS id, seq::text AS seq`);
  return { id: rows[0]!.id, seq: BigInt(rows[0]!.seq) };
}

async function entryIdOf(entityId: string): Promise<string> {
  const [row] = await owner.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM audit_event WHERE entity_id = ${entityId} ORDER BY seq DESC LIMIT 1`;
  return row!.id;
}

async function lines(path = dir): Promise<AuditLine[]> {
  const out: AuditLine[] = [];
  for (const file of await auditFiles(path)) {
    for (const raw of (await readFile(join(path, file), "utf8")).split("\n"))
      if (raw) out.push(JSON.parse(raw) as AuditLine);
  }
  return out;
}

async function copyOfDir(): Promise<string> {
  const copy = await mkdtemp(join(tmpdir(), "audit-copy-"));
  copies.push(copy);
  await cp(dir, copy, { recursive: true });
  return copy;
}

describe("the low water line (AC-11)", () => {
  it("passes only entries that are old and marked, never an unmarked or recent one", async () => {
    await oldEntry();
    const o2 = await oldEntry();
    expect(await run()).toMatchObject({ exported: 2, failed: false, lowWaterSeq: o2.seq });

    await oldEntry();
    const o4 = await oldEntry();
    expect(await run({ drain: failingAt(1) })).toMatchObject({ exported: 0, failed: true, lowWaterSeq: o2.seq });
    expect(await run()).toMatchObject({ exported: 2, lowWaterSeq: o4.seq });

    await tenants(1);
    await oldEntry();
    expect(await run()).toMatchObject({ exported: 2, lowWaterSeq: o4.seq });
    expect((await verify()).ok).toBe(true);
  });
});

describe("the export (AC-11)", () => {
  it("copies 1,200 entries in three runs of up to 500, in seq order, and verify passes", async () => {
    const ids = await tenants(1200);
    const before = (await lines()).length;

    expect([(await run()).exported, (await run()).exported, (await run()).exported, (await run()).exported]).toEqual([
      500, 500, 200, 0,
    ]);

    const written = (await lines()).slice(before);
    expect(written).toHaveLength(1200);
    expect(new Set(written.map((line) => (line.audit.target as { id: string }).id))).toEqual(new Set(ids));
    const seqs = written.map((line) => BigInt(line.audit.context!.seq as string));
    expect(seqs).toEqual(seqs.toSorted((a, b) => (a < b ? -1 : 1)));
    expect((await verify()).ok).toBe(true);
  });

  it("continues the chain from the saved hash after a restart", async () => {
    const rows = await owner.$queryRaw<
      { last_hash: string }[]
    >`SELECT last_hash FROM audit_export_state WHERE chain = 'main'`;
    const before = (await lines()).length;
    await tenants(2);

    expect((await run()).exported).toBe(2);

    const [first] = (await lines()).slice(before);
    expect(first?.audit.prevHash).toBe(rows[0]?.last_hash);
  });

  it("still exports an entry whose transaction committed after a later one", async () => {
    let commit!: () => void;
    const held = new Promise<void>((resolve) => (commit = resolve));
    let inserted!: (id: string) => void;
    const lateId = new Promise<string>((resolve) => (inserted = resolve));
    const late = fixtures.$transaction(
      async (tx) => {
        const [row] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO tenant (name) VALUES (${`Late ${randomUUID()}`}) RETURNING id::text AS id`;
        inserted(row!.id);
        await held;
      },
      { timeout: 30_000 },
    );

    const id = await lateId;
    await tenants(1);
    expect((await run()).exported).toBe(1);
    commit();
    await late;

    expect((await run()).exported).toBe(1);
    expect((await lines()).at(-1)?.audit.target).toMatchObject({ type: "tenant", id });
  });

  it("saves no marks when a write fails halfway; the next run writes the batch again, which verify reads as a crash replay", async () => {
    const replays = (await verify()).counts.crash_replay;
    const ids = await tenants(5);

    const failed = await run({ drain: failingAt(3) });
    expect(failed).toMatchObject({ exported: 0, failed: true });
    const [marks] = await owner.$queryRaw<{ marked: bigint }[]>`
      SELECT count(m.*) AS marked FROM audit_event e LEFT JOIN audit_export_mark m ON m.audit_event_id = e.id
      WHERE e.entity_id = ANY(${ids})`;
    expect(marks!.marked).toBe(0n);

    expect((await run()).exported).toBe(5);
    const report = await verify();
    expect(report).toMatchObject({ ok: true, counts: { crash_replay: replays + 1, break: 0 } });
  });

  it("does the same when the worker dies between the write and the marks", async () => {
    const replays = (await verify()).counts.crash_replay;
    await tenants(3);
    const dying = new Proxy(db, {
      get(target, property) {
        if (property === "$transaction") return () => Promise.reject(new Error("worker killed"));
        const value = (target as unknown as Record<PropertyKey, unknown>)[property];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    await expect(run({ client: dying })).rejects.toThrow("worker killed");
    expect((await run()).exported).toBe(3);
    expect(await verify()).toMatchObject({ ok: true, counts: { crash_replay: replays + 1 } });
  });

  it("keeps personal values out of the file: ids and field names only (AC-13)", async () => {
    const [tenantId] = await tenants(1);
    const rows = await fixtures.$queryRaw<{ id: string }[]>`
      INSERT INTO customer (tenant_id, name, mobile, email, address)
      VALUES (${tenantId}::uuid, 'Asha Patel', '9876543210', 'asha@example.test', '12 MG Road') RETURNING id::text AS id`;
    await fixtures.$executeRaw`UPDATE customer SET name = 'Asha P. Verma' WHERE id = ${rows[0]!.id}::uuid`;
    await run();

    const text = (await Promise.all((await auditFiles(dir)).map((file) => readFile(join(dir, file), "utf8")))).join("");
    for (const value of ["Asha", "9876543210", "asha@example.test", "MG Road", "Verma"])
      expect(text).not.toContain(value);
    const update = (await lines()).at(-1)!;
    expect(update.audit).toMatchObject({
      action: "customer.update",
      target: { type: "customer", id: rows[0]!.id, fields: ["name"] },
    });
  });

  it("warns for each exported entry written without a context, and for entries waiting more than 5 minutes", async () => {
    const [unknownTenant] = await tenants(1, db);
    const unknownEntry = await entryIdOf(unknownTenant!);
    const log = recordingLog();
    await run({ log });
    expect(log.warn).toHaveBeenCalledWith("audit entry written without a context", { audit: { unknownEntry } });

    await oldEntry();
    await oldEntry();
    await oldEntry();
    const backlogLog = recordingLog();
    await run({ log: backlogLog, batchSize: 1 });
    expect(backlogLog.warn).toHaveBeenCalledWith("audit entries unexported for more than 5 minutes", {
      audit: { backlog: 2 },
    });
    while ((await run()).exported > 0);
  });
});

describe("verify (AC-12)", () => {
  it("names an entry changed in Postgres while its trigger was off, and passes again once it is put back", async () => {
    const [tenantId] = await tenants(1);
    await run();
    const entry = await entryIdOf(tenantId!);
    // What someone with the owner's password could do: switch the guard off, edit, switch it back on.
    const tamper = (name: string) =>
      owner.$transaction([
        owner.$executeRawUnsafe("ALTER TABLE audit_event DISABLE TRIGGER audit_event_immutable"),
        owner.$executeRawUnsafe(
          "UPDATE audit_event SET after = jsonb_set(after, '{name}', to_jsonb($1::text)) WHERE id = $2::uuid",
          name,
          entry,
        ),
        owner.$executeRawUnsafe("ALTER TABLE audit_event ENABLE TRIGGER audit_event_immutable"),
      ]);
    const rows = await owner.$queryRaw<
      { name: string }[]
    >`SELECT after ->> 'name' AS name FROM audit_event WHERE id = ${entry}::uuid`;

    await tamper("Someone else");
    const report = await verify();
    expect(report.ok).toBe(false);
    expect(report.counts.changed).toBe(1);
    expect(report.findings).toContainEqual(expect.objectContaining({ kind: "changed", auditEventId: entry }));

    await tamper(rows[0]!.name);
    expect((await verify()).ok).toBe(true);
  });

  it("reports a deleted line as a break, and its old entry as missing from the file", async () => {
    const copy = await copyOfDir();
    const [file] = await auditFiles(copy);
    const [first, ...rest] = (await readFile(join(copy, file!), "utf8")).split("\n");
    await writeFile(join(copy, file!), rest.join("\n"));

    const report = await verify(copy);
    const removed = (JSON.parse(first!) as AuditLine).audit.context!.auditEventId;
    expect(report.ok).toBe(false);
    expect(report.counts.break).toBeGreaterThan(0);
    expect(report.findings).toContainEqual(
      expect.objectContaining({ kind: "missing_from_file", auditEventId: removed }),
    );
  });

  it("reads a torn last line as information, not a failure", async () => {
    const copy = await copyOfDir();
    const files = await auditFiles(copy);
    await appendFile(join(copy, files.at(-1)!), '{"timestamp":"2026-10-2');

    expect(await verify(copy)).toMatchObject({ ok: true, counts: { torn_last_line: 1, break: 0 } });
  });

  it("starts a --since run at that day's first file without checking its first line's prevHash", async () => {
    const [today] = await auditFiles(dir);
    const report = await verifyAuditTrail(db, dir, {
      fromDate: today!.slice(0, 10),
      recordedFrom: new Date(`${today!.slice(0, 10)}T00:00:00Z`),
    });
    expect(report.ok).toBe(true);
  });
});
