import { publishSiteEvent, type MapDraftChangedEvent } from "@site-saathi/api/lib/events";
import type { Canvas } from "@site-saathi/api/modules/maps/doc";
import { prepareJobId } from "@site-saathi/api/modules/maps/jobs";
import { DETECTOR_VERSION, PREP_ERRORS, PREP_STALE_MS, type PrepError } from "@site-saathi/api/modules/maps/rules";
import {
  buildDetectedDoc,
  detectResultSchema,
  failedDetection,
  type DetectedDraft,
  type DetectionReason,
} from "@site-saathi/api/modules/plans/detection";
import type { DetectInput, DetectRefusal } from "@site-saathi/api/modules/plans/processor-client";
import { auditedTransaction, type AuditContext } from "@site-saathi/db";
import { UnrecoverableError, type Job, type Queue } from "bullmq";

import { PLAN_JOBS, type DetectPlanData, type PreparePlanData } from "../jobs";
import { db, files, planProcessor, publisher } from "../services";
import { makePreview } from "./previews";
import type { JobHandler, JobLogger } from "./run";

async function* once(bytes: Uint8Array) {
  yield bytes;
}

/** After commit; a lost event is caught up by the map page's next refetch. */
async function publishDraftChange(
  log: JobLogger,
  map: { siteId: string; layoutMapId: string },
  change: MapDraftChangedEvent["change"],
) {
  try {
    await publishSiteEvent(publisher, {
      type: "map.draft_changed",
      siteId: map.siteId,
      layoutMapId: map.layoutMapId,
      change,
      at: new Date().toISOString(),
    });
  } catch (error) {
    log.set({ plan: { eventError: error instanceof Error ? error.message : String(error) } });
  }
}

/** Marks a still pending draft as failed with its reason. False when it was discarded meanwhile. */
async function markFailed(layoutMapId: string, code: PrepError, audit: AuditContext): Promise<boolean> {
  const updated = await auditedTransaction(
    db,
    audit,
    (tx) =>
      tx.$executeRaw`
      UPDATE layout_map SET prep_status = 'failed', prep_error = ${code}, updated_at = now()
      WHERE id = ${layoutMapId}::uuid AND status = 'draft' AND prep_status = 'pending'`,
  );
  return updated > 0;
}

const isLastAttempt = (job: Job) => job.attemptsMade + 1 >= (job.opts.attempts ?? 1);

/** What phase 2 needs: the files to read and the canvas detection maps onto. */
type Prepared = { fileKey: string; backgroundKey: string; canvas: Canvas };

/**
 * Phase 1 (spec 0007's preparation, spec 0008): the uploaded plan through the processor's `/normalize`, the PNG
 * saved as the version's `layout_background` with its WebP `map_preview` (spec 0009, which never fails this),
 * then the version moved to `detecting` with its canvas size and both files, only while it is still a pending draft. A plan the processor refuses fails the draft at once; an unreachable
 * processor is retried, and fails the draft on the last attempt. Null when the draft was discarded meanwhile.
 */
async function normalizePlan(
  job: Job,
  log: JobLogger,
  audit: AuditContext,
  map: { layoutMapId: string; tenantId: string; siteId: string; fileKey: string },
): Promise<Prepared | null> {
  const { layoutMapId } = map;
  const target = { siteId: map.siteId, layoutMapId };

  let result;
  try {
    result = await planProcessor.normalize({ fileKey: map.fileKey });
  } catch (error) {
    if (isLastAttempt(job) && (await markFailed(layoutMapId, "processor_unavailable", audit))) {
      await publishDraftChange(log, target, "prep_failed");
      log.set({ plan: { layoutMapId, outcome: "failed", errorCode: "processor_unavailable" } });
    }
    throw error;
  }

  if (result.kind === "rejected") {
    const code = (PREP_ERRORS as readonly string[]).includes(result.code) ? (result.code as PrepError) : "unreadable";
    if (await markFailed(layoutMapId, code, audit)) await publishDraftChange(log, target, "prep_failed");
    log.set({ plan: { layoutMapId, outcome: "failed", errorCode: code } });
    throw new UnrecoverableError(`plan refused: ${code}`);
  }

  const background = await files.saveGenerated({
    kind: "layout_background",
    ext: "png",
    mime: "image/png",
    source: once(result.png),
    tenantId: map.tenantId,
    siteId: map.siteId,
    audit,
  });
  const preview = await makePreview(log, audit, {
    backgroundKey: background.key,
    tenantId: map.tenantId,
    siteId: map.siteId,
  });
  const previewId = preview.kind === "stored" ? preview.file.id : null;
  const updated = await auditedTransaction(
    db,
    audit,
    (tx) =>
      tx.$executeRaw`
      UPDATE layout_map
      SET prep_status = 'detecting', background_file_id = ${background.id}::uuid, preview_file_id = ${previewId}::uuid,
        canvas_width = ${result.width}, canvas_height = ${result.height}, source_pages = ${result.sourcePages},
        updated_at = now()
      WHERE id = ${layoutMapId}::uuid AND status = 'draft' AND prep_status = 'pending'`,
  );
  if (updated === 0) {
    // Discarded while the plan was being prepared: nothing will reference this background or its preview.
    // The orphan sweeper only removes files that have no row, so the rows and their files go here.
    await files.removeGenerated(background, audit);
    if (preview.kind === "stored") await files.removeGenerated(preview.file, audit);
    return null;
  }
  await publishDraftChange(log, target, "detecting");
  log.set({ plan: { width: result.width, height: result.height } });
  return {
    fileKey: map.fileKey,
    backgroundKey: background.key,
    canvas: { width: result.width, height: result.height },
  };
}

/** The report reason for a processor 422 (spec 0008, AC-9). */
const REFUSAL_REASONS: Record<DetectRefusal, DetectionReason> = {
  unreadable: "error",
  unsupported: "error",
  canvas_mismatch: "canvas_mismatch",
  too_complex: "too_complex",
  timeout: "timeout",
};

/** A thrown call: our own timeout, a processor that could not be reached, or anything else. */
function thrownReason(error: unknown): DetectionReason {
  if (error instanceof Error && error.name === "TimeoutError") return "timeout";
  if (error instanceof TypeError) return "processor_unavailable";
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  return /refused|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|ConnectionClosed/i.test(code)
    ? "processor_unavailable"
    : "error";
}

/**
 * Asks the processor once and turns whatever comes back into a draft and its report. Never throws for a
 * detection problem: a refusal, a timeout, an unreachable processor, an answer that does not parse, or one over
 * the draft caps all give an empty draft with a `failed` report (AC-9).
 */
async function detectOnce(input: DetectInput, canvas: Canvas): Promise<DetectedDraft> {
  const startedAt = Date.now();
  const failed = (reason: DetectionReason) =>
    failedDetection(reason, { detector: DETECTOR_VERSION, ms: Date.now() - startedAt });
  let answer;
  try {
    answer = await planProcessor.detect(input);
  } catch (error) {
    return failed(thrownReason(error));
  }
  if (answer.kind === "rejected") return failed(REFUSAL_REASONS[answer.code]);
  const parsed = detectResultSchema.safeParse(answer.body);
  if (!parsed.success) return failed("error");
  const built = buildDetectedDoc(parsed.data, { canvas });
  return { ...built, report: { ...built.report, ms: Date.now() - startedAt } };
}

/** The phase 2 update found the draft discarded: its transaction rolls back. */
class DiscardedDuringDetection extends Error {}

/**
 * Phase 2 (spec 0008): detection, then one audited transaction that writes the detected document over the empty
 * revision 0 draft and moves the version to `ready` with its report. Detection writes nothing if the draft was
 * discarded meanwhile. A database error throws, and the job retries into this phase.
 */
async function detectPlan(
  log: JobLogger,
  audit: AuditContext,
  target: { siteId: string; layoutMapId: string },
  prepared: Prepared,
) {
  const { layoutMapId } = target;
  const { doc, report } = await detectOnce(
    {
      fileKey: prepared.fileKey,
      backgroundKey: prepared.backgroundKey,
      canvasWidth: prepared.canvas.width,
      canvasHeight: prepared.canvas.height,
    },
    prepared.canvas,
  );

  try {
    await auditedTransaction(db, audit, async (tx) => {
      // No lock token: the editor cannot open before `ready`, so nothing else writes revision 0. A held lock's
      // heartbeat is refreshed so a long detection does not make the uploader's lock look stale.
      await tx.$executeRaw`
        UPDATE map_draft
        SET doc = ${JSON.stringify(doc)}::jsonb, revision = revision + 1,
          lock_seen_at = CASE WHEN lock_token IS NULL THEN NULL ELSE now() END, updated_at = now()
        WHERE layout_map_id = ${layoutMapId}::uuid AND revision = 0`;
      const updated = await tx.$executeRaw`
        UPDATE layout_map SET prep_status = 'ready', detection = ${JSON.stringify(report)}::jsonb, updated_at = now()
        WHERE id = ${layoutMapId}::uuid AND status = 'draft' AND prep_status = 'detecting'`;
      if (updated === 0) throw new DiscardedDuringDetection();
    });
  } catch (error) {
    if (!(error instanceof DiscardedDuringDetection)) throw error;
    log.set({ plan: { layoutMapId, outcome: "discarded" } });
    return { outcome: "discarded" };
  }

  await publishDraftChange(log, target, "prepared");
  // Ids, counts, and codes only (spec 0008, Observability).
  const fields = {
    plan: {
      layoutMapId,
      outcome: "ready",
      detectMethod: report.method,
      detectOutcome: report.outcome,
      detectReason: report.reason,
      plots: report.counts.plots,
      numbered: report.counts.numbered,
      sized: report.counts.sized,
      areas: report.counts.areas,
      tableRows: report.counts.tableRows,
      scaleVotes: report.scale?.votes ?? null,
      detectMs: report.ms,
    },
  };
  if (report.outcome === "failed") log.warn("plan detection failed; the editor opens empty", fields);
  else log.set(fields);
  return { outcome: "ready", detection: report.outcome };
}

/**
 * `prepare` (spec 0007, Transactions; spec 0008, Prepare job): two phases keyed on the stored prep status, so a
 * retry or a sweeper requeue resumes where it stopped. `pending` makes the background, then falls through to
 * detection in the same run; `detecting` resumes at detection without making a new background.
 */
async function preparePlan(job: Job, log: JobLogger, audit: AuditContext) {
  const { layoutMapId } = job.data as PreparePlanData;
  const map = await db.layoutMap.findUnique({
    where: { id: layoutMapId },
    select: {
      tenantId: true,
      siteId: true,
      status: true,
      prepStatus: true,
      canvasWidth: true,
      canvasHeight: true,
      sourceFile: { select: { key: true } },
      backgroundFile: { select: { key: true } },
    },
  });
  if (!map || map.status !== "draft" || (map.prepStatus !== "pending" && map.prepStatus !== "detecting")) {
    log.set({ plan: { layoutMapId, outcome: "skipped" } });
    return { outcome: "skipped" };
  }
  const target = { siteId: map.siteId, layoutMapId };

  let prepared: Prepared | null;
  if (map.prepStatus === "detecting" && map.backgroundFile && map.canvasWidth && map.canvasHeight) {
    prepared = {
      fileKey: map.sourceFile.key,
      backgroundKey: map.backgroundFile.key,
      canvas: { width: map.canvasWidth, height: map.canvasHeight },
    };
  } else {
    prepared = await normalizePlan(job, log, audit, {
      layoutMapId,
      tenantId: map.tenantId,
      siteId: map.siteId,
      fileKey: map.sourceFile.key,
    });
  }
  if (!prepared) {
    log.set({ plan: { layoutMapId, outcome: "discarded" } });
    return { outcome: "discarded" };
  }
  return detectPlan(log, audit, target, prepared);
}

/** What the sweeper needs from the `plans` queue. */
export type PlansQueue = Pick<Queue, "getJob" | "add">;

/**
 * The maintenance sweep's catch for a lost enqueue (spec 0007, Transactions) or a job lost during detection
 * (spec 0008, AC-21): a draft still `pending` after PREP_STALE_MS from its creation, or still `detecting`
 * PREP_STALE_MS after it got there, whose `prepare` job is missing, completed, or failed gets the job again
 * under the same id. A job still waiting, delayed, or running is left alone. Returns how many were enqueued.
 */
export async function requeueStalePrepares(queue: PlansQueue, now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - PREP_STALE_MS);
  const stale = await db.layoutMap.findMany({
    where: {
      status: "draft",
      OR: [
        { prepStatus: "pending", createdAt: { lt: before } },
        { prepStatus: "detecting", updatedAt: { lt: before } },
      ],
    },
    select: { id: true },
  });
  let requeued = 0;
  for (const { id: layoutMapId } of stale) {
    const id = prepareJobId(layoutMapId);
    const job = await queue.getJob(id);
    if (job) {
      const state = await job.getState();
      if (state !== "completed" && state !== "failed" && state !== "unknown") continue;
      await job.remove();
    }
    await queue.add(PLAN_JOBS.prepare, { layoutMapId } satisfies PreparePlanData, { jobId: id });
    requeued += 1;
  }
  return requeued;
}

/**
 * `dev:detect` (a debug job for tuning against fixtures): detection for a version that already has its
 * background, built into a draft but never written. Returns the report.
 */
async function detectForDebug(job: Job, log: JobLogger) {
  const { layoutMapId } = job.data as DetectPlanData;
  const map = await db.layoutMap.findUnique({
    where: { id: layoutMapId },
    select: {
      canvasWidth: true,
      canvasHeight: true,
      sourceFile: { select: { key: true } },
      backgroundFile: { select: { key: true } },
    },
  });
  if (!map?.backgroundFile || !map.canvasWidth || !map.canvasHeight)
    throw new Error(`Version has no background yet: ${layoutMapId}`);
  const canvas = { width: map.canvasWidth, height: map.canvasHeight };
  const { report } = await detectOnce(
    {
      fileKey: map.sourceFile.key,
      backgroundKey: map.backgroundFile.key,
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
    },
    canvas,
  );
  log.set({
    plan: { layoutMapId, detectOutcome: report.outcome, plots: report.counts.plots, numbered: report.counts.numbered },
  });
  return report;
}

/** The worker sends only file keys; the processor reads the files from its read only mount. */
export const processPlans: JobHandler = async (job, log, audit) => {
  switch (job.name) {
    case PLAN_JOBS.prepare:
      return preparePlan(job, log, audit);
    case PLAN_JOBS.detect:
      return detectForDebug(job, log);
    default:
      throw new Error(`Unknown plans job: ${job.name}`);
  }
};
