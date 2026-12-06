import type { Database, Transaction } from "@site-saathi/db";

import { logDenial, type AccessError } from "../access/errors";
import { logSuperAdmin, type RequestLog } from "../access/log";
import type { AccessResolver, SiteAccess } from "../access/resolver";

/**
 * An event entry (spec 0006, AC-8): ids, an action, and an outcome; never personal values. Always a
 * success: Postgres refuses a denial here, which goes through `recordDenialEntry` (AC-14).
 */
export type AuditEventInput = {
  tenantId?: string | null;
  siteId?: string | null;
  entityType: string;
  entityId?: string | null;
  action: string;
  outcome: "success";
  reason?: string | null;
  /** Always the session user from ctx.access, or a job's constant; never anything from input. */
  actor: { type: "user" | "system"; id: string; superAdmin?: boolean };
  requestId?: string | null;
};

/** Writes one event entry through `audit_record_event` and returns its id. */
export async function recordAuditEvent(db: Database | Transaction, event: AuditEventInput): Promise<string> {
  const [row] = await db.$queryRaw<{ id: string }[]>`
    SELECT audit_record_event(
      ${event.tenantId ?? null}::uuid, ${event.siteId ?? null}::uuid, ${event.entityType}, ${event.entityId ?? null},
      ${event.action}, ${event.outcome}::"AuditOutcome", ${event.reason ?? null}, ${event.actor.type}::"AuditActorType",
      ${event.actor.id}, ${event.actor.superAdmin ?? false}, ${event.requestId ?? null}
    )::text AS id`;
  if (!row) throw new Error("recordAuditEvent: audit_record_event returned no id");
  return row.id;
}

/**
 * Records that the signed in user did `action` on a record of their site (a receipt reprint, a
 * history view). It writes through the unscoped client, which stays inside the audit and access
 * layers (spec 0004), so feature modules call this instead. Ids only.
 */
export function recordSiteEvent(
  ctx: {
    resolver: Pick<AccessResolver, "unscopedDb">;
    access: Pick<SiteAccess, "tenantId" | "siteId" | "userId" | "isSuperAdmin">;
    requestId: string;
  },
  event: { entityType: string; entityId: string; action: string },
): Promise<string> {
  return recordAuditEvent(ctx.resolver.unscopedDb, {
    tenantId: ctx.access.tenantId,
    siteId: ctx.access.siteId,
    ...event,
    outcome: "success",
    actor: { type: "user", id: ctx.access.userId, superAdmin: ctx.access.isSuperAdmin },
    requestId: ctx.requestId,
  });
}

/** The reasons of the rows the denial cap writes, one per cap (AC-14). */
export const DENIAL_CAPS = ["denial_cap_outside", "denial_cap_day", "denial_cap_user", "denial_cap_action"] as const;

export type DenialCap = (typeof DENIAL_CAPS)[number];

/**
 * What `audit_record_denial` did with one refusal: wrote it, wrote the cap row of the cap it reached
 * (named in `cap`), or wrote nothing because that cap's row already stands in its window.
 */
export type DenialRecord = { result: "recorded" | "skipped"; cap: null } | { result: "cap_row"; cap: DenialCap };

/** One refused call, as `audit_record_denial` takes it: ids and codes only. */
export type DenialEntryInput = {
  tenantId: string | null;
  siteId: string | null;
  entityType: "site" | "tenant" | "platform";
  entityId: string | null;
  action: string;
  reason: string;
  /** Always the session user from the access check. */
  actorId: string;
  requestId: string | null;
};

function denialRecordOf(row: { result: unknown; cap: unknown } | undefined): DenialRecord | null {
  if (!row) return null;
  if ((row.result === "recorded" || row.result === "skipped") && row.cap === null) {
    return { result: row.result, cap: null };
  }
  if (row.result === "cap_row" && (DENIAL_CAPS as readonly unknown[]).includes(row.cap)) {
    return { result: "cap_row", cap: row.cap as DenialCap };
  }
  return null;
}

/**
 * Offers one refusal to `audit_record_denial`, the only way a denial enters the trail, and returns
 * what the database's cap did with it (AC-14). Its own autocommit statement on the unscoped client,
 * so the cap's per user lock lasts only for this call. Throws on any row it does not recognise.
 */
export async function recordDenialEntry(db: Database, denial: DenialEntryInput): Promise<DenialRecord> {
  const [row] = await db.$queryRaw<{ result: unknown; cap: unknown }[]>`
    SELECT result, cap FROM audit_record_denial(
      ${denial.tenantId}::uuid, ${denial.siteId}::uuid, ${denial.entityType}, ${denial.entityId},
      ${denial.action}, ${denial.reason}, ${denial.actorId}, ${denial.requestId}
    )`;
  const record = denialRecordOf(row);
  if (!record) throw new Error("recordDenialEntry: audit_record_denial returned an unexpected row");
  return record;
}

/** Where a call's events go: the unscoped client (an event is its own statement), the wide event, the request id. */
export type EventSink = { db: Database; log: RequestLog | null; requestId: string | null };

/** The scope an access check was about: a site, else a tenant, else the platform. */
function scopeOf(ids: { tenantId?: string; siteId?: string }) {
  if (ids.siteId) return { entityType: "site" as const, entityId: ids.siteId };
  if (ids.tenantId) return { entityType: "tenant" as const, entityId: ids.tenantId };
  return { entityType: "platform" as const, entityId: null };
}

/**
 * A refused call (AC-8, AC-14, AC-16): the denial log line, `log.audit.deny` on the wide event, and
 * an `access.denied` entry through the database's denial cap: the attempted action, outcome
 * `denied`, and the reason code, as in evlog's deny. What the cap did goes on the wide event as
 * `access.denialRecord` (`error` when recording failed), and a new cap row also logs a warning.
 * An outsider's refusal (no membership in the probed builder) is recorded with no tenant or site;
 * the probed scope stays its entity. Only FORBIDDEN is recorded; a call with no session is
 * UNAUTHORIZED first. A failure to record logs an error and never changes the response.
 */
export async function recordDenial(sink: EventSink, error: AccessError): Promise<void> {
  if (error.code !== "FORBIDDEN") return;
  logDenial(sink.log, error);
  const { userId, tenantId, siteId, action, outside = false } = error.ids;
  if (!userId) return;
  const scope = scopeOf({ tenantId, siteId });
  const reason = error.reason ?? "forbidden";
  const attempted = action ?? "unknown";
  sink.log?.audit?.deny(reason, {
    action: attempted,
    actor: { type: "user", id: userId },
    target: scope.entityId ? { type: scope.entityType, id: scope.entityId } : undefined,
  });
  try {
    const record = await recordDenialEntry(sink.db, {
      tenantId: outside ? null : (tenantId ?? null),
      siteId: outside ? null : (siteId ?? null),
      ...scope,
      action: attempted,
      reason,
      actorId: userId,
      requestId: sink.requestId,
    });
    sink.log?.set({ access: { denialRecord: record.result } });
    if (record.result === "cap_row") {
      sink.log?.warn("denial cap reached", { access: { cap: record.cap, userId, action: attempted } });
    }
  } catch (cause) {
    sink.log?.set({ access: { denialRecord: "error" } });
    sink.log?.error(cause instanceof Error ? cause : String(cause), {
      audit: { notRecorded: "access.denied", userId, tenantId: tenantId ?? null, siteId: siteId ?? null },
    });
  }
}

/**
 * A super admin acting in a builder where they hold no membership (AC-8, AC-12): the wide event
 * mark and an `access.super_admin` entry, an event with the action taken and the super admin flag.
 * Failures are logged, never thrown.
 */
export async function recordSuperAdminAccess(
  sink: EventSink,
  access: { userId: string; action: string; tenantId?: string; siteId?: string },
): Promise<void> {
  logSuperAdmin(sink.log, access);
  if (!access.tenantId && !access.siteId) return;
  try {
    await recordAuditEvent(sink.db, {
      tenantId: access.tenantId,
      siteId: access.siteId,
      ...scopeOf(access),
      action: access.action,
      outcome: "success",
      actor: { type: "user", id: access.userId, superAdmin: true },
      requestId: sink.requestId,
    });
  } catch (cause) {
    sink.log?.error(cause instanceof Error ? cause : String(cause), {
      audit: { notRecorded: "access.super_admin", userId: access.userId, tenantId: access.tenantId ?? null },
    });
  }
}
