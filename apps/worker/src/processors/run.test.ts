import type { AuditContext } from "@site-saathi/db";
import { DelayedError, type Job } from "bullmq";
import { describe, expect, it } from "vitest";

import { jobAuditContext, withJobLogger, type JobHandler } from "./run";

const jobNamed = (name: string) => ({ id: "7", name, attemptsMade: 0, data: {} }) as unknown as Job;

describe("jobAuditContext (spec 0006, AC-5)", () => {
  it("names a job's writes as the system actor job:<queue>:<name>, with the same action", () => {
    expect(jobAuditContext("maintenance", "files:sweep-orphans")).toEqual({
      actorType: "system",
      actorId: "job:maintenance:files:sweep-orphans",
      action: "job:maintenance:files:sweep-orphans",
    });
  });
});

describe("withJobLogger", () => {
  it("hands each run the audit context of its own queue and job name", async () => {
    const seen: AuditContext[] = [];
    const handler: JobHandler = async (_job, _log, audit) => {
      seen.push(audit);
      return "done";
    };
    const run = withJobLogger("maintenance", handler);

    await expect(run(jobNamed("audit:export"))).resolves.toBe("done");
    await run(jobNamed("audit:verify"));

    expect(seen.map((audit) => audit.actorId)).toEqual([
      "job:maintenance:audit:export",
      "job:maintenance:audit:verify",
    ]);
  });

  it("passes a failing job's error on, so BullMQ still sees the failure", async () => {
    const run = withJobLogger("maintenance", async () => {
      throw new Error("disk full");
    });

    await expect(run(jobNamed("audit:export"))).rejects.toThrow("disk full");
  });

  // Spec 0010: a switch over that woke early moves itself back to delayed with the worker's token.
  it("hands the job token on, and passes a DelayedError on as BullMQ's reschedule", async () => {
    const tokens: (string | undefined)[] = [];
    const run = withJobLogger("maintenance", async (_job, _log, _audit, token) => {
      tokens.push(token);
      throw new DelayedError();
    });

    await expect(run(jobNamed("prices.take_effect"), "lock-token")).rejects.toBeInstanceOf(DelayedError);
    expect(tokens).toEqual(["lock-token"]);
  });
});
