import { setAuditContext, softDelete, type Transaction } from "@site-saathi/db";

import { userNames } from "../../access/users";
import { auditContextOf } from "../../index";
import { refuseWhenClosed } from "./closed";
import { OWNER_SELECT, profileOwnersOf, storedOwnersOf, type ProfileOwner, type StoredOwner } from "./profile";
import { fixedDecimal, ownersRefusalOf, type OwnersRefusal } from "./rules";
import type { OwnerRead, SetOwnersInput } from "./schema";
import { lockSiteForChange, logSites, type SitesContext } from "./status";

export type SetOwnersResult =
  | { outcome: "saved"; owners: ProfileOwner[] }
  /** Another save changed the list since the caller read it; nothing was written (AC-19). */
  | { outcome: "stale"; current: ProfileOwner[] }
  | OwnersRefusal
  /**
   * Spec 0014, AC-18: removing this owner would orphan their Owner share plots (or a plot Held from one), named here.
   * Turning their switch off is always allowed.
   */
  | { outcome: "owner_has_plots"; userId: string; plotNumbers: string[] };

type OwnerRow = SetOwnersInput["owners"][number];
type Counts = { kept: number; added: number; removed: number };

/** Whether a stored owner carries the same person, share (at 2 places), and switch. */
function sameOwner(stored: StoredOwner, other: Pick<OwnerRead, "userId" | "sharePct" | "canApproveReserved">) {
  return (
    stored.userId === other.userId &&
    stored.sharePct === fixedDecimal(other.sharePct, 2) &&
    stored.canApproveReserved === other.canApproveReserved
  );
}

/** Whether the live rows are still the ones the caller read (AC-19): the same ids, each with the same values. */
function sameList(stored: readonly StoredOwner[], read: readonly OwnerRead[]): boolean {
  if (stored.length !== read.length) return false;
  const byId = new Map(read.map((row) => [row.id, row]));
  return stored.every((row) => {
    const other = byId.get(row.id);
    return other !== undefined && sameOwner(row, other);
  });
}

/** Which of these people hold a live land owner role on the site, read through the call's scoped client. */
async function landOwnersOf(tx: Transaction, userIds: readonly string[]): Promise<Set<string>> {
  const members = await tx.siteMember.findMany({
    where: { role: "land_owner", userId: { in: [...new Set(userIds)] } },
    select: { userId: true },
  });
  return new Set(members.map((member) => member.userId));
}

/**
 * The writes a valid list makes, matched by person: owners left out are soft deleted, kept owners whose share or
 * switch changed update in place, and new people insert. `site_owner_shares_total` checks the total once, at commit.
 */
async function writeList(
  tx: Transaction,
  scope: { tenantId: string; siteId: string; userId: string },
  stored: readonly StoredOwner[],
  rows: readonly OwnerRow[],
): Promise<Counts> {
  const next = new Map(rows.map((row) => [row.userId, row]));
  const removed = stored.filter((row) => !next.has(row.userId));
  for (const row of removed) {
    await softDelete(tx, "siteOwner", row.id, { tenantId: scope.tenantId, by: scope.userId });
  }
  for (const row of stored) {
    const changed = next.get(row.userId);
    if (changed && !sameOwner(row, changed)) {
      await tx.siteOwner.updateMany({
        where: { id: row.id },
        data: { sharePct: changed.sharePct, canApproveReserved: changed.canApproveReserved },
      });
    }
  }
  const storedUsers = new Set(stored.map((row) => row.userId));
  const added = rows.filter((row) => !storedUsers.has(row.userId));
  for (const row of added) {
    await tx.siteOwner.create({
      data: {
        tenantId: scope.tenantId,
        siteId: scope.siteId,
        userId: row.userId,
        sharePct: row.sharePct,
        canApproveReserved: row.canApproveReserved,
      },
      select: { id: true },
    });
  }
  return { kept: stored.length - removed.length, added: added.length, removed: removed.length };
}

/**
 * The first removed owner who still has a live plot that is Owner share for them, or Held with an active hold that
 * returns it to Owner share for them (AC-18), with those plots' numbers. Read under the site lock, which waits for
 * set aside saves and approvals (FOR SHARE), so no plot is tagged to a removed owner meanwhile.
 */
async function ownerWithPlots(
  tx: Transaction,
  scope: { tenantId: string; siteId: string },
  removed: readonly StoredOwner[],
): Promise<{ userId: string; plotNumbers: string[] } | null> {
  if (removed.length === 0) return null;
  const rows = await tx.$queryRaw<{ siteOwnerId: string; number: string }[]>`
    SELECT p.site_owner_id AS "siteOwnerId", p.number FROM plot p
    WHERE p.site_id = ${scope.siteId}::uuid AND p.tenant_id = ${scope.tenantId}::uuid AND p.deleted_at IS NULL
      AND p.site_owner_id = ANY(${removed.map((row) => row.id)}::uuid[])
      AND (p.status = 'owner_share' OR (p.status = 'held' AND EXISTS (
        SELECT 1 FROM hold h WHERE h.plot_id = p.id AND h.status = 'active' AND h.restore_status = 'owner_share')))
    ORDER BY p.sort_order, p.number`;
  const first = rows[0];
  const owner = first && removed.find((row) => row.id === first.siteOwnerId);
  if (!first || !owner) return null;
  return {
    userId: owner.userId,
    plotNumbers: rows.filter((row) => row.siteOwnerId === first.siteOwnerId).map((row) => row.number),
  };
}

/** Whether a failed save is the deferred `site_owner_shares_total` check, which the service's own check makes a bug. */
function isSharesTotalFailure(error: unknown): boolean {
  const cause = (error as { meta?: { driverAdapterError?: { cause?: { originalMessage?: string } } } })?.meta
    ?.driverAdapterError?.cause;
  return [cause?.originalMessage, error instanceof Error ? error.message : undefined].some((text) =>
    text?.includes("site_owner_shares_total"),
  );
}

/**
 * `sites.setOwners` (AC-9, AC-19): the whole owners list in one audited transaction labelled `site.set_owners`,
 * under the site row lock like every card save. A Closed site is `site_closed`; a list changed since the caller
 * read it is `stale` with the live rows; then the same person twice is `duplicate_owner` with the later row,
 * anyone without a live land owner role on the site `not_land_owner`, and shares not totalling exactly 100.00
 * `shares_not_100` with the total, adding whole hundredths, and removing an owner who still has Owner share plots
 * `owner_has_plots` (spec 0014, AC-18). An empty list saves. The deferred
 * `site_owner_shares_total` trigger checks the same total at commit; if it ever refuses, that is a bug, logged by
 * name with the site id and answered as INTERNAL_SERVER_ERROR. Names come through the access helper for users,
 * after the transaction, and never reach the logs.
 */
export async function setOwners(ctx: SitesContext, input: SetOwnersInput): Promise<SetOwnersResult> {
  const { siteId } = ctx.access;
  let counts: Counts | null = null;

  let result:
    | { outcome: "saved" | "stale"; rows: StoredOwner[] }
    | OwnersRefusal
    | { outcome: "owner_has_plots"; userId: string; plotNumbers: string[] };
  try {
    result = await ctx.db.$transaction(async (tx) => {
      await setAuditContext(tx, { ...auditContextOf(ctx.access, ctx.requestId), action: "site.set_owners" });
      const { status } = await lockSiteForChange(tx, ctx.access);
      refuseWhenClosed(status);
      const stored = storedOwnersOf(await tx.siteOwner.findMany({ select: OWNER_SELECT }));
      if (!sameList(stored, input.expected)) return { outcome: "stale" as const, rows: stored };

      const refusal = ownersRefusalOf(
        input.owners,
        await landOwnersOf(
          tx,
          input.owners.map((row) => row.userId),
        ),
      );
      if (refusal) return refusal;
      const listed = new Set(input.owners.map((row) => row.userId));
      const orphaning = await ownerWithPlots(
        tx,
        ctx.access,
        stored.filter((row) => !listed.has(row.userId)),
      );
      if (orphaning) return { outcome: "owner_has_plots" as const, ...orphaning };

      counts = await writeList(tx, ctx.access, stored, input.owners);
      return { outcome: "saved" as const, rows: storedOwnersOf(await tx.siteOwner.findMany({ select: OWNER_SELECT })) };
    });
  } catch (error) {
    if (isSharesTotalFailure(error)) {
      ctx.log?.error(error instanceof Error ? error : String(error), {
        sites: { action: "set_owners", siteId, brokenInvariant: "site_owner_shares_total" },
      });
    }
    throw error;
  }

  logSites(ctx, { action: "set_owners", siteId, ...(counts ?? {}), outcome: result.outcome });
  if (!("rows" in result)) return result;
  const owners = profileOwnersOf(
    result.rows,
    await userNames(
      ctx.resolver,
      result.rows.map((row) => row.userId),
    ),
  );
  return result.outcome === "saved" ? { outcome: "saved", owners } : { outcome: "stale", current: owners };
}
