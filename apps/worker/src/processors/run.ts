import type { QueueName } from "@site-saathi/api/lib/jobs";
import type { AuditContext } from "@site-saathi/db";
import { DelayedError, type Job } from "bullmq";
import { createLogger, type AuditableLogger } from "evlog";

export type JobLogger = AuditableLogger<Record<string, unknown>>;

/**
 * `audit` labels the job's writes: pass it to auditedTransaction for every write (spec 0006). `token` is the
 * worker's lock on the job, which `job.moveToDelayed` needs (spec 0010: a switch over that woke early).
 */
export type JobHandler = (job: Job, log: JobLogger, audit: AuditContext, token?: string) => Promise<unknown>;

/** The system actor of one job, `job:<queue>:<name>` (spec 0006). */
export function jobAuditContext(queue: QueueName, name: string): AuditContext {
  const actorId = `job:${queue}:${name}`;
  return { actorType: "system", actorId, action: actorId };
}

/**
 * Wraps a handler so every job run emits one wide event, success or failure. A job that moved itself
 * back to delayed (BullMQ's `DelayedError`) is not a failure: its outcome reads `delayed`.
 */
export function withJobLogger(queue: QueueName, handler: JobHandler) {
  return async (job: Job, token?: string) => {
    const log = createLogger<Record<string, unknown>>({
      queue,
      job: { id: job.id, name: job.name, attempt: job.attemptsMade + 1 },
    });
    try {
      const result = await handler(job, log, jobAuditContext(queue, job.name), token);
      log.set({ outcome: "completed" });
      return result;
    } catch (error) {
      if (error instanceof DelayedError) {
        log.set({ outcome: "delayed" });
        throw error;
      }
      log.error(error instanceof Error ? error : new Error(String(error)));
      throw error;
    } finally {
      log.emit();
    }
  };
}
