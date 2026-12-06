import { expireHold, publishExpiry } from "@site-saathi/api/modules/bookings/expire";
import { HOLD_EXPIRE_JOB, type HoldExpireData } from "@site-saathi/api/modules/bookings/jobs";
import { DelayedError } from "bullmq";

import { db, publisher } from "../services";
import type { JobHandler } from "./run";

/** Above this, an expiry on the job path logs at warn level, for #29's monitoring (spec 0016, Observability). */
const LATE_WARN_MS = 1000;

/**
 * `holds.expire` (spec 0016, AC-2): ends the hold at its deadline, then frees its plot on every open screen. Woken
 * before the deadline on Postgres's clock (the clocks differ, or a token or an extension moved the deadline later), it
 * moves itself back by the time still left and throws `DelayedError`, the worker's convention: it never completes as
 * `not_due`, because a completed job keeps its id for a day and would absorb the sweep's arming add.
 */
export const processHolds: JobHandler = async (job, log, audit, token) => {
  if (job.name !== HOLD_EXPIRE_JOB) throw new Error(`Unknown holds job: ${job.name}`);
  const data = job.data as HoldExpireData;
  const fields = { holdId: data.holdId, siteId: data.siteId, by: "job" };
  const result = await expireHold(db, audit, data);

  if (result.outcome === "not_due") {
    if (!token) throw new Error("holds.expire: woke early with no job token to delay with");
    const earlyMs = result.expiresAt.getTime() - result.now.getTime();
    log.set({ hold: { ...fields, outcome: result.outcome, earlyMs } });
    // The time left on Postgres's clock, counted from the worker's, so a clock difference cannot wake it early again.
    await job.moveToDelayed(Date.now() + earlyMs, token);
    throw new DelayedError();
  }
  if (result.outcome === "already_ended") {
    log.set({ hold: { ...fields, outcome: result.outcome } });
    return { outcome: result.outcome };
  }

  const lateMs = result.endedAt.getTime() - result.expiresAt.getTime();
  const eventErrors = await publishExpiry(publisher, data.siteId, result.plot);
  log.set({
    hold: {
      ...fields,
      plotId: result.plot.id,
      outcome: result.outcome,
      lateMs,
      ...(eventErrors.length > 0 ? { eventErrors } : {}),
    },
  });
  if (lateMs > LATE_WARN_MS) log.warn("hold expired late", { hold: { holdId: data.holdId, lateMs } });
  return { outcome: result.outcome, lateMs };
};
