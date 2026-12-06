import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import type { Database } from "@site-saathi/db";

import { lineHash, type AuditLine } from "./chain";

// audit:verify (spec 0006, AC-12): the hash chained file against itself and against Postgres. Also
// the body of the nightly job. Reports ids only, never values.

export const FINDING_KINDS = [
  "break",
  "changed",
  "missing_in_postgres",
  "missing_from_file",
  "crash_replay",
  "torn_last_line",
] as const;

export type FindingKind = (typeof FINDING_KINDS)[number];

/** Breaks, changes, and gaps fail the run; a crash replay and a torn last line are information. */
export const FAILING_KINDS: ReadonlySet<FindingKind> = new Set([
  "break",
  "changed",
  "missing_in_postgres",
  "missing_from_file",
]);

export type Finding = { kind: FindingKind; file?: string; line?: number; auditEventId?: string };

export type VerifyReport = {
  files: string[];
  lines: number;
  counts: Record<FindingKind, number>;
  /** The first findings of each kind, in file order. */
  findings: Finding[];
  ok: boolean;
};

export type VerifyRange = {
  /** The first file's UTC date, `YYYY-MM-DD`; its first line's prevHash is not checked. Omit for every file. */
  fromDate?: string;
  /** The last file's UTC date to read, inclusive. */
  toDate?: string;
  /** The Postgres entries that must have a line: recorded_at in [from, to). */
  recordedFrom?: Date;
  recordedTo?: Date;
};

const FILE_PATTERN = /^(\d{4}-\d{2}-\d{2})(?:\.(\d+))?\.jsonl$/;
const FINDINGS_PER_KIND = 20;
const ID_CHUNK = 1000;

/** evlog's fs drain files in order: by date, then `YYYY-MM-DD.jsonl` before `.1`, `.2`, ... */
export async function auditFiles(dir: string, { fromDate, toDate }: Pick<VerifyRange, "fromDate" | "toDate"> = {}) {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  return names
    .map((name) => ({ name, match: FILE_PATTERN.exec(name) }))
    .filter((file): file is { name: string; match: RegExpExecArray } => file.match !== null)
    .map(({ name, match }) => ({ name, date: match[1]!, index: match[2] ? Number(match[2]) : 0 }))
    .filter((file) => (!fromDate || file.date >= fromDate) && (!toDate || file.date <= toDate))
    .sort((a, b) => a.date.localeCompare(b.date) || a.index - b.index)
    .map((file) => file.name);
}

type ParsedLine = { file: string; line: number; event: AuditLine; hash: string; id: string | undefined };

export async function verifyAuditTrail(db: Database, dir: string, range: VerifyRange = {}): Promise<VerifyReport> {
  const counts = Object.fromEntries(FINDING_KINDS.map((kind) => [kind, 0])) as Record<FindingKind, number>;
  const findings: Finding[] = [];
  const report = (finding: Finding) => {
    counts[finding.kind] += 1;
    if (counts[finding.kind] <= FINDINGS_PER_KIND) findings.push(finding);
  };

  // 1, 2: read every line in order; only the very last line may fail to parse (a torn append).
  const files = await auditFiles(dir, range);
  const lines: ParsedLine[] = [];
  for (const [fileIndex, file] of files.entries()) {
    const text = await readFile(join(dir, file), "utf8");
    const rows = text.split("\n");
    if (rows.at(-1) === "") rows.pop();
    for (const [index, raw] of rows.entries()) {
      const isLastLine = fileIndex === files.length - 1 && index === rows.length - 1;
      let event: AuditLine | null = null;
      try {
        const parsed = JSON.parse(raw) as AuditLine;
        if (parsed && typeof parsed === "object" && parsed.audit && typeof parsed.audit === "object") event = parsed;
      } catch {
        event = null;
      }
      if (!event) {
        report({ kind: isLastLine ? "torn_last_line" : "break", file, line: index + 1 });
        continue;
      }
      // 3: the line's own hash.
      const hash = lineHash(event);
      if (hash !== event.audit.hash)
        report({ kind: "break", file, line: index + 1, auditEventId: event.audit.context?.auditEventId });
      lines.push({ file, line: index + 1, event, hash, id: event.audit.context?.auditEventId });
    }
  }

  // 4: the chain. A mismatch is a crash replay only when it rewrites, in order, the lines written
  // after the line it chains from.
  const latestByHash = new Map<string, number>();
  for (const [index, current] of lines.entries()) {
    if (index > 0 || !range.fromDate) {
      const previous = lines[index - 1];
      const expected = previous?.hash;
      if (current.event.audit.prevHash !== expected) {
        const anchor = current.event.audit.prevHash ? latestByHash.get(current.event.audit.prevHash) : undefined;
        const between = anchor === undefined ? undefined : lines.slice(anchor + 1, index).map((line) => line.id);
        const again = between ? lines.slice(index, index + between.length).map((line) => line.id) : undefined;
        const replay =
          between !== undefined &&
          between.length > 0 &&
          again!.length === between.length &&
          between.every((id, i) => id === again![i]);
        report({
          kind: replay ? "crash_replay" : "break",
          file: current.file,
          line: current.line,
          auditEventId: current.id,
        });
      }
    }
    latestByHash.set(current.hash, index);
  }

  // 5: each entry's content hash, recomputed in Postgres over the stored row.
  const fileIds = new Set<string>();
  const linesById = new Map<string, ParsedLine[]>();
  for (const line of lines) {
    if (!line.id) continue;
    fileIds.add(line.id);
    linesById.set(line.id, [...(linesById.get(line.id) ?? []), line]);
  }
  const ids = [...linesById.keys()];
  for (let start = 0; start < ids.length; start += ID_CHUNK) {
    const chunk = ids.slice(start, start + ID_CHUNK);
    const rows = await db.$queryRaw<{ id: string; hash: string }[]>`
      SELECT id::text AS id, audit_content_hash(id, tenant_id, site_id, kind, entity_type, entity_id, op, action,
        outcome, reason, actor_type, actor_id, actor_super_admin, request_id, changed_fields, before, after, recorded_at) AS hash
      FROM audit_event WHERE id = ANY(${chunk}::uuid[])`;
    const stored = new Map(rows.map((row) => [row.id, row.hash]));
    for (const id of chunk) {
      for (const line of linesById.get(id) ?? []) {
        const hash = stored.get(id);
        if (hash === undefined)
          report({ kind: "missing_in_postgres", file: line.file, line: line.line, auditEventId: id });
        else if (hash !== line.event.audit.context?.contentHash)
          report({ kind: "changed", file: line.file, line: line.line, auditEventId: id });
      }
    }
  }

  // 6: every entry in range older than 5 minutes has a line.
  let after = -1n;
  for (;;) {
    const page = await db.$queryRaw<{ id: string; seq: bigint }[]>`
      SELECT id::text AS id, seq FROM audit_event
      WHERE seq > ${after} AND recorded_at < now() - interval '5 minutes'
        AND (${range.recordedFrom ?? null}::timestamptz IS NULL OR recorded_at >= ${range.recordedFrom ?? null}::timestamptz)
        AND (${range.recordedTo ?? null}::timestamptz IS NULL OR recorded_at < ${range.recordedTo ?? null}::timestamptz)
      ORDER BY seq LIMIT 10000`;
    for (const row of page) {
      if (!fileIds.has(row.id)) report({ kind: "missing_from_file", auditEventId: row.id });
    }
    if (page.length < 10000) break;
    after = page.at(-1)!.seq;
  }

  const ok = FINDING_KINDS.every((kind) => !FAILING_KINDS.has(kind) || counts[kind] === 0);
  return { files, lines: lines.length, counts, findings, ok };
}

/** The nightly range: the previous calendar day in India time, and the two UTC dated files that can hold it. */
export function previousIndiaDay(now: Date): Required<VerifyRange> {
  const IST_OFFSET_MS = 330 * 60_000;
  const india = new Date(now.getTime() + IST_OFFSET_MS);
  const todayStartUtc = Date.UTC(india.getUTCFullYear(), india.getUTCMonth(), india.getUTCDate()) - IST_OFFSET_MS;
  const recordedFrom = new Date(todayStartUtc - 24 * 60 * 60_000);
  const recordedTo = new Date(todayStartUtc);
  const lastUtcDate = new Date(recordedTo.getTime() - 1).toISOString().slice(0, 10);
  return { fromDate: recordedFrom.toISOString().slice(0, 10), toDate: lastUtcDate, recordedFrom, recordedTo };
}

/** The report as text: counts, then the first findings of each kind, ids only. */
export function formatReport(report: VerifyReport): string {
  const out = [
    `audit:verify ${report.ok ? "passed" : "FAILED"}: ${report.lines} lines in ${report.files.length} files`,
    ...FINDING_KINDS.map(
      (kind) => `  ${kind}: ${report.counts[kind]}${FAILING_KINDS.has(kind) ? "" : " (information)"}`,
    ),
  ];
  for (const finding of report.findings) {
    const where = finding.file ? ` ${finding.file}:${finding.line}` : "";
    out.push(`  - ${finding.kind}${where}${finding.auditEventId ? ` entry ${finding.auditEventId}` : ""}`);
  }
  return out.join("\n");
}
