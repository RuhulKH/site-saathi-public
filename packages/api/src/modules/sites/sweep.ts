import { auditedTransaction, type AuditContext, type Database } from "@site-saathi/db";

/**
 * The minute sweep's safety net (spec 0012, AC-13): every Sold out site with a live Available plot moves to Launched.
 * The plot trigger does this inside the freeing transaction, but skips a site row another transaction holds (`SKIP
 * LOCKED`), and a future path might free a plot without locking the site first. One conditional UPDATE, audited as
 * `site.auto_reopen` under the job's actor; a site closed meanwhile fails its status recheck and stays. Returns the
 * ids it moved, for their live events.
 */
export async function reopenFreedSites(db: Database, audit: AuditContext): Promise<string[]> {
  const rows = await auditedTransaction(
    db,
    { ...audit, action: "site.auto_reopen" },
    (tx) => tx.$queryRaw<{ id: string }[]>`
      UPDATE site s SET status = 'launched', status_changed_at = now(), updated_at = now()
      WHERE s.status = 'sold_out' AND s.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM plot p WHERE p.site_id = s.id AND p.status = 'available' AND p.deleted_at IS NULL)
      RETURNING s.id::text AS id`,
  );
  return rows.map((row) => row.id);
}
