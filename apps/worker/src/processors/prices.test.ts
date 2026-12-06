import { DelayedError, type Job } from "bullmq";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MAINTENANCE_JOBS } from "../jobs";
import { processMaintenance } from "./maintenance";
import type { JobLogger } from "./run";

// The scheduled switch over (spec 0010, AC-7). Postgres and Valkey stand behind fakes here.

const services = vi.hoisted(() => ({
  db: { $queryRaw: vi.fn() },
  publisher: { publish: vi.fn(async () => 1) },
  auditDir: "/data/audit",
  fileStore: {},
  plansQueue: {},
  sweepJobs: {},
}));
vi.mock("../services", () => services);

const SITE = "01a17293-46c8-7292-99f1-495712c09201";
const LIST = "01a17293-46c8-7292-99f1-495712c09801";
const AUDIT = { actorType: "system" as const, actorId: "job:maintenance:prices.take_effect", action: "x" };

const jobOf = () =>
  ({
    id: `price-list-effective-${LIST}`,
    name: MAINTENANCE_JOBS.pricesTakeEffect,
    attemptsMade: 0,
    data: { siteId: SITE, priceListId: LIST },
    moveToDelayed: vi.fn(async () => {}),
  }) as unknown as Job & { moveToDelayed: ReturnType<typeof vi.fn> };
const recordingLog = () => ({ set: vi.fn(), warn: vi.fn(), error: vi.fn() }) as unknown as JobLogger;
const at = (iso: string) => new Date(iso);

afterEach(() => {
  vi.clearAllMocks();
});

describe("prices.take_effect (spec 0010, AC-7)", () => {
  it("tells the site's screens the version is in force once Postgres's clock reaches it", async () => {
    services.db.$queryRaw.mockResolvedValue([
      { status: "published", effectiveFrom: at("2026-11-24T10:00:00.000Z"), now: at("2026-11-24T10:00:00.250Z") },
    ]);
    const log = recordingLog();

    await expect(processMaintenance(jobOf(), log, AUDIT, "token-1")).resolves.toEqual({
      result: "emitted",
      lateMs: 250,
    });

    expect(services.publisher.publish).toHaveBeenCalledWith(
      `site:${SITE}:events`,
      JSON.stringify({
        type: "prices.changed",
        siteId: SITE,
        priceListId: LIST,
        scope: "in_force",
        at: "2026-11-24T10:00:00.250Z",
      }),
    );
    expect(log.set).toHaveBeenCalledWith({ prices: { priceListId: LIST, result: "emitted", lateMs: 250 } });
  });

  it("does nothing for a version withdrawn before its time", async () => {
    services.db.$queryRaw.mockResolvedValue([
      { status: "withdrawn", effectiveFrom: at("2026-11-24T10:00:00.000Z"), now: at("2026-11-24T10:00:01.000Z") },
    ]);

    await expect(processMaintenance(jobOf(), recordingLog(), AUDIT, "token-1")).resolves.toEqual({
      result: "withdrawn",
    });
    expect(services.publisher.publish).not.toHaveBeenCalled();
  });

  it("moves itself back to delayed when it woke before the version's time", async () => {
    services.db.$queryRaw.mockResolvedValue([
      { status: "published", effectiveFrom: at("2026-11-24T10:00:05.000Z"), now: at("2026-11-24T10:00:04.000Z") },
    ]);
    const job = jobOf();

    await expect(processMaintenance(job, recordingLog(), AUDIT, "token-1")).rejects.toBeInstanceOf(DelayedError);
    expect(job.moveToDelayed).toHaveBeenCalledWith(at("2026-11-24T10:00:05.000Z").getTime(), "token-1");
    expect(services.publisher.publish).not.toHaveBeenCalled();
  });
});
