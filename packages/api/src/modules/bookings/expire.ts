import { auditedTransaction, type AuditContext, type Database, type PlotStatus } from "@site-saathi/db";

import { publishSiteEvent } from "../../lib/events";
import type { JobProducer } from "../../lib/jobs";
import { liveKeys } from "../../lib/live";
import type { Valkey } from "../../lib/valkey";
import { holdsChangedEvent } from "./context";
import { HOLD_EXPIRE_JOB, holdExpireJobId, type HoldExpireData } from "./jobs";
import { SWEEP_ARM_AHEAD_MINUTES, SWEEP_EXPIRE_BATCH } from "./rules";
import { lockCustomer, lockPlots, lockSite, movePlot, plotEvent, releaseTargetOf, type PlotWrite } from "./steps";

// Spec 0016: a hold ends on its own at its deadline. The `holds.expire` job ends it at that instant, and the minute
// sweep catches anything a lost job missed. Both run `expireHold`, one conditional update in one short transaction.

/** What one expiry did. `endedAt` and `expiresAt` are Postgres's, so `lateMs` never depends on the worker's clock. */
export type ExpireOutcome =
  | { outcome: "expired"; plot: PlotWrite; expiresAt: Date; endedAt: Date }
  /** Still active with a deadline ahead (a token or an extension moved it, or the clocks differ). */
  | { outcome: "not_due"; expiresAt: Date; now: Date }
  /** Converted, released, or expired already: nothing was written. */
  | { outcome: "already_ended" };

/**
 * Ends one hold as `expired` once its deadline has passed (spec 0016, AC-2), in an audited transaction under the job's
 * system actor with action `hold.expire`. It takes the locks every hold path takes, in the same order (site, buyer,
 * plot), so a booking, a release, or a token on the same hold runs wholly before or after it, and Mark sold out waits
 * for it. The plot returns to Available, or to the set aside status the hold came from (spec 0014); the hold keeps its
 * buyer and broker. A hold whose deadline is still ahead is `not_due`; one that already ended is left alone.
 */
export async function expireHold(
  db: Database,
  audit: AuditContext,
  { tenantId, siteId, holdId }: HoldExpireData,
): Promise<ExpireOutcome> {
  const scope = { tenantId, siteId };
  const by = audit.actorId;
  return auditedTransaction(db, { ...audit, action: "hold.expire" }, async (tx) => {
    const [hold] = await tx.$queryRaw<{ customerId: string; plotId: string }[]>`
      SELECT customer_id AS "customerId", plot_id AS "plotId" FROM hold
      WHERE id = ${holdId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid`;
    // Holds are never deleted, so a job naming a hold that is not there carries the wrong scope.
    if (!hold) throw new Error(`holds.expire: hold ${holdId} is not on site ${siteId}`);
    await lockSite(tx, scope, { gate: false });
    await lockCustomer(tx, scope, hold.customerId);
    await lockPlots(tx, scope, [hold.plotId]);

    const [ended] = await tx.$queryRaw<{ restoreStatus: PlotStatus | null; expiresAt: Date; endedAt: Date }[]>`
      UPDATE hold
      SET status = 'expired', ended_at = date_trunc('milliseconds', clock_timestamp()), ended_by = ${by},
        updated_at = now(), updated_by = ${by}
      WHERE id = ${holdId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
        AND status = 'active' AND expires_at <= clock_timestamp()
      RETURNING restore_status AS "restoreStatus", expires_at AS "expiresAt", ended_at AS "endedAt"`;
    if (!ended) {
      const [current] = await tx.$queryRaw<{ status: string; expiresAt: Date | null; now: Date }[]>`
        SELECT status::text AS status, expires_at AS "expiresAt", date_trunc('milliseconds', clock_timestamp()) AS now
        FROM hold WHERE id = ${holdId}::uuid`;
      return current?.status === "active" && current.expiresAt
        ? { outcome: "not_due", expiresAt: current.expiresAt, now: current.now }
        : { outcome: "already_ended" };
    }

    const write = await movePlot(tx, scope, {
      plotId: hold.plotId,
      from: "held",
      to: releaseTargetOf(ended),
      by,
    });
    // An active hold on a plot that is not held: the invariant broke. Roll back; the caller logs it as an error.
    if (!write) throw new Error(`holds.expire: the plot of active hold ${holdId} is not held`);
    return { outcome: "expired", plot: write, expiresAt: ended.expiresAt, endedAt: ended.endedAt };
  });
}

/**
 * After an expiry commits: drop the site's cached snapshot, then publish the plot's new status and `holds.changed`
 * (AC-2, AC-15). Failures are returned for the log and never thrown: the expiry already committed, and a retried job
 * would only find it ended, so it could not publish again; open screens catch up from the next snapshot.
 */
export async function publishExpiry(publisher: Valkey, siteId: string, plot: PlotWrite): Promise<string[]> {
  const errors: string[] = [];
  const attempt = (work: Promise<unknown>) =>
    work.catch((error: unknown) => errors.push(error instanceof Error ? error.message : String(error)));
  await attempt(publisher.del(liveKeys.snapshot(siteId)));
  await attempt(publishSiteEvent(publisher, plotEvent(siteId, plot)));
  await attempt(publishSiteEvent(publisher, holdsChangedEvent(siteId)));
  return errors;
}

/** What the sweep's hold pass did, for its wide event. Ids and counts only. */
export type HoldSweep = { expired: number; armed: number; errors: string[] };

/**
 * The minute sweep's hold pass (AC-2): ends up to `SWEEP_EXPIRE_BATCH` past due holds, earliest first, each through
 * `expireHold` in its own transaction, publishing as the job would. Then it adds the `holds.expire` job of every active
 * hold due within `SWEEP_ARM_AHEAD_MINUTES`, under the same id, so a job already there absorbs it and a lost enqueue,
 * a flushed Valkey, or a hold from before spec 0016 still ends on time. One hold's failure never stops the rest.
 */
export async function expireDueHolds(
  db: Database,
  audit: AuditContext,
  { publisher, jobs }: { publisher: Valkey; jobs: JobProducer },
): Promise<HoldSweep> {
  const errors: string[] = [];
  const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

  const due = await db.$queryRaw<HoldExpireData[]>`
    SELECT id AS "holdId", tenant_id AS "tenantId", site_id AS "siteId" FROM hold
    WHERE status = 'active' AND expires_at <= clock_timestamp()
    ORDER BY expires_at, id
    LIMIT ${SWEEP_EXPIRE_BATCH}`;
  let expired = 0;
  for (const target of due) {
    try {
      const result = await expireHold(db, audit, target);
      if (result.outcome !== "expired") continue;
      expired += 1;
      errors.push(...(await publishExpiry(publisher, target.siteId, result.plot)));
    } catch (error) {
      errors.push(message(error));
    }
  }

  const soon = await db.$queryRaw<(HoldExpireData & { expiresAt: Date; now: Date })[]>`
    SELECT id AS "holdId", tenant_id AS "tenantId", site_id AS "siteId", expires_at AS "expiresAt",
      date_trunc('milliseconds', clock_timestamp()) AS now
    FROM hold
    WHERE status = 'active'
      AND expires_at <= clock_timestamp() + make_interval(mins => ${SWEEP_ARM_AHEAD_MINUTES}::int)
    ORDER BY expires_at, id`;
  const armed = await Promise.allSettled(
    soon.map(({ expiresAt, now, ...data }) =>
      jobs.add("holds", HOLD_EXPIRE_JOB, data, holdExpireJobId(data.holdId, expiresAt), {
        delayMs: expiresAt.getTime() - now.getTime(),
      }),
    ),
  );
  for (const result of armed) if (result.status === "rejected") errors.push(message(result.reason));

  return { expired, armed: armed.filter((result) => result.status === "fulfilled").length, errors };
}
