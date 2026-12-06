import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Database } from "@site-saathi/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { lineHash, type AuditLine } from "./chain";
import { auditFiles, formatReport, previousIndiaDay, verifyAuditTrail, type VerifyReport } from "./verify";

// The file side of verify (AC-12): order, parsing, and the chain rules. Postgres stands behind a
// fake here; audit-export.pg.test.ts runs the same verify against real entries and content hashes.

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "audit-verify-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const contentHashOf = (id: string) => `content-${id}`;

/** One exported line for entry `id`, chained from `prevHash`, hashed the way evlog's hash chain does. */
function lineFor(id: string, prevHash: string | undefined, at = "2026-10-25T10:00:00.000Z"): AuditLine {
  const line: AuditLine = {
    timestamp: at,
    level: "info",
    audit: {
      action: "plot.update",
      actor: { type: "system", id: "job:maintenance:audit-export" },
      outcome: "success",
      context: { auditEventId: id, contentHash: contentHashOf(id) },
      ...(prevHash ? { prevHash } : {}),
    },
  };
  line.audit.hash = lineHash(line);
  return line;
}

/** Lines for these entries, each chained from the one before, starting after `prevHash`. */
function chain(ids: string[], prevHash?: string, at?: string): AuditLine[] {
  const lines: AuditLine[] = [];
  for (const id of ids) lines.push(lineFor(id, lines.at(-1)?.audit.hash ?? prevHash, at));
  return lines;
}

const asText = (lines: (AuditLine | string)[]) =>
  lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n") + "\n";

async function writeAuditFile(name: string, lines: (AuditLine | string)[]) {
  await writeFile(join(dir, name), asText(lines), "utf8");
}

/**
 * Postgres as verify sees it: each stored entry's content hash (another one for an entry `changed`
 * since it was exported), and the entries that have no line.
 */
function fakeDb({
  stored,
  unfiled = [],
  changed = [],
}: {
  stored: string[];
  unfiled?: string[];
  changed?: string[];
}): Database {
  const hashes = new Map(stored.map((id) => [id, changed.includes(id) ? `tampered-${id}` : contentHashOf(id)]));
  return {
    $queryRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
      if (sql.join("").includes("audit_content_hash")) {
        return (values[0] as string[]).flatMap((id) => (hashes.has(id) ? [{ id, hash: hashes.get(id) }] : []));
      }
      return unfiled.map((id, index) => ({ id, seq: BigInt(index + 1) }));
    },
  } as unknown as Database;
}

const findingsOf = (report: VerifyReport, kind: string) => report.findings.filter((finding) => finding.kind === kind);

describe("auditFiles (AC-12)", () => {
  it("orders evlog's files by date, then the day's first file before its numbered ones, counting numerically", async () => {
    for (const name of [
      "2026-10-26.jsonl",
      "2026-10-25.10.jsonl",
      "2026-10-25.2.jsonl",
      "2026-10-25.jsonl",
      "2026-10-25.1.jsonl",
    ]) {
      await writeFile(join(dir, name), "");
    }

    expect(await auditFiles(dir)).toEqual([
      "2026-10-25.jsonl",
      "2026-10-25.1.jsonl",
      "2026-10-25.2.jsonl",
      "2026-10-25.10.jsonl",
      "2026-10-26.jsonl",
    ]);
  });

  it("skips anything that is not a day's file", async () => {
    for (const name of [
      "2026-10-25.jsonl",
      "notes.txt",
      "2026-10-25.jsonl.tmp",
      "audit-2026-10-25.jsonl",
      "2026-10-25.x.jsonl",
    ]) {
      await writeFile(join(dir, name), "");
    }

    expect(await auditFiles(dir)).toEqual(["2026-10-25.jsonl"]);
  });

  it("keeps only the files from fromDate through toDate, both included", async () => {
    for (const name of [
      "2026-10-24.jsonl",
      "2026-10-25.jsonl",
      "2026-10-25.1.jsonl",
      "2026-10-26.jsonl",
      "2026-10-27.jsonl",
    ]) {
      await writeFile(join(dir, name), "");
    }

    expect(await auditFiles(dir, { fromDate: "2026-10-25", toDate: "2026-10-26" })).toEqual([
      "2026-10-25.jsonl",
      "2026-10-25.1.jsonl",
      "2026-10-26.jsonl",
    ]);
  });

  it("finds no files when the folder does not exist yet", async () => {
    expect(await auditFiles(join(dir, "not-created"))).toEqual([]);
  });
});

describe("verifyAuditTrail on the file (AC-12)", () => {
  it("passes a whole chain across files whose entries all match Postgres", async () => {
    const lines = chain(["e1", "e2", "e3"]);
    await writeAuditFile("2026-10-25.jsonl", lines.slice(0, 2));
    await writeAuditFile("2026-10-26.jsonl", lines.slice(2));

    const report = await verifyAuditTrail(fakeDb({ stored: ["e1", "e2", "e3"] }), dir);

    expect(report).toMatchObject({ ok: true, lines: 3, files: ["2026-10-25.jsonl", "2026-10-26.jsonl"], findings: [] });
  });

  it("reports a line that does not parse before the last one as a break, not a torn line", async () => {
    const [first, second] = chain(["e1", "e2"]);
    await writeAuditFile("2026-10-25.jsonl", [first!, '{"audit":{"hash":"ab', second!]);

    const report = await verifyAuditTrail(fakeDb({ stored: ["e1", "e2"] }), dir);

    expect(report.ok).toBe(false);
    expect(report.counts).toMatchObject({ break: 1, torn_last_line: 0 });
    expect(report.findings).toEqual([{ kind: "break", file: "2026-10-25.jsonl", line: 2 }]);
  });

  it("reports a torn line at the end of an earlier file as a break", async () => {
    const lines = chain(["e1", "e2"]);
    await writeAuditFile("2026-10-25.jsonl", [lines[0]!, '{"audit":{"ha']);
    await writeAuditFile("2026-10-26.jsonl", [lines[1]!]);

    const report = await verifyAuditTrail(fakeDb({ stored: ["e1", "e2"] }), dir);

    expect(report.counts).toMatchObject({ break: 1, torn_last_line: 0 });
    expect(findingsOf(report, "break")).toEqual([{ kind: "break", file: "2026-10-25.jsonl", line: 2 }]);
  });

  it("reports a line edited in the file as a break, and the link from the line after it", async () => {
    const lines = chain(["e1", "e2", "e3"]);
    lines[1]!.audit.outcome = "denied";
    await writeAuditFile("2026-10-25.jsonl", lines);

    const report = await verifyAuditTrail(fakeDb({ stored: ["e1", "e2", "e3"] }), dir);

    expect(report.ok).toBe(false);
    expect(findingsOf(report, "break")).toEqual([
      { kind: "break", file: "2026-10-25.jsonl", line: 2, auditEventId: "e2" },
      { kind: "break", file: "2026-10-25.jsonl", line: 3, auditEventId: "e3" },
    ]);
  });

  it("reads the same entries written again in order, chained from an earlier line, as a crash replay", async () => {
    const written = chain(["e1", "e2", "e3"]);
    const again = chain(["e2", "e3"], written[0]!.audit.hash, "2026-10-25T10:00:10.000Z");
    await writeAuditFile("2026-10-25.jsonl", [...written, ...again]);

    const report = await verifyAuditTrail(fakeDb({ stored: ["e1", "e2", "e3"] }), dir);

    expect(report.ok).toBe(true);
    expect(report.counts).toMatchObject({ crash_replay: 1, break: 0 });
    expect(report.findings).toEqual([{ kind: "crash_replay", file: "2026-10-25.jsonl", line: 4, auditEventId: "e2" }]);
  });

  it.each([
    ["other entries", ["e4", "e5"]],
    ["the same entries in another order", ["e3", "e2"]],
  ])("calls a link back to an earlier line a break when what follows is %s", async (_name, rewritten) => {
    const written = chain(["e1", "e2", "e3"]);
    const after = chain(rewritten, written[0]!.audit.hash, "2026-10-25T10:00:10.000Z");
    await writeAuditFile("2026-10-25.jsonl", [...written, ...after]);

    const report = await verifyAuditTrail(fakeDb({ stored: ["e1", "e2", "e3", "e4", "e5"] }), dir);

    expect(report.ok).toBe(false);
    expect(report.counts.crash_replay).toBe(0);
    expect(findingsOf(report, "break")[0]).toMatchObject({ line: 4, auditEventId: rewritten[0] });
  });

  it("reports a line whose entry Postgres does not have as missing in Postgres", async () => {
    await writeAuditFile("2026-10-25.jsonl", chain(["e1", "e2"]));

    const report = await verifyAuditTrail(fakeDb({ stored: ["e1"] }), dir);

    expect(report.ok).toBe(false);
    expect(report.findings).toEqual([
      { kind: "missing_in_postgres", file: "2026-10-25.jsonl", line: 2, auditEventId: "e2" },
    ]);
  });

  it("reports an entry whose Postgres row no longer gives the line's content hash as changed, naming it", async () => {
    await writeAuditFile("2026-10-25.jsonl", chain(["e1", "e2", "e3"]));

    const report = await verifyAuditTrail(fakeDb({ stored: ["e1", "e2", "e3"], changed: ["e2"] }), dir);

    expect(report.ok).toBe(false);
    expect(report.findings).toEqual([{ kind: "changed", file: "2026-10-25.jsonl", line: 2, auditEventId: "e2" }]);
  });

  it("reads an unfinished last line as information and still passes", async () => {
    const [first, second] = chain(["e1", "e2"]);
    await writeAuditFile("2026-10-25.jsonl", [first!]);
    await writeAuditFile("2026-10-26.jsonl", [second!, '{"audit":{"ha']);

    const report = await verifyAuditTrail(fakeDb({ stored: ["e1", "e2"] }), dir);

    expect(report.ok).toBe(true);
    expect(report.counts).toMatchObject({ torn_last_line: 1, break: 0 });
    expect(report.findings).toEqual([{ kind: "torn_last_line", file: "2026-10-26.jsonl", line: 2 }]);
  });

  it("reports a line that parses but has no audit block as a break", async () => {
    const [first, second] = chain(["e1", "e2"]);
    await writeAuditFile("2026-10-25.jsonl", [first!, '{"level":"info","message":"not an audit line"}', second!]);

    const report = await verifyAuditTrail(fakeDb({ stored: ["e1", "e2"] }), dir);

    expect(report.ok).toBe(false);
    expect(report.findings).toEqual([{ kind: "break", file: "2026-10-25.jsonl", line: 2 }]);
  });

  it("reports a first line that links to a line the files no longer hold as a break, unless the run starts at a date", async () => {
    const lines = chain(["e1", "e2", "e3"]);
    // The 25th's file is gone; the 26th's first line still links to its last line.
    await writeAuditFile("2026-10-26.jsonl", lines.slice(1));
    const db = fakeDb({ stored: ["e1", "e2", "e3"] });

    const everything = await verifyAuditTrail(db, dir);
    const since = await verifyAuditTrail(db, dir, { fromDate: "2026-10-26" });

    expect(everything.ok).toBe(false);
    expect(everything.findings).toEqual([{ kind: "break", file: "2026-10-26.jsonl", line: 1, auditEventId: "e2" }]);
    expect(since).toMatchObject({ ok: true, lines: 2, findings: [] });
  });

  it("passes an empty folder, before anything was exported", async () => {
    const report = await verifyAuditTrail(fakeDb({ stored: [] }), dir);

    expect(report).toMatchObject({ ok: true, files: [], lines: 0, findings: [] });
  });

  it("counts every finding but lists only the first 20 of each kind", async () => {
    const ids = Array.from({ length: 25 }, (_, index) => `e${index + 1}`);
    await writeAuditFile("2026-10-25.jsonl", chain(ids));

    const report = await verifyAuditTrail(fakeDb({ stored: [], unfiled: ids.map((id) => `old-${id}`) }), dir);

    expect(report.counts).toMatchObject({ missing_in_postgres: 25, missing_from_file: 25 });
    expect(findingsOf(report, "missing_in_postgres")).toHaveLength(20);
    expect(findingsOf(report, "missing_from_file")).toHaveLength(20);
    expect(findingsOf(report, "missing_in_postgres")[0]).toMatchObject({ auditEventId: "e1" });
  });
});

describe("formatReport (AC-12)", () => {
  const counts = {
    break: 0,
    changed: 0,
    missing_in_postgres: 0,
    missing_from_file: 0,
    crash_replay: 0,
    torn_last_line: 0,
  };

  it("says passed with every count, and marks replays and torn lines as information", () => {
    const text = formatReport({
      files: ["2026-10-25.jsonl"],
      lines: 3,
      counts: { ...counts, torn_last_line: 1 },
      findings: [],
      ok: true,
    });

    expect(text.split("\n")).toEqual([
      "audit:verify passed: 3 lines in 1 files",
      "  break: 0",
      "  changed: 0",
      "  missing_in_postgres: 0",
      "  missing_from_file: 0",
      "  crash_replay: 0 (information)",
      "  torn_last_line: 1 (information)",
    ]);
  });

  it("says FAILED and names each finding by file, line, and entry id", () => {
    const text = formatReport({
      files: ["2026-10-25.jsonl"],
      lines: 2,
      counts: { ...counts, changed: 1, missing_from_file: 1 },
      findings: [
        { kind: "changed", file: "2026-10-25.jsonl", line: 2, auditEventId: "e2" },
        { kind: "missing_from_file", auditEventId: "e9" },
      ],
      ok: false,
    });

    expect(text.split("\n")[0]).toBe("audit:verify FAILED: 2 lines in 1 files");
    expect(text.split("\n").slice(-2)).toEqual([
      "  - changed 2026-10-25.jsonl:2 entry e2",
      "  - missing_from_file entry e9",
    ]);
  });
});

describe("previousIndiaDay (AC-12)", () => {
  it("still treats the day before as yesterday one millisecond before India midnight", () => {
    // 23:59:59.999 on 26 Oct in India.
    expect(previousIndiaDay(new Date("2026-10-26T18:29:59.999Z"))).toEqual({
      fromDate: "2026-10-24",
      toDate: "2026-10-25",
      recordedFrom: new Date("2026-10-24T18:30:00Z"),
      recordedTo: new Date("2026-10-25T18:30:00Z"),
    });
  });

  it("moves to the day just ended at India midnight", () => {
    // 00:00 on 27 Oct in India.
    expect(previousIndiaDay(new Date("2026-10-26T18:30:00Z"))).toMatchObject({
      recordedFrom: new Date("2026-10-25T18:30:00Z"),
      recordedTo: new Date("2026-10-26T18:30:00Z"),
    });
  });

  it("crosses a year end", () => {
    // 05:30 on 1 Jan 2027 in India: yesterday is 31 Dec 2026.
    expect(previousIndiaDay(new Date("2027-01-01T00:00:00Z"))).toEqual({
      fromDate: "2026-12-30",
      toDate: "2026-12-31",
      recordedFrom: new Date("2026-12-30T18:30:00Z"),
      recordedTo: new Date("2026-12-31T18:30:00Z"),
    });
  });
});
