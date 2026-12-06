import { setAuditContext, type Database, type Launch, type Transaction } from "@site-saathi/db";
import { TRPCError } from "@trpc/server";

import { notFound } from "../../access/errors";
import type { RequestLog } from "../../access/log";
import type { AccessResolver, SiteAccess } from "../../access/resolver";
import { auditContextOf } from "../../index";
import type { LaunchChangedEvent } from "../../lib/events";
import type { SiteLive } from "../../lib/live";
import { commitOnlySuccess } from "../bookings/transaction";
import { privacyContactOf } from "../kyc/notice";
import { uniqueIndexOf } from "../payments/plans";
import { instantOf } from "../prices/lists";
import { refuseWhenClosed } from "../sites/closed";
import type { SiteStatus } from "../sites/rules";
import {
  editRefusal,
  laterEnded,
  launchTimesProblem,
  missingForPublish,
  selectionOpensAt,
  type LaunchValues,
  type PublishField,
  type TimesRule,
} from "./rules";
import type { SaveLaunchInput } from "./schema";

/** What the launch and registration services take from a site procedure's context. */
export type LaunchContext = {
  db: Database;
  access: SiteAccess;
  resolver: AccessResolver;
  live: SiteLive;
  log: RequestLog | null;
  requestId: string;
};

type Scope = Pick<SiteAccess, "tenantId" | "siteId">;

/** The call's fields on the request's wide event (spec 0018, Observability): ids and outcome codes only. */
export type LaunchLogFields = {
  action: string;
  outcome?: string;
  launchId?: string;
  registrationId?: string;
  paymentId?: string;
  replayed?: boolean;
};

export function logLaunch(ctx: Pick<LaunchContext, "log">, fields: LaunchLogFields) {
  ctx.log?.set({ launch: fields });
}

/** A launch as the Launch screen shows it: its setup, status, and stamps, never who cancelled it by name. */
export type LaunchView = LaunchValues & {
  id: string;
  status: Launch["status"];
  /** When selection opens (the start plus `PREVIEW_MINUTES`), or null while the start is not set. */
  selectionOpensAt: Date | null;
  version: number;
  publishedAt: Date | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  closedAt: Date | null;
};

/** A launch row as the screens see it. */
export function launchViewOf(row: Launch): LaunchView {
  return {
    id: row.id,
    status: row.status,
    startsAt: row.startsAt,
    onlineClosesAt: row.onlineClosesAt,
    cashDeadlineAt: row.cashDeadlineAt,
    selectionOpensAt: row.startsAt ? selectionOpensAt(row.startsAt) : null,
    feePerSelectionPaise: row.feePerSelectionPaise,
    maxSelections: row.maxSelections,
    venueName: row.venueName,
    venueAddress: row.venueAddress,
    officeMobile: row.officeMobile,
    version: row.version,
    publishedAt: row.publishedAt,
    cancelledAt: row.cancelledAt,
    cancelReason: row.cancelReason,
    closedAt: row.closedAt,
  };
}

/** `launch.changed` for the site (spec 0018): ids only. */
export function launchChangedEvent(siteId: string, launchId: string): LaunchChangedEvent {
  return { type: "launch.changed", siteId, launchId, at: new Date().toISOString() };
}

/** Locks the site row FOR SHARE and reads its status and code (spec 0018, Transactions and locks). */
export async function lockSiteShared(tx: Transaction, scope: Scope): Promise<{ status: SiteStatus; code: string }> {
  const [site] = await tx.$queryRaw<{ status: SiteStatus; code: string }[]>`
    SELECT status::text AS status, code FROM site
    WHERE id = ${scope.siteId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND deleted_at IS NULL
    FOR SHARE`;
  // The resolver saw the site a moment ago; it was soft deleted since.
  if (!site) throw notFound();
  return site;
}

/**
 * Locks one launch of the call's site and reads it fresh. `update` for setup writes, `share` for registrations and
 * fees, which only read its times and fee: a setup write then waits for them, and they for it. Null when the site has
 * no such launch.
 */
export async function lockLaunch(
  tx: Transaction,
  scope: Scope,
  launchId: string,
  mode: "update" | "share",
): Promise<Launch | null> {
  const locked =
    mode === "update"
      ? await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text AS id FROM launch
          WHERE id = ${launchId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid
          FOR UPDATE`
      : await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text AS id FROM launch
          WHERE id = ${launchId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid
          FOR SHARE`;
  if (locked.length === 0) return null;
  // Each READ COMMITTED statement reads afresh, so this sees whatever committed before the lock was granted.
  return tx.launch.findUnique({ where: { id: launchId } });
}

/** The site's draft or published launch, locked FOR SHARE, or the latest ended one (unlocked: it never changes). */
export async function currentLaunchShared(tx: Transaction, scope: Scope): Promise<Launch | null> {
  const current = await tx.launch.findFirst({
    where: { status: { in: ["draft", "published"] } },
    select: { id: true },
  });
  if (current) {
    const locked = await lockLaunch(tx, scope, current.id, "share");
    // Cancelled between the read and the lock: the latest ended one below is that launch.
    if (locked && (locked.status === "draft" || locked.status === "published")) return locked;
  }
  return latestEndedLaunch(tx);
}

/** The site's most recently ended launch (closed or cancelled), or null, by when it ended (`laterEnded`). */
export async function latestEndedLaunch(tx: Pick<Transaction, "launch">): Promise<Launch | null> {
  const [closed, cancelled] = await Promise.all([
    tx.launch.findFirst({ where: { status: "closed" }, orderBy: [{ closedAt: "desc" }, { id: "desc" }] }),
    tx.launch.findFirst({ where: { status: "cancelled" }, orderBy: [{ cancelledAt: "desc" }, { id: "desc" }] }),
  ]);
  return laterEnded(closed, cancelled);
}

/** Whether any fee was ever recorded on the launch, reversed or not (`launch_fee_frozen`'s rule). */
async function feeRecordedOn(tx: Pick<Transaction, "payment">, launchId: string): Promise<boolean> {
  const fee = await tx.payment.findFirst({
    where: { purpose: "registration_fee", launchRegistration: { is: { launchId } } },
    select: { id: true },
  });
  return fee !== null;
}

/** The highest selections allowed of any registration of the launch: the floor for its cap (AC-3). */
async function maxAllowedOn(tx: Pick<Transaction, "launchRegistration">, launchId: string): Promise<number> {
  const top = await tx.launchRegistration.aggregate({ where: { launchId }, _max: { selectionsAllowed: true } });
  return top._max.selectionsAllowed ?? 0;
}

/** The launch's registration totals (AC-15): live fees only, `withFee` meaning selections allowed above 0. */
export async function launchTotalsOf(tx: Pick<Transaction, "launchRegistration" | "payment">, launchId: string) {
  const [registrations, withFee, sold, fees] = await Promise.all([
    tx.launchRegistration.count({ where: { launchId } }),
    tx.launchRegistration.count({ where: { launchId, selectionsAllowed: { gt: 0 } } }),
    tx.launchRegistration.aggregate({ where: { launchId }, _sum: { selectionsAllowed: true } }),
    tx.payment.aggregate({
      where: {
        purpose: "registration_fee",
        direction: "incoming",
        reversedBy: { none: {} },
        launchRegistration: { is: { launchId } },
      },
      _sum: { amountPaise: true },
    }),
  ]);
  return {
    registrations,
    withFee,
    selectionsSold: sold._sum.selectionsAllowed ?? 0,
    feesPaise: fees._sum.amountPaise ?? 0n,
  };
}

export type LaunchTotals = Awaited<ReturnType<typeof launchTotalsOf>>;

/** `launches.get`'s answer (AC-1, AC-15). */
export type LaunchOverview = {
  /** The draft or published launch, else the latest ended one (then `ended`), else null. */
  launch: LaunchView | null;
  ended: boolean;
  totals: LaunchTotals;
  feeFrozen: boolean;
  maxAllowed: number;
  privacyContactSet: boolean;
  publicPath: string;
  now: Date;
};

/**
 * `launches.get` (AC-1, AC-15): the site's live launch for the Launch screen, or its latest ended one read only, with
 * the registration totals, whether the fee is frozen, the cap's floor, whether publish can name a privacy contact,
 * the public page's path, and Postgres's clock for the screen's time rules.
 */
export async function getLaunch(ctx: LaunchContext): Promise<LaunchOverview> {
  const result = await ctx.db.$transaction(async (tx) => {
    const now = await instantOf(tx);
    const live = await tx.launch.findFirst({ where: { status: { in: ["draft", "published"] } } });
    const launch = live ?? (await latestEndedLaunch(tx));
    const site = await tx.site.findFirstOrThrow({ select: { slug: true } });
    const tenant = await tx.tenant.findFirstOrThrow({
      select: { privacyContactName: true, privacyContactMobile: true, privacyContactEmail: true },
    });
    const empty = { registrations: 0, withFee: 0, selectionsSold: 0, feesPaise: 0n };
    return {
      launch: launch ? launchViewOf(launch) : null,
      ended: launch !== null && live === null,
      totals: launch ? await launchTotalsOf(tx, launch.id) : empty,
      feeFrozen: launch ? await feeRecordedOn(tx, launch.id) : false,
      maxAllowed: launch ? await maxAllowedOn(tx, launch.id) : 0,
      privacyContactSet: privacyContactOf(tenant) !== null,
      publicPath: `/launch/${site.slug}`,
      now,
    };
  });
  logLaunch(ctx, { action: "launches.get", outcome: "read", launchId: result.launch?.id });
  return result;
}

/** `launches.save`'s answers (AC-1, AC-3). Only `saved` commits. */
export type SaveLaunchResult =
  | { outcome: "saved"; launch: LaunchView }
  | { outcome: "stale" | "launch_exists" | "fee_frozen" | "started" | "not_editable" }
  | { outcome: "cap_below_allowed"; maxAllowed: number }
  | { outcome: "invalid_times"; rule: TimesRule };

/** The setup columns a save writes, from the form's values. */
function setupColumns(values: LaunchValues) {
  return {
    startsAt: values.startsAt,
    onlineClosesAt: values.onlineClosesAt,
    cashDeadlineAt: values.cashDeadlineAt,
    feePerSelectionPaise: values.feePerSelectionPaise,
    maxSelections: values.maxSelections,
    venueName: values.venueName,
    venueAddress: values.venueAddress,
    officeMobile: values.officeMobile,
  };
}

/**
 * `launches.save` (AC-1, AC-3): a builder admin creates the site's draft, or changes a draft or a published launch at
 * the version they read. A draft checks only the time pairs that are set; a published launch keeps every field
 * publish needs and every time rule, until its start. The fee freezes with the first fee, and the cap never drops
 * below the most selections any registration already bought. A Closed site refuses it (`site_closed`).
 */
export async function saveLaunch(ctx: LaunchContext, input: SaveLaunchInput): Promise<SaveLaunchResult> {
  const { access } = ctx;
  const values = input.values;
  let result: SaveLaunchResult;
  try {
    ({ result } = await commitOnlySuccess<SaveLaunchResult>(ctx.db, async (tx, rollback) => {
      await setAuditContext(tx, { ...auditContextOf(access, ctx.requestId), action: "launch.save" });
      refuseWhenClosed((await lockSiteShared(tx, access)).status);
      const now = await instantOf(tx);

      if (input.launchId === null) {
        const rule = launchTimesProblem(values, now, { complete: false });
        if (rule) return rollback({ outcome: "invalid_times", rule });
        const created = await tx.launch.create({
          data: { tenantId: access.tenantId, siteId: access.siteId, ...setupColumns(values) },
        });
        return { result: { outcome: "saved", launch: launchViewOf(created) }, changed: [] };
      }

      const row = await lockLaunch(tx, access, input.launchId, "update");
      if (!row) throw notFound();
      if (row.version !== input.expectedVersion) return rollback({ outcome: "stale" });
      const refusal = editRefusal(row, now);
      if (refusal) return rollback({ outcome: refusal });
      const published = row.status === "published";
      if (published && missingForPublish(values).length > 0) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "A published launch keeps every field publish needs" });
      }
      const rule = launchTimesProblem(values, now, { complete: published });
      if (rule) return rollback({ outcome: "invalid_times", rule });
      if (values.feePerSelectionPaise !== row.feePerSelectionPaise && (await feeRecordedOn(tx, row.id))) {
        return rollback({ outcome: "fee_frozen" });
      }
      if (values.maxSelections < row.maxSelections) {
        // Fees hold the launch row FOR SHARE, so none can raise a registration past this floor meanwhile.
        const maxAllowed = await maxAllowedOn(tx, row.id);
        if (values.maxSelections < maxAllowed) return rollback({ outcome: "cap_below_allowed", maxAllowed });
      }
      const updated = await tx.launch.updateMany({
        where: { id: row.id, version: row.version },
        data: { ...setupColumns(values), version: { increment: 1 } },
      });
      if (updated.count !== 1) return rollback({ outcome: "stale" });
      const saved = await tx.launch.findUniqueOrThrow({ where: { id: row.id } });
      return { result: { outcome: "saved", launch: launchViewOf(saved) }, changed: [] };
    }));
  } catch (error) {
    // The partial unique index is the real one live launch guard: a second draft racing the first loses here.
    if (uniqueIndexOf(error) !== "launch_site_live_key") throw error;
    result = { outcome: "launch_exists" };
  }
  await afterLaunchWrite(ctx, "launches.save", result);
  return result;
}

/** `launches.publish`'s answers (AC-2). Only `published` commits. */
export type PublishLaunchResult =
  | { outcome: "published"; launch: LaunchView }
  | { outcome: "stale" | "site_not_open" | "privacy_contact_missing" }
  | { outcome: "incomplete"; missing: PublishField[] }
  | { outcome: "invalid_times"; rule: TimesRule };

/**
 * `launches.publish` (AC-2): a draft goes public once it has every field publish needs, its start is ahead, its times
 * keep their order and day, the site is Pre launch or Launched, and the builder names a privacy contact for the
 * online consent. One conditional update at the version read.
 */
export async function publishLaunch(
  ctx: LaunchContext,
  input: { launchId: string; expectedVersion: number },
): Promise<PublishLaunchResult> {
  const { access } = ctx;
  const { result } = await commitOnlySuccess<PublishLaunchResult>(ctx.db, async (tx, rollback) => {
    await setAuditContext(tx, { ...auditContextOf(access, ctx.requestId), action: "launch.publish" });
    const site = await lockSiteShared(tx, access);
    refuseWhenClosed(site.status);
    const row = await lockLaunch(tx, access, input.launchId, "update");
    if (!row) throw notFound();
    if (row.status !== "draft" || row.version !== input.expectedVersion) return rollback({ outcome: "stale" });
    const now = await instantOf(tx);
    const missing = missingForPublish(row);
    if (missing.length > 0) return rollback({ outcome: "incomplete", missing });
    const rule = launchTimesProblem(row, now, { complete: true });
    if (rule) return rollback({ outcome: "invalid_times", rule });
    if (site.status !== "pre_launch" && site.status !== "launched") return rollback({ outcome: "site_not_open" });
    const tenant = await tx.tenant.findFirstOrThrow({
      select: { privacyContactName: true, privacyContactMobile: true, privacyContactEmail: true },
    });
    if (!privacyContactOf(tenant)) return rollback({ outcome: "privacy_contact_missing" });
    const updated = await tx.launch.updateMany({
      where: { id: row.id, status: "draft", version: row.version },
      data: { status: "published", publishedAt: now, publishedBy: access.userId, version: { increment: 1 } },
    });
    if (updated.count !== 1) return rollback({ outcome: "stale" });
    const published = await tx.launch.findUniqueOrThrow({ where: { id: row.id } });
    return { result: { outcome: "published", launch: launchViewOf(published) }, changed: [] };
  });
  await afterLaunchWrite(ctx, "launches.publish", result, input.launchId);
  return result;
}

/** `launches.cancel`'s answers (AC-4). Only `cancelled` commits. */
export type CancelLaunchResult =
  { outcome: "cancelled"; launch: LaunchView } | { outcome: "stale" | "not_cancellable" };

/**
 * `launches.cancel` (AC-4): an admin cancels a draft or published launch with a reason. Fees already recorded stay on
 * the ledger untouched for #24's refunds, and every later registration or fee call answers `registration_closed`
 * with reason `cancelled`. The site is then free for a new draft.
 */
export async function cancelLaunch(
  ctx: LaunchContext,
  input: { launchId: string; expectedVersion: number; reason: string },
): Promise<CancelLaunchResult> {
  const { access } = ctx;
  const { result } = await commitOnlySuccess<CancelLaunchResult>(ctx.db, async (tx, rollback) => {
    await setAuditContext(tx, { ...auditContextOf(access, ctx.requestId), action: "launch.cancel" });
    refuseWhenClosed((await lockSiteShared(tx, access)).status);
    const row = await lockLaunch(tx, access, input.launchId, "update");
    if (!row) throw notFound();
    if (row.status === "cancelled" || row.status === "closed") return rollback({ outcome: "not_cancellable" });
    if (row.version !== input.expectedVersion) return rollback({ outcome: "stale" });
    const now = await instantOf(tx);
    const updated = await tx.launch.updateMany({
      where: { id: row.id, status: row.status, version: row.version },
      data: {
        status: "cancelled",
        cancelledAt: now,
        cancelledBy: access.userId,
        cancelReason: input.reason,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) return rollback({ outcome: "stale" });
    const cancelled = await tx.launch.findUniqueOrThrow({ where: { id: row.id } });
    return { result: { outcome: "cancelled", launch: launchViewOf(cancelled) }, changed: [] };
  });
  await afterLaunchWrite(ctx, "launches.cancel", result, input.launchId);
  return result;
}

/** After a launch write: log its outcome, and on success tell the site's screens (ids only). */
async function afterLaunchWrite(
  ctx: LaunchContext,
  action: string,
  result: { outcome: string; launch?: LaunchView },
  launchId?: string,
) {
  const id = result.launch?.id ?? launchId;
  logLaunch(ctx, { action, outcome: result.outcome, launchId: id });
  if (result.launch) {
    await ctx.live.publishAfterCommit(ctx.access.siteId, [launchChangedEvent(ctx.access.siteId, result.launch.id)]);
  }
}
