import { auditedTransaction, type AuditContext } from "@site-saathi/db";

import { db, files, planProcessor } from "../services";
import type { JobLogger } from "./run";

/** All these steps need from a job's logger, so the backfill script can pass its own. */
export type PreviewLog = Pick<JobLogger, "set">;

async function* once(bytes: Uint8Array) {
  yield bytes;
}

/** Why a version has no preview, on the log line (spec 0009, Observability); never fails a prepare. */
export type PreviewFailure =
  "preview_too_large" | "background_unreadable" | "timeout" | "processor_unavailable" | "store_failed";

export type PreviewOutcome =
  { kind: "stored"; file: { id: string; key: string }; bytes: number } | { kind: "failed"; code: PreviewFailure };

const isTimeout = (error: unknown) =>
  error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");

/**
 * The map viewer's WebP copy of a stored background (spec 0009, AC-16): the processor's `/preview`
 * (at most `PREVIEW_TIMEOUT_MS`), stored as a `map_preview` of the version's site. Never throws: a
 * refusal, a timeout, or a store error comes back as `failed` with its reason code, and the caller
 * goes on without a preview. Logs `preview`, `previewBytes`, and `previewMs`.
 */
export async function makePreview(
  log: PreviewLog,
  audit: AuditContext,
  map: { backgroundKey: string; tenantId: string; siteId: string },
): Promise<PreviewOutcome> {
  const started = performance.now();
  const outcome = await makePreviewOnce(audit, map);
  const previewMs = Math.round(performance.now() - started);
  log.set({
    plan:
      outcome.kind === "stored"
        ? { preview: "stored", previewBytes: outcome.bytes, previewMs }
        : { preview: "failed", previewError: outcome.code, previewMs },
  });
  return outcome;
}

async function makePreviewOnce(
  audit: AuditContext,
  map: { backgroundKey: string; tenantId: string; siteId: string },
): Promise<PreviewOutcome> {
  let result;
  try {
    result = await planProcessor.preview({ backgroundKey: map.backgroundKey });
  } catch (error) {
    return { kind: "failed", code: isTimeout(error) ? "timeout" : "processor_unavailable" };
  }
  if (result.kind === "rejected") return { kind: "failed", code: result.code };
  try {
    const file = await files.saveGenerated({
      kind: "map_preview",
      ext: "webp",
      mime: "image/webp",
      source: once(result.webp),
      tenantId: map.tenantId,
      siteId: map.siteId,
      audit,
    });
    return { kind: "stored", file, bytes: result.webp.byteLength };
  } catch {
    return { kind: "failed", code: "store_failed" };
  }
}

/** What one backfill run did (spec 0009, AC-16): a second run finds nothing to do. */
export type BackfillCounts = { made: number; skipped: number; failed: number };

/**
 * `bun run maps:previews` (spec 0009, "Plan preview"): a preview for every version that has a
 * background and none, one at a time, so maps published before the viewer can offer Show plan. Each
 * is set only while the version still has none (the flow trigger allows that once, on any status);
 * a version that gained one meanwhile counts as skipped and its new file goes again.
 */
export async function backfillPreviews(log: PreviewLog, audit: AuditContext): Promise<BackfillCounts> {
  const versions = await db.layoutMap.findMany({
    where: { previewFileId: null, backgroundFileId: { not: null } },
    select: { id: true, tenantId: true, siteId: true, backgroundFile: { select: { key: true } } },
    orderBy: { id: "asc" },
  });
  const counts: BackfillCounts = { made: 0, skipped: 0, failed: 0 };
  for (const version of versions) {
    if (!version.backgroundFile) continue;
    const outcome = await makePreview(log, audit, {
      backgroundKey: version.backgroundFile.key,
      tenantId: version.tenantId,
      siteId: version.siteId,
    });
    if (outcome.kind === "failed") {
      counts.failed += 1;
      continue;
    }
    const updated = await auditedTransaction(
      db,
      audit,
      (tx) => tx.$executeRaw`
        UPDATE layout_map SET preview_file_id = ${outcome.file.id}::uuid, updated_at = now()
        WHERE id = ${version.id}::uuid AND preview_file_id IS NULL`,
    );
    if (updated === 0) {
      await files.removeGenerated(outcome.file, audit);
      counts.skipped += 1;
    } else counts.made += 1;
  }
  log.set({ previews: counts });
  return counts;
}
