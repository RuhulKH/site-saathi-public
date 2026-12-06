import type { AuditContext } from "@site-saathi/db";
import { DelayedError, type Job } from "bullmq";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { processHolds } from "./holds";
import type { JobLogger } from "./run";

// The `holds.expire` job (spec 0016, AC-2). Postgres and Valkey stand behind fakes here: expire.pg.test.ts runs
// expireHold and publishExpiry against real Postgres.

const services = vi.hoisted(() => ({ db: { client: "worker" }, publisher: { client: "publisher" } }));
vi.mock("../services", () => services);

const expire = vi.hoisted(() => ({
  expireHold: vi.fn(),
  publishExpiry: vi.fn<(...args: unknown[]) => Promise<string[]>>(async () => []),
}));
vi.mock("@site-saathi/api/modules/bookings/expire", () => expire);

const TENANT = "01a17293-46c8-7292-99f1-495712c09101";
const SITE = "01a17293-46c8-7292-99f1-495712c09201";
const HOLD = "01a17293-46c8-7292-99f1-495712c09301";
const PLOT = { id: "01a17293-46c8-7292-99f1-495712c09401", number: "7", status: "available", statusVersion: 3 };
const AUDIT: AuditContext = {
  actorType: "system",
  actorId: "job:holds:holds.expire",
  action: "job:holds:holds.expire",
};
const at = (iso: string) => new Date(iso);

const jobOf = (name = "holds.expire") =>
  ({
    id: `hold-${HOLD}-expire-1`,
    name,
    attemptsMade: 0,
    data: { tenantId: TENANT, siteId: SITE, holdId: HOLD },
    moveToDelayed: vi.fn(async () => {}),
  }) as unknown as Job & { moveToDelayed: ReturnType<typeof vi.fn> };
const recordingLog = () => ({ set: vi.fn(), warn: vi.fn(), error: vi.fn() });
const run = (job: Job, log: ReturnType<typeof recordingLog>, token = "token-1") =>
  processHolds(job, log as unknown as JobLogger, AUDIT, token);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at("2026-11-29T10:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("holds.expire (spec 0016, AC-2)", () => {
  it("ends the hold under the job's actor, publishes after commit, and logs ids and how late it ran", async () => {
    expire.expireHold.mockResolvedValue({
      outcome: "expired",
      plot: PLOT,
      expiresAt: at("2026-11-29T10:00:00.000Z"),
      endedAt: at("2026-11-29T10:00:00.180Z"),
    });
    const log = recordingLog();

    expect(await run(jobOf(), log)).toEqual({ outcome: "expired", lateMs: 180 });

    expect(expire.expireHold).toHaveBeenCalledWith(services.db, AUDIT, {
      tenantId: TENANT,
      siteId: SITE,
      holdId: HOLD,
    });
    expect(expire.publishExpiry).toHaveBeenCalledWith(services.publisher, SITE, PLOT);
    expect(log.set).toHaveBeenCalledWith({
      hold: { holdId: HOLD, siteId: SITE, by: "job", plotId: PLOT.id, outcome: "expired", lateMs: 180 },
    });
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("warns when it ended the hold more than a second late, and logs events that did not go out", async () => {
    expire.expireHold.mockResolvedValue({
      outcome: "expired",
      plot: PLOT,
      expiresAt: at("2026-11-29T10:00:00.000Z"),
      endedAt: at("2026-11-29T10:00:01.500Z"),
    });
    expire.publishExpiry.mockResolvedValueOnce(["connection closed"]);
    const log = recordingLog();

    await run(jobOf(), log);

    expect(log.set).toHaveBeenCalledWith({
      hold: expect.objectContaining({ lateMs: 1500, eventErrors: ["connection closed"] }),
    });
    expect(log.warn).toHaveBeenCalledWith("hold expired late", { hold: { holdId: HOLD, lateMs: 1500 } });
  });

  it("moves itself back by the time Postgres says is left when it woke early, and never completes", async () => {
    expire.expireHold.mockResolvedValue({
      outcome: "not_due",
      expiresAt: at("2026-11-29T12:00:00.000Z"),
      now: at("2026-11-29T11:59:59.400Z"),
    });
    const job = jobOf();
    const log = recordingLog();

    await expect(run(job, log)).rejects.toBeInstanceOf(DelayedError);

    // 600 ms left on Postgres's clock, counted from the worker's own clock.
    expect(job.moveToDelayed).toHaveBeenCalledWith(at("2026-11-29T10:00:00.600Z").getTime(), "token-1");
    expect(expire.publishExpiry).not.toHaveBeenCalled();
    expect(log.set).toHaveBeenCalledWith({
      hold: { holdId: HOLD, siteId: SITE, by: "job", outcome: "not_due", earlyMs: 600 },
    });
  });

  it("fails loudly when it woke early with no job token to move itself with", async () => {
    expire.expireHold.mockResolvedValue({
      outcome: "not_due",
      expiresAt: at("2026-11-29T12:00:00.000Z"),
      now: at("2026-11-29T11:00:00.000Z"),
    });

    await expect(processHolds(jobOf(), recordingLog() as unknown as JobLogger, AUDIT)).rejects.toThrow("no job token");
  });

  it("does nothing more for a hold that already ended", async () => {
    expire.expireHold.mockResolvedValue({ outcome: "already_ended" });
    const log = recordingLog();

    expect(await run(jobOf(), log)).toEqual({ outcome: "already_ended" });
    expect(expire.publishExpiry).not.toHaveBeenCalled();
    expect(log.set).toHaveBeenCalledWith({ hold: { holdId: HOLD, siteId: SITE, by: "job", outcome: "already_ended" } });
  });

  it("refuses a job it does not know", async () => {
    await expect(run(jobOf("holds.unknown"), recordingLog())).rejects.toThrow("Unknown holds job: holds.unknown");
    expect(expire.expireHold).not.toHaveBeenCalled();
  });
});
