import type {
  AuditActorType,
  AuditEvent,
  AuditKind,
  AuditOp,
  AuditOutcome,
  Database,
  SiteApprovalKind,
} from "@site-saathi/db";

import { ANY_DELETED_AT, findInScopeOrThrow } from "../access/find";
import type { AccessResolver, SiteAccess } from "../access/resolver";
import { userNames } from "../access/users";
import type { HistoryEntityType } from "./entity-types";
import { recordSiteEvent } from "./events";

export const HISTORY_DEFAULT_LIMIT = 50;
export const HISTORY_MAX_LIMIT = 100;

export type FieldChange = { field: string; before: unknown; after: unknown };

/**
 * Which approval or owner a site's entry is about, from the current row (spec 0013): an update stores
 * only the fields it changed, so the entry alone cannot say. `name` is null for a user no longer found.
 */
export type HistorySubject =
  | { type: "approval"; kind: SiteApprovalKind; label: string | null }
  | { type: "owner"; name: string | null }
  // Spec 0014: a reserved plot request, by its plot number.
  | { type: "request"; plotNumber: string }
  // Spec 0015, AC-17: a broker allocation on a plot, by its broker, and who ended it: a person (null name for a user
  // no longer found), the system (the expiry sweep), or null while it is live.
  | { type: "allocation"; broker: string | null; endedBy: { name: string | null } | "system" | null };

export type HistoryEntry = {
  id: string;
  /** The entry's `seq` as a digit string: bigint does not cross JSON. */
  seq: string;
  recordedAt: Date;
  kind: AuditKind;
  entityType: string;
  entityId: string | null;
  op: AuditOp | null;
  action: string | null;
  outcome: AuditOutcome;
  reason: string | null;
  /** `name` for user actors only; the page words the others. */
  actor: { type: AuditActorType; id: string | null; name: string | null; superAdmin: boolean };
  subject: HistorySubject | null;
  changes: FieldChange[];
};

export type History = {
  record: { entityType: HistoryEntityType; id: string; label: string | null; deleted: boolean };
  entries: HistoryEntry[];
  nextCursor: string | null;
};

type HistoryContext = { db: Database; access: SiteAccess; resolver: AccessResolver; requestId: string };

/** `viewsOnly`: of the group's events, only the history's own views (spec 0013). */
type Related = { entityType: string; ids: string[]; viewsOnly?: boolean };

/** What a site's approval, owner, and request entries are about, by entity id; owners by user id until names are read. */
type SubjectRow =
  | { type: "approval"; kind: SiteApprovalKind; label: string | null }
  | { type: "owner"; userId: string }
  | { type: "request"; plotNumber: string }
  | { type: "allocation"; brokerId: string; endedBy: string | null; ended: boolean };

type RelatedRecords = { groups: Related[]; subjects: ReadonlyMap<string, SubjectRow> };

/**
 * The record on the call's site, soft deleted or not, and the label its page header shows: the plot
 * number, booking number, receipt number, or site name. Anything else is NOT_FOUND or FORBIDDEN (spec 0004).
 */
async function resolveRecord(ctx: HistoryContext, entityType: HistoryEntityType, id: string) {
  switch (entityType) {
    case "site": {
      // The scoped client finds only the call's own site; another is FORBIDDEN like any other site's record.
      const site = await findInScopeOrThrow(ctx, "site", id);
      return { label: site.name, deleted: false };
    }
    case "plot": {
      const plot = await findInScopeOrThrow(ctx, "plot", id, { includeDeleted: true });
      return { label: plot.number, deleted: plot.deletedAt !== null };
    }
    case "booking": {
      const booking = await findInScopeOrThrow(ctx, "booking", id);
      return { label: booking.number, deleted: false };
    }
    case "payment": {
      const payment = await findInScopeOrThrow(ctx, "payment", id);
      return { label: payment.receiptNumber, deleted: false };
    }
  }
}

/**
 * Which entries belong to a record's history: a plot's own row, every hold, booking, and broker allocation on it; a
 * booking, its payments and the hold it came from; a payment, its reversal (its reprint events share
 * its type and id); a site, its own row with its approvals and owners, removed ones too, but of the
 * events filed under it only its history views, since every refused or super admin call files one
 * there (spec 0013).
 */
async function relatedRecords(db: Database, entityType: HistoryEntityType, id: string): Promise<RelatedRecords> {
  switch (entityType) {
    case "plot": {
      const [holds, bookings, allocations] = await Promise.all([
        db.hold.findMany({ where: { plotId: id }, select: { id: true } }),
        db.booking.findMany({ where: { plotId: id }, select: { id: true } }),
        // Spec 0015, AC-17: every allocation on the plot, ended ones too, each named by its broker.
        db.brokerAllocation.findMany({
          where: { plotId: id },
          select: { id: true, brokerId: true, endedBy: true, endedAt: true },
        }),
      ]);
      return {
        groups: [
          { entityType: "plot", ids: [id] },
          { entityType: "hold", ids: holds.map((hold) => hold.id) },
          { entityType: "booking", ids: bookings.map((booking) => booking.id) },
          { entityType: "broker_allocation", ids: allocations.map((allocation) => allocation.id) },
        ],
        subjects: new Map<string, SubjectRow>(
          allocations.map(
            ({ id: allocationId, brokerId, endedBy, endedAt }) =>
              [allocationId, { type: "allocation", brokerId, endedBy, ended: endedAt !== null }] as const,
          ),
        ),
      };
    }
    case "booking": {
      const [payments, holds] = await Promise.all([
        db.payment.findMany({ where: { bookingId: id }, select: { id: true } }),
        db.hold.findMany({ where: { bookingId: id }, select: { id: true } }),
      ]);
      return {
        groups: [
          { entityType: "booking", ids: [id] },
          { entityType: "hold", ids: holds.map((hold) => hold.id) },
          { entityType: "payment", ids: payments.map((payment) => payment.id) },
        ],
        subjects: new Map(),
      };
    }
    case "payment": {
      const reversals = await db.payment.findMany({ where: { reversesPaymentId: id }, select: { id: true } });
      return {
        groups: [{ entityType: "payment", ids: [id, ...reversals.map((reversal) => reversal.id)] }],
        subjects: new Map(),
      };
    }
    case "site": {
      const [approvals, owners, requests] = await Promise.all([
        db.siteApproval.findMany({
          where: { siteId: id, ...ANY_DELETED_AT },
          select: { id: true, kind: true, label: true },
        }),
        db.siteOwner.findMany({ where: { siteId: id, ...ANY_DELETED_AT }, select: { id: true, userId: true } }),
        // Spec 0014, AC-21: the site's reserved plot requests, each named by its plot.
        db.request.findMany({ where: { siteId: id }, select: { id: true, plot: { select: { number: true } } } }),
      ]);
      return {
        groups: [
          { entityType: "site", ids: [id], viewsOnly: true },
          { entityType: "site_approval", ids: approvals.map((approval) => approval.id) },
          { entityType: "site_owner", ids: owners.map((owner) => owner.id) },
          { entityType: "request", ids: requests.map((request) => request.id) },
        ],
        subjects: new Map<string, SubjectRow>([
          ...approvals.map(
            ({ id: approvalId, kind, label }) => [approvalId, { type: "approval", kind, label }] as const,
          ),
          ...owners.map(({ id: ownerId, userId }) => [ownerId, { type: "owner", userId }] as const),
          ...requests.flatMap(({ id: requestId, plot }) =>
            plot ? [[requestId, { type: "request", plotNumber: plot.number }] as const] : [],
          ),
        ]),
      };
    }
  }
}

/** The group's filter: its records, and with `viewsOnly`, their row changes and history views only. */
function whereOf(group: Related) {
  return {
    entityType: group.entityType,
    entityId: { in: group.ids },
    ...(group.viewsOnly ? { OR: [{ kind: "row_change" as const }, { action: "audit.viewed" }] } : {}),
  };
}

type Snapshot = Record<string, unknown>;

const asSnapshot = (value: unknown): Snapshot =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Snapshot) : {};

/** Insert: every field of after. Update: each changed field, both sides. Delete: every field of before. */
export function changesOf(
  entry: Pick<AuditEvent, "kind" | "op" | "changedFields" | "before" | "after">,
): FieldChange[] {
  if (entry.kind !== "row_change") return [];
  const before = asSnapshot(entry.before);
  const after = asSnapshot(entry.after);
  switch (entry.op) {
    case "insert":
      return Object.keys(after)
        .toSorted()
        .map((field) => ({ field, before: null, after: after[field] ?? null }));
    case "update":
      return entry.changedFields.map((field) => ({
        field,
        before: before[field] ?? null,
        after: after[field] ?? null,
      }));
    case "delete":
      return Object.keys(before)
        .toSorted()
        .map((field) => ({ field, before: before[field] ?? null, after: null }));
    default:
      return [];
  }
}

/**
 * `audit.history` (AC-9): a record's entries, newest first, one page at a time. Reads through the
 * scoped client, so entries of another site never match. The first page then records an
 * `audit.viewed` event (AC-8), after the read, so a view never lists itself.
 */
export async function readHistory(
  ctx: HistoryContext,
  input: { entityType: HistoryEntityType; entityId: string; cursor?: string; limit: number },
): Promise<History> {
  const record = await resolveRecord(ctx, input.entityType, input.entityId);
  const { groups, subjects } = await relatedRecords(ctx.db, input.entityType, input.entityId);

  const rows = await ctx.db.auditEvent.findMany({
    where: {
      OR: groups.filter((group) => group.ids.length > 0).map(whereOf),
      ...(input.cursor ? { seq: { lt: BigInt(input.cursor) } } : {}),
    },
    orderBy: { seq: "desc" },
    take: input.limit + 1,
  });
  const page = rows.slice(0, input.limit);

  const subjectOf = (row: AuditEvent) => (row.entityId ? subjects.get(row.entityId) : undefined);
  const names = await userNames(ctx.resolver, [
    ...page.flatMap((row) => (row.actorType === "user" && row.actorId ? [row.actorId] : [])),
    ...page.flatMap((row) => {
      const subject = subjectOf(row);
      if (subject?.type === "owner") return [subject.userId];
      if (subject?.type === "allocation") return [subject.brokerId, ...(subject.endedBy ? [subject.endedBy] : [])];
      return [];
    }),
  ]);
  const wordedSubject = (row: AuditEvent): HistorySubject | null => {
    const subject = subjectOf(row);
    if (!subject) return null;
    switch (subject.type) {
      case "owner":
        return { type: "owner", name: names.get(subject.userId) ?? null };
      case "allocation":
        return {
          type: "allocation",
          broker: names.get(subject.brokerId) ?? null,
          endedBy: !subject.ended
            ? null
            : subject.endedBy === null
              ? "system"
              : { name: names.get(subject.endedBy) ?? null },
        };
      default:
        return subject;
    }
  };

  if (!input.cursor) {
    await recordSiteEvent(ctx, { entityType: input.entityType, entityId: input.entityId, action: "audit.viewed" });
  }

  return {
    record: { entityType: input.entityType, id: input.entityId, ...record },
    entries: page.map((row) => ({
      id: row.id,
      seq: row.seq.toString(),
      recordedAt: row.recordedAt,
      kind: row.kind,
      entityType: row.entityType,
      entityId: row.entityId,
      op: row.op,
      action: row.action,
      outcome: row.outcome,
      reason: row.reason,
      actor: {
        type: row.actorType,
        id: row.actorId,
        name: row.actorType === "user" && row.actorId ? (names.get(row.actorId) ?? null) : null,
        superAdmin: row.actorSuperAdmin,
      },
      subject: wordedSubject(row),
      changes: changesOf(row),
    })),
    nextCursor: rows.length > input.limit ? (page.at(-1)?.seq.toString() ?? null) : null,
  };
}
