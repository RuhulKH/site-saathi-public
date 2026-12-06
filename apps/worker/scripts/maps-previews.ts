// The map viewer's backfill (spec 0009, AC-16): a WebP preview for every map version with a background and
// none, so maps published before the viewer can offer Show plan. A second run changes nothing.
// Usage, from the repo root: bun run maps:previews
import type { AuditContext } from "@site-saathi/db";

import { backfillPreviews, type PreviewLog } from "../src/processors/previews";
import { db } from "../src/services";

const AUDIT: AuditContext = { actorType: "system", actorId: "script:maps:previews", action: "script:maps:previews" };

/** Prints each version's outcome line; ids, codes, and counts only. */
const log: PreviewLog = { set: (fields) => console.log(JSON.stringify(fields)) };

const counts = await backfillPreviews(log, AUDIT);
console.log(`made ${counts.made}, skipped ${counts.skipped}, failed ${counts.failed}`);
await db.$disconnect();
process.exit(0);
