// Checks the audit trail's hash chained file against itself and against Postgres (spec 0006, AC-12).
// Exits 1 on any chain break, changed entry, or gap; crash replays and a torn last line are information.
// Usage, where AUDIT_DIR is mounted: bun run audit:verify -- [--since YYYY-MM-DD]
// Production: docker compose exec worker bun run audit:verify
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { formatReport, verifyAuditTrail } from "@site-saathi/api/audit/verify";
import { createPrismaClient } from "@site-saathi/db";

import { ENV } from "../src/env.server";

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

// `bun run <script> -- ...` passes the separator through; drop it so the flags parse.
const argv = process.argv.slice(2);
let since: string | undefined;
try {
  since = parseArgs({
    args: argv[0] === "--" ? argv.slice(1) : argv,
    options: { since: { type: "string" } },
    strict: true,
  }).values.since;
} catch (error) {
  fail(`${(error as Error).message}\nUsage: bun run audit:verify -- [--since YYYY-MM-DD]`);
}
if (since !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(since) || Number.isNaN(Date.parse(`${since}T00:00:00Z`)))) {
  fail(`--since needs a date as YYYY-MM-DD, not "${since}".`);
}

const db = createPrismaClient(ENV, { poolMax: 2 });
let ok: boolean;
try {
  // From a date: that day's files on, and the entries recorded from that UTC midnight.
  const report = await verifyAuditTrail(
    db,
    resolve(ENV.AUDIT_DIR),
    since ? { fromDate: since, recordedFrom: new Date(`${since}T00:00:00Z`) } : {},
  );
  console.log(formatReport(report));
  ok = report.ok;
} finally {
  await db.$disconnect();
}
process.exit(ok ? 0 : 1);
