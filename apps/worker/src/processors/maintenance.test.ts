import type { VerifyReport } from "@site-saathi/api/audit/verify";
import type { AuditContext } from "@site-saathi/db";
import type { Job } from "bullmq";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MAINTENANCE_JOBS, MAINTENANCE_SCHEDULERS } from "../jobs";
import { processMaintenance } from "./maintenance";
import type { JobLogger } from "./run";

// The audit jobs on the maintenance queue (spec 0006, AC-11, AC-12), the minute sweep's site step (spec 0012,
// AC-13), its allocation expiry step (spec 0015, AC-6), and its hold step (spec 0016, AC-2). Postgres, Valkey, and the
// folder stand behind fakes here: audit-export.pg.test.ts runs the export and verify themselves, sites.pg.test.ts,
// allocations.pg.test.ts, and expire.pg.test.ts the sweep's statements.

const services = vi.hoisted(() => ({
  db: { client: "worker" },
  auditDir: "/data/audit",
  fileStore: {},
  plansQueue: {},
  publisher: { client: "publisher" },
  sweepJobs: { client: "sweep-jobs" },
}));
vi.mock("../services", () => services);

const verifyAuditTrail = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<VerifyReport>>());
vi.mock("@site-saathi/api/audit/verify", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@site-saathi/api/audit/verify")>()),
  verifyAuditTrail,
}));

const exportAuditEntries = vi.hoisted(() => vi.fn());
vi.mock("./audit-export", () => ({ exportAuditEntries }));

const sweep = vi.hoisted(() => ({
  sweepTempFiles: vi.fn(async () => 0),
  requeueStalePrepares: vi.fn(async () => 0),
  reopenFreedSites: vi.fn<(...args: unknown[]) => Promise<string[]>>(async () => []),
  expireAllocations: vi.fn<(...args: unknown[]) => Promise<{ expired: number; siteIds: string[] }>>(async () => ({
    expired: 0,
    siteIds: [],
  })),
  publishSiteEvent: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
  expireDueHolds: vi.fn<(...args: unknown[]) => Promise<{ expired: number; armed: number; errors: string[] }>>(
    async () => ({ expired: 0, armed: 0, errors: [] }),
  ),
}));
vi.mock("@site-saathi/api/modules/files/sweep", () => ({ sweepTempFiles: sweep.sweepTempFiles }));
vi.mock("./plans", () => ({ requeueStalePrepares: sweep.requeueStalePrepares }));
vi.mock("@site-saathi/api/modules/sites/sweep", () => ({ reopenFreedSites: sweep.reopenFreedSites }));
vi.mock("@site-saathi/api/modules/allocations/sweep", () => ({ expireAllocations: sweep.expireAllocations }));
vi.mock("@site-saathi/api/modules/bookings/expire", () => ({ expireDueHolds: sweep.expireDueHolds }));
vi.mock("@site-saathi/api/lib/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@site-saathi/api/lib/events")>()),
  publishSiteEvent: sweep.publishSiteEvent,
}));

const AUDIT: AuditContext = {
  actorType: "system",
  actorId: "job:maintenance:audit:verify",
  action: "job:maintenance:audit:verify",
};
const COUNTS = {
  break: 0,
  changed: 0,
  missing_in_postgres: 0,
  missing_from_file: 0,
  crash_replay: 0,
  torn_last_line: 0,
};

const jobNamed = (name: string) => ({ id: "1", name, attemptsMade: 0, data: {} }) as unknown as Job;
const recordingLog = () => ({ set: vi.fn(), warn: vi.fn(), error: vi.fn() });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // 2:00 on 27 Oct in India, when the nightly scheduler fires.
  vi.setSystemTime(new Date("2026-10-26T20:30:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("the nightly audit:verify job (AC-12)", () => {
  it("checks the previous day in India time, against the worker's database and audit folder", async () => {
    verifyAuditTrail.mockResolvedValue({
      files: ["2026-10-26.jsonl"],
      lines: 12,
      counts: COUNTS,
      findings: [],
      ok: true,
    });
    const log = recordingLog();

    const result = await processMaintenance(jobNamed(MAINTENANCE_JOBS.auditVerify), log as unknown as JobLogger, AUDIT);

    expect(verifyAuditTrail).toHaveBeenCalledWith(services.db, "/data/audit", {
      fromDate: "2026-10-25",
      toDate: "2026-10-26",
      recordedFrom: new Date("2026-10-25T18:30:00.000Z"),
      recordedTo: new Date("2026-10-26T18:30:00.000Z"),
    });
    expect(result).toEqual({ ok: true, counts: COUNTS });
    expect(log.error).not.toHaveBeenCalled();
  });

  it("logs a failed check at error level with the report, ids only, so monitoring sees it", async () => {
    const counts = { ...COUNTS, changed: 1 };
    verifyAuditTrail.mockResolvedValue({
      files: ["2026-10-26.jsonl"],
      lines: 12,
      counts,
      findings: [{ kind: "changed", file: "2026-10-26.jsonl", line: 4, auditEventId: "e4" }],
      ok: false,
    });
    const log = recordingLog();

    const result = await processMaintenance(jobNamed(MAINTENANCE_JOBS.auditVerify), log as unknown as JobLogger, AUDIT);

    expect(result).toEqual({ ok: false, counts });
    expect(log.error).toHaveBeenCalledWith("audit verify found breaks, changes, or gaps", {
      auditVerify: { report: expect.stringContaining("  - changed 2026-10-26.jsonl:4 entry e4") },
    });
  });
});

describe("the audit:export job (AC-11)", () => {
  it("exports with the job's own audit context and the worker's folder, and reports what it did", async () => {
    exportAuditEntries.mockResolvedValue({ exported: 3, failed: false, lastHash: "h", lowWaterSeq: 9n, backlog: 0 });
    const log = recordingLog();
    const audit: AuditContext = {
      actorType: "system",
      actorId: "job:maintenance:audit:export",
      action: "job:maintenance:audit:export",
    };

    const result = await processMaintenance(jobNamed(MAINTENANCE_JOBS.auditExport), log as unknown as JobLogger, audit);

    expect(exportAuditEntries).toHaveBeenCalledWith(services.db, { dir: "/data/audit", log, audit });
    expect(result).toEqual({ exported: 3, failed: false, backlog: 0 });
  });
});

describe("the minute sweep's site step (spec 0012, AC-13)", () => {
  const SITE_A = "01a17293-46c8-7292-99f1-495712c09227";
  const SITE_B = "01a17293-46c8-7292-99f1-495712c09228";
  const SWEEP: AuditContext = {
    actorType: "system",
    actorId: "job:maintenance:sweep",
    action: "job:maintenance:sweep",
  };
  const run = (log: ReturnType<typeof recordingLog>) =>
    processMaintenance(jobNamed(MAINTENANCE_JOBS.sweep), log as unknown as JobLogger, SWEEP);

  it("moves Sold out sites with an Available plot back to Launched under the job's actor, and tells their screens", async () => {
    sweep.reopenFreedSites.mockResolvedValue([SITE_A, SITE_B]);
    const log = recordingLog();

    expect(await run(log)).toEqual({
      tempFilesRemoved: 0,
      preparesRequeued: 0,
      sitesReopened: 2,
      allocationsExpired: 0,
      holdsExpired: 0,
      holdsArmed: 0,
    });
    expect(sweep.reopenFreedSites).toHaveBeenCalledWith(services.db, SWEEP);
    expect(sweep.publishSiteEvent.mock.calls).toEqual(
      [SITE_A, SITE_B].map((siteId) => [
        services.publisher,
        { type: "site.status_changed", siteId, status: "launched", at: "2026-10-26T20:30:00.000Z" },
      ]),
    );
    // Ids and counts only (spec 0012, Observability).
    expect(log.set).toHaveBeenCalledWith({
      sweep: {
        tempFilesRemoved: 0,
        preparesRequeued: 0,
        sitesReopened: { count: 2, ids: [SITE_A, SITE_B] },
        allocationsExpired: { count: 0, siteIds: [] },
        holdsExpired: 0,
        holdsArmed: 0,
      },
    });
  });

  // Spec 0016, AC-2: past due holds end under the job's actor, holds due soon get their job, and a failure is logged.
  it("ends past due holds and arms the ones due soon under the job's actor, logging counts and errors", async () => {
    sweep.reopenFreedSites.mockResolvedValue([]);
    sweep.expireDueHolds.mockResolvedValueOnce({ expired: 3, armed: 7, errors: ["valkey down"] });
    const log = recordingLog();

    expect(await run(log)).toMatchObject({ holdsExpired: 3, holdsArmed: 7 });
    expect(sweep.expireDueHolds).toHaveBeenCalledWith(services.db, SWEEP, {
      publisher: services.publisher,
      jobs: services.sweepJobs,
    });
    expect(log.set).toHaveBeenCalledWith({
      sweep: expect.objectContaining({ holdsExpired: 3, holdsArmed: 7, eventErrors: ["valkey down"] }),
    });
  });

  // Spec 0015, AC-6: expired allocations end under the job's actor, and each of their sites hears one event.
  it("ends expired allocations under the job's actor and sends one allocations.changed per site", async () => {
    sweep.reopenFreedSites.mockResolvedValue([]);
    sweep.expireAllocations.mockResolvedValueOnce({ expired: 5, siteIds: [SITE_A, SITE_B] });
    const log = recordingLog();

    expect(await run(log)).toMatchObject({ allocationsExpired: 5 });
    expect(sweep.expireAllocations).toHaveBeenCalledWith(services.db, SWEEP);
    expect(sweep.publishSiteEvent.mock.calls).toEqual(
      [SITE_A, SITE_B].map((siteId) => [
        services.publisher,
        { type: "allocations.changed", siteId, at: "2026-10-26T20:30:00.000Z" },
      ]),
    );
    expect(log.set).toHaveBeenCalledWith({
      sweep: expect.objectContaining({ allocationsExpired: { count: 5, siteIds: [SITE_A, SITE_B] } }),
    });
  });

  it("finishes when an event does not go out, and logs why", async () => {
    sweep.reopenFreedSites.mockResolvedValue([SITE_A]);
    sweep.publishSiteEvent.mockRejectedValueOnce(new Error("connection closed"));
    const log = recordingLog();

    expect(await run(log)).toMatchObject({ sitesReopened: 1 });
    expect(log.set).toHaveBeenCalledWith({
      sweep: expect.objectContaining({
        sitesReopened: { count: 1, ids: [SITE_A] },
        eventErrors: ["connection closed"],
      }),
    });
  });

  // Spec 0016, AC-2: a lost job costs at most a minute only if the hold step runs every minute, whatever else breaks.
  it("still ends holds when an earlier step throws, then fails the job with that error and names the step", async () => {
    sweep.reopenFreedSites.mockResolvedValue([]);
    sweep.sweepTempFiles.mockRejectedValueOnce(new Error("disk full"));
    sweep.expireDueHolds.mockResolvedValueOnce({ expired: 2, armed: 1, errors: [] });
    const log = recordingLog();

    await expect(run(log)).rejects.toThrow("disk full");
    expect(sweep.requeueStalePrepares).toHaveBeenCalled();
    expect(sweep.reopenFreedSites).toHaveBeenCalled();
    expect(sweep.expireAllocations).toHaveBeenCalled();
    expect(sweep.expireDueHolds).toHaveBeenCalled();
    expect(log.set).toHaveBeenCalledWith({
      sweep: expect.objectContaining({ holdsExpired: 2, holdsArmed: 1, failedSteps: ["tempFiles"] }),
    });
  });

  it("throws every failure together when more than one step fails", async () => {
    sweep.reopenFreedSites.mockRejectedValueOnce(new Error("site lock timeout"));
    sweep.expireAllocations.mockRejectedValueOnce(new Error("allocation lock timeout"));
    const log = recordingLog();

    const failure = await run(log).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors.map((error: Error) => error.message)).toEqual([
      "site lock timeout",
      "allocation lock timeout",
    ]);
    expect(sweep.expireDueHolds).toHaveBeenCalled();
    expect(log.set).toHaveBeenCalledWith({
      sweep: expect.objectContaining({ failedSteps: ["reopenSites", "allocations"] }),
    });
  });

  it("sends nothing when no site needed moving", async () => {
    sweep.reopenFreedSites.mockResolvedValue([]);

    expect(await run(recordingLog())).toMatchObject({ sitesReopened: 0 });
    expect(sweep.publishSiteEvent).not.toHaveBeenCalled();
  });
});

describe("the audit schedules (AC-11, AC-12)", () => {
  it("copies new entries every 10 seconds and checks the trail daily at 02:00 India time", () => {
    expect(MAINTENANCE_SCHEDULERS.auditExport).toEqual({ id: "audit-export", everyMs: 10_000 });
    expect(MAINTENANCE_SCHEDULERS.auditVerify).toEqual({
      id: "audit-verify",
      pattern: "0 2 * * *",
      tz: "Asia/Kolkata",
    });
  });

  it("gives every scheduler an id BullMQ accepts, with no colon", () => {
    for (const scheduler of Object.values(MAINTENANCE_SCHEDULERS)) expect(scheduler.id).not.toContain(":");
  });
});
