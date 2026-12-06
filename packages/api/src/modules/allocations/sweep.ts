import { auditedTransaction, type AuditContext, type Database } from "@site-saathi/db";

/**
 * The minute sweep's expiry pass (spec 0015, AC-6): every unended allocation past its expiry ends as `expired` by the
 * system, in one audited statement (`allocation.expire`, under the job's actor). Rows another transaction holds are
 * skipped (`SKIP LOCKED`): that writer ends them itself, or the next run does, and every access check already treats
 * them as not live meanwhile. Returns how many it ended and their sites, for one `allocations.changed` per site.
 */
export async function expireAllocations(
  db: Database,
  audit: AuditContext,
): Promise<{ expired: number; siteIds: string[] }> {
  const rows = await auditedTransaction(
    db,
    { ...audit, action: "allocation.expire" },
    (tx) => tx.$queryRaw<{ siteId: string }[]>`
      WITH ending AS (
        SELECT id FROM broker_allocation
        WHERE ended_at IS NULL AND expires_at <= now()
        ORDER BY id
        FOR UPDATE SKIP LOCKED
      )
      UPDATE broker_allocation AS a SET ended_at = now(), end_reason = 'expired', updated_at = now()
      FROM ending WHERE a.id = ending.id
      RETURNING a.site_id::text AS "siteId"`,
  );
  return { expired: rows.length, siteIds: [...new Set(rows.map((row) => row.siteId))] };
}
