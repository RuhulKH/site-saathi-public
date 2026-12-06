import { formatReport, previousIndiaDay, verifyAuditTrail } from "@site-saathi/api/audit/verify";
import { publishSiteEvent } from "@site-saathi/api/lib/events";
import { allocationsChangedEvent } from "@site-saathi/api/modules/allocations/steps";
import { expireAllocations } from "@site-saathi/api/modules/allocations/sweep";
import { expireDueHolds } from "@site-saathi/api/modules/bookings/expire";
import { sweepOrphanFiles, sweepTempFiles } from "@site-saathi/api/modules/files/sweep";
import { reopenFreedSites } from "@site-saathi/api/modules/sites/sweep";

import { MAINTENANCE_JOBS, type DelayedPingData } from "../jobs";
import { auditDir, db, fileStore, plansQueue, publisher, sweepJobs } from "../services";
import { exportAuditEntries } from "./audit-export";
import { requeueStalePrepares } from "./plans";
import { processPriceTakeEffect } from "./prices";
import type { JobHandler } from "./run";

/**
 * `site.status_changed` for each site the sweep moved. A lost event only leaves open screens showing Sold out until
 * their next refresh, so a failure is collected for the log and never fails the job.
 */
async function announceReopened(siteIds: readonly string[]): Promise<string[]> {
  const errors: string[] = [];
  for (const siteId of siteIds) {
    await publishSiteEvent(publisher, {
      type: "site.status_changed",
      siteId,
      status: "launched",
      at: new Date().toISOString(),
    }).catch((error: unknown) => errors.push(error instanceof Error ? error.message : String(error)));
  }
  return errors;
}

/**
 * `allocations.changed` for each site whose allocations expired (spec 0015, AC-6). Like `announceReopened`, a lost
 * event only leaves open screens showing old marks until their next refresh, so a failure never fails the job.
 */
async function announceExpired(siteIds: readonly string[]): Promise<string[]> {
  const errors: string[] = [];
  for (const siteId of siteIds) {
    await publishSiteEvent(publisher, allocationsChangedEvent(siteId)).catch((error: unknown) =>
      errors.push(error instanceof Error ? error.message : String(error)),
    );
  }
  return errors;
}

/** One sweep step's result, or its stand in value and the error it threw. */
type SweepStep<T> = { failed: false; value: T } | { failed: true; value: T; error: unknown };

/**
 * Runs one step of the minute sweep so that its failure never stops the steps after it: a broken file sweep must not
 * keep past due holds from ending (spec 0016, AC-2). The sweep throws the failures once every step has run.
 */
async function sweepStep<T>(run: () => Promise<T>, fallback: T): Promise<SweepStep<T>> {
  try {
    return { failed: false, value: await run() };
  } catch (error) {
    return { failed: true, value: fallback, error };
  }
}

/**
 * The minute sweeper releases anything past due. Holds (#18) end here when their job was lost, and the cash deadline
 * (#24) adds its conditional updates; it is safe to run twice.
 */
export const processMaintenance: JobHandler = async (job, log, audit, token) => {
  switch (job.name) {
    case MAINTENANCE_JOBS.sweep: {
      const tempFiles = await sweepStep(() => sweepTempFiles(fileStore), 0);
      // Spec 0007: a plan stuck in preparation because its job was lost gets its job again.
      const prepares = await sweepStep(() => requeueStalePrepares(plansQueue), 0);
      // Spec 0012, AC-13: a Sold out site left with an Available plot (its row was locked when the plot freed) is
      // Launched again, and its open screens hear of it.
      const reopenSites = await sweepStep(() => reopenFreedSites(db, audit), [] as string[]);
      // Spec 0015, AC-6: allocations past their expiry end as `expired`, and their sites' open screens refresh.
      const allocations = await sweepStep(() => expireAllocations(db, audit), { expired: 0, siteIds: [] as string[] });
      // Spec 0016, AC-2: past due holds end here when their job was lost, and holds due soon get their job again.
      const holdSweep = await sweepStep(() => expireDueHolds(db, audit, { publisher, jobs: sweepJobs }), {
        expired: 0,
        armed: 0,
        errors: [] as string[],
      });
      const steps = { tempFiles, prepares, reopenSites, allocations, holds: holdSweep };
      const failedSteps = Object.entries(steps).flatMap(([name, step]) => (step.failed ? [name] : []));
      const reopened = reopenSites.value;
      const expired = allocations.value;
      const holds = holdSweep.value;
      const eventErrors = [
        ...(await announceReopened(reopened)),
        ...(await announceExpired(expired.siteIds)),
        ...holds.errors,
      ];
      log.set({
        sweep: {
          tempFilesRemoved: tempFiles.value,
          preparesRequeued: prepares.value,
          sitesReopened: { count: reopened.length, ids: reopened },
          allocationsExpired: { count: expired.expired, siteIds: expired.siteIds },
          holdsExpired: holds.expired,
          holdsArmed: holds.armed,
          ...(eventErrors.length > 0 ? { eventErrors } : {}),
          ...(failedSteps.length > 0 ? { failedSteps } : {}),
        },
      });
      const errors = Object.values(steps).flatMap((step) => (step.failed ? [step.error] : []));
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, `sweep steps failed: ${failedSteps.join(", ")}`);
      return {
        tempFilesRemoved: tempFiles.value,
        preparesRequeued: prepares.value,
        sitesReopened: reopened.length,
        allocationsExpired: expired.expired,
        holdsExpired: holds.expired,
        holdsArmed: holds.armed,
      };
    }
    case MAINTENANCE_JOBS.orphanFiles: {
      const orphanFilesRemoved = await sweepOrphanFiles(db, fileStore);
      log.set({ sweep: { orphanFilesRemoved } });
      return { orphanFilesRemoved };
    }
    case MAINTENANCE_JOBS.auditExport: {
      const result = await exportAuditEntries(db, { dir: auditDir, log, audit });
      return { exported: result.exported, failed: result.failed, backlog: result.backlog };
    }
    case MAINTENANCE_JOBS.auditVerify: {
      // Yesterday in India time (AC-12); a failure is an error level log for monitoring (#29).
      const report = await verifyAuditTrail(db, auditDir, previousIndiaDay(new Date()));
      log.set({ auditVerify: { ok: report.ok, lines: report.lines, counts: report.counts } });
      if (!report.ok)
        log.error("audit verify found breaks, changes, or gaps", { auditVerify: { report: formatReport(report) } });
      return { ok: report.ok, counts: report.counts };
    }
    case MAINTENANCE_JOBS.pricesTakeEffect:
      return processPriceTakeEffect(job, log, token);
    case MAINTENANCE_JOBS.delayedPing: {
      const { dueAt } = job.data as DelayedPingData;
      const lateMs = Date.now() - Date.parse(dueAt);
      log.set({ ping: { dueAt, lateMs } });
      return { dueAt, lateMs };
    }
    default:
      throw new Error(`Unknown maintenance job: ${job.name}`);
  }
};
