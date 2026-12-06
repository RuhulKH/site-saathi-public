import { setAuditContext, softDelete, type Transaction } from "@site-saathi/db";

import { notFound } from "../../access/errors";
import { auditContextOf } from "../../index";
import { MapError } from "../maps/errors";
import { dateColumnOf, type CalendarDate } from "../payments/dates";
import { todayOf } from "../payments/ledger";
import { refuseWhenClosed } from "./closed";
import { APPROVAL_SELECT, profileApprovalsOf, type ProfileApproval } from "./profile";
import { approvalRefusalOf, type ApprovalRefusal } from "./rules";
import type { ApprovalRead, SetApprovalsInput } from "./schema";
import { lockSiteForChange, logSites, type SitesContext } from "./status";

export type SetApprovalsResult =
  | { outcome: "saved"; approvals: ProfileApproval[] }
  /** Another save changed the list since the caller read it; nothing was written (AC-19). */
  | { outcome: "stale"; current: ProfileApproval[] }
  | ApprovalRefusal;

type ApprovalRow = SetApprovalsInput["approvals"][number];

const FIELDS = ["kind", "label", "number", "issuedOn", "expiresOn"] as const;

/** Whether two approvals carry the same values, ignoring the expiry words. */
function sameApproval(a: ApprovalRead | ProfileApproval | ApprovalRow, b: ApprovalRead | ProfileApproval): boolean {
  return FIELDS.every((field) => a[field] === b[field]);
}

/** Whether the live rows are still the ones the caller read (AC-19): the same ids, each with the same values. */
function sameList(stored: readonly ProfileApproval[], read: readonly ApprovalRead[]): boolean {
  if (stored.length !== read.length) return false;
  const byId = new Map(read.map((row) => [row.id, row]));
  return stored.every((row) => {
    const other = byId.get(row.id);
    return other !== undefined && sameApproval(row, other);
  });
}

const dateOf = (date: CalendarDate | null) => (date === null ? null : dateColumnOf(date));

/**
 * The writes a valid list makes, in an order the partial unique indexes allow: removed rows are soft deleted first,
 * so a new RERA row can replace one; then changed rows update; then new rows insert. When own approvals trade
 * labels, each changing label first takes its row's id, which no label can repeat, so no step meets the other's.
 */
async function writeList(
  tx: Transaction,
  scope: { tenantId: string; siteId: string; userId: string },
  stored: readonly ProfileApproval[],
  rows: readonly ApprovalRow[],
): Promise<{ kept: number; added: number; removed: number }> {
  const kept = new Map(rows.flatMap((row) => (row.id === undefined ? [] : [[row.id, row] as const])));
  const removed = stored.filter((row) => !kept.has(row.id));
  for (const row of removed) {
    await softDelete(tx, "siteApproval", row.id, { tenantId: scope.tenantId, by: scope.userId });
  }

  const changed = stored.flatMap((row) => {
    const next = kept.get(row.id);
    return next && !sameApproval(next, row) ? [{ id: row.id, before: row, next }] : [];
  });
  const relabelled = changed.filter(({ before, next }) => before.label !== next.label);
  const traded = relabelled.some(({ id, next }) =>
    relabelled.some((other) => other.id !== id && other.before.label === next.label),
  );
  if (traded) {
    for (const { id } of relabelled) await tx.siteApproval.updateMany({ where: { id }, data: { label: id } });
  }
  for (const { id, next } of changed) {
    await tx.siteApproval.updateMany({
      where: { id },
      data: {
        label: next.label,
        number: next.number,
        issuedOn: dateOf(next.issuedOn),
        expiresOn: dateOf(next.expiresOn),
      },
    });
  }

  const added = rows.filter((row) => row.id === undefined);
  for (const row of added) {
    await tx.siteApproval.create({
      data: {
        tenantId: scope.tenantId,
        siteId: scope.siteId,
        kind: row.kind,
        label: row.label,
        number: row.number,
        issuedOn: dateOf(row.issuedOn),
        expiresOn: dateOf(row.expiresOn),
      },
      select: { id: true },
    });
  }
  return { kept: kept.size, added: added.length, removed: removed.length };
}

/**
 * `sites.setApprovals` (AC-7, AC-8, AC-19): the whole approvals list in one audited transaction labelled
 * `site.set_approvals`, under the site row lock like every card save. A Closed site is `site_closed`; a list
 * changed since the caller read it is `stale` with the live rows; an id not on the site is NOT_FOUND, and a row
 * given another kind BAD_REQUEST. Then the first row that cannot be saved comes back with its `rowIndex`, today
 * being Asia/Kolkata's date from the Postgres clock; else rows with an id update in place, new rows insert, and
 * missing rows are soft deleted. The answer carries each approval's expiry in words.
 */
export async function setApprovals(ctx: SitesContext, input: SetApprovalsInput): Promise<SetApprovalsResult> {
  const { siteId } = ctx.access;
  let counts: { kept: number; added: number; removed: number } | null = null;

  const result = await ctx.db.$transaction(async (tx): Promise<SetApprovalsResult> => {
    await setAuditContext(tx, { ...auditContextOf(ctx.access, ctx.requestId), action: "site.set_approvals" });
    const { status } = await lockSiteForChange(tx, ctx.access);
    refuseWhenClosed(status);
    const today = await todayOf(tx);
    const stored = profileApprovalsOf(await tx.siteApproval.findMany({ select: APPROVAL_SELECT }), today);
    if (!sameList(stored, input.expected)) return { outcome: "stale", current: stored };

    const kinds = new Map(stored.map((row) => [row.id, row.kind]));
    for (const row of input.approvals) {
      if (row.id === undefined) continue;
      const kind = kinds.get(row.id);
      if (kind === undefined) throw notFound();
      if (kind !== row.kind) throw new MapError("approval_kind_changed");
    }
    const refusal = approvalRefusalOf(input.approvals, today);
    if (refusal) return refusal;

    counts = await writeList(tx, ctx.access, stored, input.approvals);
    return {
      outcome: "saved",
      approvals: profileApprovalsOf(await tx.siteApproval.findMany({ select: APPROVAL_SELECT }), today),
    };
  });

  logSites(ctx, { action: "set_approvals", siteId, ...(counts ?? {}), outcome: result.outcome });
  return result;
}
