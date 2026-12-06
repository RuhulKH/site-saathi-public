import { jobId } from "../../lib/jobs";

/**
 * The `holds` job that ends a hold at its deadline (spec 0016, AC-2). The server enqueues it after every commit that
 * starts a hold or moves its deadline; the worker runs it, and the minute sweep arms it again or ends the hold itself.
 */
export const HOLD_EXPIRE_JOB = "holds.expire";

/** Scope comes from the procedure that enqueued it, never from a user. */
export type HoldExpireData = { tenantId: string; siteId: string; holdId: string };

/**
 * `hold-<holdId>-expire-<ms>`: each deadline gets its own job, so a token or an extension that moves it later enqueues
 * a fresh one, and a repeated enqueue of the same deadline collapses into the job already there.
 */
export const holdExpireJobId = (holdId: string, expiresAt: Date) =>
  jobId("hold", holdId, "expire", expiresAt.getTime());
