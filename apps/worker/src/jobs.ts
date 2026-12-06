import { PLAN_PREPARE_JOB } from "@site-saathi/api/modules/maps/rules";
import { PRICE_TAKE_EFFECT_JOB } from "@site-saathi/api/modules/prices/jobs";

/** Job names per queue. Scheduler ids follow the BullMQ id rule (no `:`). */
export const MAINTENANCE_JOBS = {
  sweep: "sweep",
  orphanFiles: "files:sweep-orphans",
  delayedPing: "dev:delayed-ping",
  auditExport: "audit:export",
  auditVerify: "audit:verify",
  /** A scheduled price list took effect: tell open screens (spec 0010, AC-7), id `price-list-effective-<id>`. */
  pricesTakeEffect: PRICE_TAKE_EFFECT_JOB,
} as const;

export const MAINTENANCE_SCHEDULERS = {
  sweep: { id: "maintenance-sweep", everyMs: 60_000 },
  orphanFiles: { id: "files-orphan-sweep", everyMs: 60 * 60_000 },
  // Spec 0006: copy new audit entries to the hash chained file, and check yesterday's every night.
  auditExport: { id: "audit-export", everyMs: 10_000 },
  auditVerify: { id: "audit-verify", pattern: "0 2 * * *", tz: "Asia/Kolkata" },
} as const;

export const DOCUMENT_JOBS = {
  samplePdf: "dev:sample-pdf",
} as const;

export const PLAN_JOBS = {
  detect: "dev:detect",
  /** An uploaded plan to the editor's background, then detected plots (specs 0007, 0008), id `plan-<layoutMapId>-prepare`. */
  prepare: PLAN_PREPARE_JOB,
} as const;

export type DelayedPingData = { dueAt: string };
export type SamplePdfData = { requestedAt: string };
export type DetectPlanData = { layoutMapId: string };
export type PreparePlanData = { layoutMapId: string };
