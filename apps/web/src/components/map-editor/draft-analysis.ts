// "use client" keeps varlock's Next.js loader from prepending its server env init: this module runs inside the
// checks Web Worker too, where that init throws (see checks.worker.ts). Nothing here reads the environment.
"use client";

import { runChecks, type CheckContext, type CheckReport } from "@site-saathi/api/modules/maps/checks";
import { parseMapDoc, type MapDoc } from "@site-saathi/api/modules/maps/doc";
import { reviewGroups, type ReviewGroups } from "@site-saathi/api/modules/maps/review";
import type { DetectionReport } from "@site-saathi/api/modules/plans/detection";

/** What the editor works out from the draft after each change: the checks (spec 0007) and the review groups (spec 0008). */
export type DraftAnalysis = { report: CheckReport; review: ReviewGroups };

/** The detection report's part the review groups read: the numbers of areas that held several. */
export type ReviewNotes = Pick<DetectionReport, "notes"> | null;

/**
 * Runs the checks and the review groups on one document. Read through the one parser first, so an older
 * document format is upgraded here too (spec 0008, AC-20). Shared by the Web Worker and its main thread fallback.
 */
export function analyseDraft(doc: MapDoc, context: CheckContext, notes: ReviewNotes): DraftAnalysis {
  const parsed = parseMapDoc(doc, context.canvas);
  const current = parsed.ok ? parsed.doc : doc;
  return { report: runChecks(current, context), review: reviewGroups(current, notes) };
}
