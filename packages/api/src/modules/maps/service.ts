import { randomUUID } from "node:crypto";

import { setAuditContext, type Database, type Transaction } from "@site-saathi/db";
import { z } from "zod";

import { notFound } from "../../access/errors";
import type { RequestLog } from "../../access/log";
import type { AccessResolver, SiteAccess } from "../../access/resolver";
import { userNames } from "../../access/users";
import { auditContextOf } from "../../index";
import type { MapDraftChangedEvent } from "../../lib/events";
import type { JobProducer } from "../../lib/jobs";
import type { SiteLive } from "../../lib/live";
import { lockSiteForUpdate } from "../bookings/steps";
import { detectionReportSchema } from "../plans/detection";
import { refuseClosedSite, refuseWhenClosed } from "../sites/closed";
import { PLOT_STATUS_CODES, runChecks } from "./checks";
import {
  EMPTY_DOC,
  emptyPlotDetails,
  isPlotShape,
  parseMapDoc,
  planRowSchema,
  type Canvas,
  type DocProblem,
  type Label,
  type MapDoc,
  type PlotDetails,
  type Pt,
  type ScaleLine,
  type ShapeKind,
} from "./doc";
import { MapError } from "./errors";
import { round2, roundPoint, scaleFromLine } from "./geometry";
import { prepareJobId } from "./jobs";
import { linkPlotShapes, type LivePlot } from "./linking";
import { canSeePlan, planModeOf } from "./plan-access";
import { planPlotWrites, type LockedPlot, type PlotValues } from "./publish-plan";
import { ACK_REASON_MIN, MAP_AUDIT_ACTIONS, MAX_PLAN_ROWS, PLAN_PREPARE_JOB } from "./rules";

const planTableSchema = z.array(planRowSchema).max(MAX_PLAN_ROWS);

// Spec 0007, Transactions. Raw SQL is not filtered by the scoped client, so every statement binds
// tenant_id and site_id from ctx.access (spec 0004). Lock order matches spec 0005's bookings: the site
// row, then the draft and its version, then plot rows in ascending id.

/** What the map procedures take from a site procedure's context. */
export type MapsContext = {
  db: Database;
  access: SiteAccess;
  resolver: AccessResolver;
  live: SiteLive;
  jobs: JobProducer;
  log: RequestLog | null;
  requestId: string;
};

/** The call's fields on the request's wide event (spec 0007, Observability): ids and counts only. */
export type MapLogFields = {
  action: "start_draft" | "lock" | "takeover" | "unlock" | "save" | "publish" | "discard" | "published" | "plan_table";
  siteId: string;
  layoutMapId?: string;
  version?: number;
  shapes?: number;
  plotsCreated?: number;
  plotsUpdated?: number;
  plotsRemoved?: number;
  outcome?: string;
  errorCode?: string;
  /** `maps.published` (spec 0009, Observability): the cache's answer, and whether the caller gets the plan. */
  cache?: "hit" | "miss";
  planImage?: boolean;
  /** `maps.planTable`: how many rows it sent. */
  rows?: number;
};

export function logMap(ctx: Pick<MapsContext, "log">, fields: MapLogFields) {
  ctx.log?.set({ map: fields });
}

/**
 * The procedures run under `site.edit`; the audit trail names the map action instead (AC-22), with the
 * session user as the actor as always. Runs first in the transaction, overriding the procedure's label.
 */
async function labelAs(
  tx: Transaction,
  ctx: Pick<MapsContext, "access" | "requestId">,
  action: string,
  reason?: string,
) {
  await setAuditContext(tx, {
    ...auditContextOf({ userId: ctx.access.userId, isSuperAdmin: ctx.access.isSuperAdmin, action }, ctx.requestId),
    reason,
  });
}

function docRefusal(problem: DocProblem): MapError {
  return problem.kind === "too_large"
    ? new MapError("doc_too_large", { bytes: problem.bytes })
    : new MapError("invalid_doc", { issues: problem.issues });
}

function draftEvent(
  ctx: Pick<MapsContext, "access">,
  layoutMapId: string,
  change: MapDraftChangedEvent["change"],
): MapDraftChangedEvent {
  return { type: "map.draft_changed", siteId: ctx.access.siteId, layoutMapId, change, at: new Date().toISOString() };
}

export type DraftLock = { holderName: string; seenAt: Date; mine: boolean };

function lockOf(
  ctx: Pick<MapsContext, "access">,
  names: Map<string, string>,
  holderId: string | null,
  seenAt: Date | null,
): DraftLock | null {
  if (holderId === null || seenAt === null) return null;
  return { holderName: names.get(holderId) ?? "", seenAt, mine: holderId === ctx.access.userId };
}

/** `maps.overview`: the published version and the draft, with what the map page shows of each (AC-19). */
export async function mapOverview(ctx: MapsContext) {
  const [published, draft, site] = await Promise.all([
    ctx.db.layoutMap.findFirst({
      where: { status: "published" },
      select: {
        id: true,
        version: true,
        publishedAt: true,
        publishedBy: true,
        _count: { select: { shapes: { where: { kind: "plot" } } } },
      },
    }),
    ctx.db.layoutMap.findFirst({
      where: { status: "draft" },
      select: {
        id: true,
        version: true,
        prepStatus: true,
        prepError: true,
        sourcePages: true,
        createdAt: true,
        updatedAt: true,
        draft: { select: { lockHolderId: true, lockSeenAt: true } },
      },
    }),
    ctx.db.site.findFirst({ where: { id: ctx.access.siteId }, select: { showPlan: true } }),
  ]);
  const names = await userNames(
    ctx.resolver,
    [published?.publishedBy, draft?.draft?.lockHolderId].filter((id): id is string => typeof id === "string"),
  );
  return {
    /** Whether customers and brokers see the plan drawing (spec 0009, AC-15). */
    showPlan: site?.showPlan ?? true,
    published: published && {
      layoutMapId: published.id,
      version: published.version,
      publishedAt: published.publishedAt!,
      publishedByName: names.get(published.publishedBy ?? "") ?? "",
      plotCount: published._count.shapes,
    },
    draft: draft && {
      layoutMapId: draft.id,
      version: draft.version,
      prepStatus: draft.prepStatus,
      prepError: draft.prepError,
      sourcePages: draft.sourcePages,
      // A stuck detection shows the same "the sweeper retries it" note as a stuck preparation (spec 0008).
      pendingSince:
        draft.prepStatus === "pending" ? draft.createdAt : draft.prepStatus === "detecting" ? draft.updatedAt : null,
      lock: lockOf(ctx, names, draft.draft?.lockHolderId ?? null, draft.draft?.lockSeenAt ?? null),
    },
  };
}

/** After commit. A lost enqueue is picked up by the maintenance sweep of stale `pending` versions. */
async function enqueuePrepare(ctx: MapsContext, layoutMapId: string) {
  try {
    await ctx.jobs.add("plans", PLAN_PREPARE_JOB, { layoutMapId }, prepareJobId(layoutMapId));
  } catch (error) {
    ctx.log?.warn("plan preparation not enqueued; the maintenance sweep enqueues it again", {
      map: { layoutMapId, error: error instanceof Error ? error.message : String(error) },
    });
  }
}

/**
 * `maps.startDraft` from an upload (AC-2): the site's next version number as a `pending` draft, an
 * empty document with the caller holding the lock, then the `prepare` job after commit.
 */
export async function startDraftFromUpload(ctx: MapsContext, sourceFileId: string) {
  const { tenantId, siteId, userId } = ctx.access;
  const map = await ctx.db.$transaction(async (tx) => {
    await labelAs(tx, ctx, MAP_AUDIT_ACTIONS.startDraft);
    refuseWhenClosed((await lockSiteForUpdate(tx, ctx.access)).status);
    if (await tx.layoutMap.findFirst({ where: { status: "draft" }, select: { id: true } }))
      throw new MapError("draft_exists");
    const file = await tx.storedFile.findFirst({
      where: { id: sourceFileId, kind: "layout_plan" },
      select: { id: true },
    });
    if (!file) throw new MapError("file_not_plan");
    const { _max } = await tx.layoutMap.aggregate({ _max: { version: true } });
    const created = await tx.layoutMap.create({
      data: { tenantId, siteId, version: (_max.version ?? 0) + 1, sourceFileId },
      select: { id: true, version: true },
    });
    await tx.mapDraft.create({
      data: {
        layoutMapId: created.id,
        tenantId,
        siteId,
        doc: EMPTY_DOC,
        lockHolderId: userId,
        lockToken: randomUUID(),
        lockSeenAt: new Date(),
        updatedBy: userId,
      },
    });
    return created;
  });
  await enqueuePrepare(ctx, map.id);
  logMap(ctx, { action: "start_draft", siteId, layoutMapId: map.id, version: map.version, outcome: "started" });
  return { layoutMapId: map.id, version: map.version };
}

/** A plot row as a copied draft starts from it: the board's current number and details. */
type CopiedPlotRow = Omit<LivePlot, "status" | "areaSqft"> & { areaSqft: number };

/** A plot row's details in the draft document; the area is typed only when it is not width × depth. */
function plotDetailsOf(plotId: string, row: CopiedPlotRow | undefined): PlotDetails {
  if (!row) return { ...emptyPlotDetails(), plotId };
  const fromSides = row.widthFt !== null && row.depthFt !== null ? round2(row.widthFt * row.depthFt) : null;
  const typed = fromSides === null || fromSides !== round2(row.areaSqft);
  return {
    plotId,
    number: row.number,
    widthFt: row.widthFt,
    depthFt: row.depthFt,
    areaSqft: typed ? round2(row.areaSqft) : null,
    areaSource: typed ? "typed" : "dims",
    facing: row.facing,
    isCorner: row.isCorner,
    roadWidthM: row.roadWidthM,
    gardenFacing: row.gardenFacing,
    mainRoad: row.mainRoad,
    tags: row.tags,
  };
}

/**
 * `maps.startDraft` from the published version (AC-14): the same plan and canvas, `ready` at once, and a
 * document rebuilt from the version's frozen shapes. Each plot shape keeps its plot's id, and its number
 * and details come from the plot row as it is now, so the draft starts from what the board shows.
 */
export async function startDraftFromPublished(ctx: MapsContext) {
  const { tenantId, siteId, userId } = ctx.access;
  const map = await ctx.db.$transaction(async (tx) => {
    await labelAs(tx, ctx, MAP_AUDIT_ACTIONS.startDraft);
    refuseWhenClosed((await lockSiteForUpdate(tx, ctx.access)).status);
    if (await tx.layoutMap.findFirst({ where: { status: "draft" }, select: { id: true } }))
      throw new MapError("draft_exists");
    const published = await tx.layoutMap.findFirst({
      where: { status: "published" },
      select: {
        id: true,
        sourceFileId: true,
        sourcePages: true,
        backgroundFileId: true,
        previewFileId: true,
        canvasWidth: true,
        canvasHeight: true,
        scaleLine: true,
        northDeg: true,
        labels: true,
        summary: true,
        expectedRanges: true,
        planTable: true,
        shapes: { select: { id: true, kind: true, plotId: true, label: true, polygon: true }, orderBy: { id: "asc" } },
      },
    });
    if (!published) throw new MapError("no_published_map");

    // Soft deleted rows too: a plot removed since keeps its stale id, which the publish ignores.
    const plotIds = published.shapes.flatMap((shape) => (shape.plotId === null ? [] : [shape.plotId]));
    const rows = await tx.$queryRaw<(CopiedPlotRow & { id: string })[]>`
      SELECT id, number, width_ft::float8 AS "widthFt", depth_ft::float8 AS "depthFt", area_sqft::float8 AS "areaSqft",
        facing::text AS facing, is_corner AS "isCorner", road_width_m::float8 AS "roadWidthM",
        garden_facing AS "gardenFacing", main_road AS "mainRoad", tags
      FROM plot
      WHERE tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid AND id = ANY(${plotIds}::uuid[])`;
    const byId = new Map(rows.map((row) => [row.id, row]));
    const scaleLine = published.scaleLine as Omit<ScaleLine, "needsReview"> | null;
    const planTable = planTableSchema.safeParse(published.planTable);
    const doc: MapDoc = {
      schema: 2,
      shapes: published.shapes.map((shape) => ({
        id: shape.id,
        kind: shape.kind,
        points: shape.polygon as Pt[],
        origin: "drawn",
        needsReview: false,
        label: shape.kind === "plot" ? null : shape.label,
        plot: shape.plotId === null ? null : plotDetailsOf(shape.plotId, byId.get(shape.plotId)),
      })),
      labels: published.labels as Label[],
      // A published scale was reviewed; the table comes back with its boxes (spec 0008, AC-18).
      scaleLine: scaleLine && { ...scaleLine, needsReview: false },
      northDeg: published.northDeg === null ? null : Number(published.northDeg),
      summary: published.summary as MapDoc["summary"],
      expectedRanges: published.expectedRanges,
      planTable: planTable.success ? planTable.data : [],
    };

    const { _max } = await tx.layoutMap.aggregate({ _max: { version: true } });
    const created = await tx.layoutMap.create({
      data: {
        tenantId,
        siteId,
        version: (_max.version ?? 0) + 1,
        basedOnId: published.id,
        sourceFileId: published.sourceFileId,
        sourcePages: published.sourcePages,
        backgroundFileId: published.backgroundFileId,
        previewFileId: published.previewFileId,
        canvasWidth: published.canvasWidth,
        canvasHeight: published.canvasHeight,
        prepStatus: "ready",
      },
      select: { id: true, version: true },
    });
    await tx.mapDraft.create({
      data: {
        layoutMapId: created.id,
        tenantId,
        siteId,
        doc,
        lockHolderId: userId,
        lockToken: randomUUID(),
        lockSeenAt: new Date(),
        updatedBy: userId,
      },
    });
    return created;
  });
  logMap(ctx, { action: "start_draft", siteId, layoutMapId: map.id, version: map.version, outcome: "copied" });
  await ctx.live.publishAfterCommit(siteId, [draftEvent(ctx, map.id, "prepared")]);
  return { layoutMapId: map.id, version: map.version };
}

/**
 * The stored draft document in the current format (spec 0008, AC-20). Before the plan is ready there is no
 * canvas and nothing to edit yet; a ready draft that no longer parses is a real failure, never an empty map.
 */
function storedDoc(doc: unknown, width: number | null, height: number | null): MapDoc {
  if (!width || !height) return EMPTY_DOC;
  const parsed = parseMapDoc(doc, { width, height });
  if (!parsed.ok) throw new Error(`Stored draft document does not parse (${parsed.problem.kind})`);
  return parsed.doc;
}

/** `maps.draft`: everything the editor opens with, and what detection found. Never the lock token. */
export async function readDraft(ctx: MapsContext, layoutMapId: string) {
  const map = await ctx.db.layoutMap.findFirst({
    where: { id: layoutMapId, status: "draft" },
    select: {
      version: true,
      prepStatus: true,
      prepError: true,
      sourcePages: true,
      backgroundFileId: true,
      canvasWidth: true,
      canvasHeight: true,
      detection: true,
      draft: { select: { doc: true, revision: true, lockHolderId: true, lockSeenAt: true } },
    },
  });
  if (!map?.draft) throw notFound();
  const names = await userNames(ctx.resolver, map.draft.lockHolderId ? [map.draft.lockHolderId] : []);
  const { draft, detection, ...version } = map;
  const report = detectionReportSchema.safeParse(detection);
  return {
    ...version,
    doc: storedDoc(draft.doc, version.canvasWidth, version.canvasHeight),
    detection: report.success ? report.data : null,
    revision: draft.revision,
    lock: lockOf(ctx, names, draft.lockHolderId, draft.lockSeenAt),
  };
}

/**
 * `maps.lock` (AC-16): takes the lock when it is free or already the caller's, or on a takeover. Every
 * call issues a new token, so the same admin's older tab loses the lock.
 */
export async function lockDraft(ctx: MapsContext, input: { layoutMapId: string; takeOver: boolean }) {
  const { tenantId, siteId, userId } = ctx.access;
  const token = randomUUID();
  const result = await ctx.db.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ previousHolderId: string | null }[]>`
      WITH old AS (
        SELECT lock_holder_id FROM map_draft
        WHERE layout_map_id = ${input.layoutMapId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
        FOR UPDATE
      )
      UPDATE map_draft SET lock_holder_id = ${userId}, lock_token = ${token}::uuid, lock_seen_at = now()
      WHERE layout_map_id = ${input.layoutMapId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
        AND (lock_token IS NULL OR lock_holder_id = ${userId} OR ${input.takeOver})
      RETURNING (SELECT lock_holder_id FROM old) AS "previousHolderId"`;
    if (row) return { taken: true as const, previousHolderId: row.previousHolderId };
    const [current] = await tx.$queryRaw<{ holderId: string; seenAt: Date }[]>`
      SELECT lock_holder_id AS "holderId", lock_seen_at AS "seenAt" FROM map_draft
      WHERE layout_map_id = ${input.layoutMapId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid`;
    return { taken: false as const, current };
  });

  if (!result.taken) {
    if (!result.current) throw new MapError("not_draft");
    const names = await userNames(ctx.resolver, [result.current.holderId]);
    throw new MapError("locked_by_other", {
      holderName: names.get(result.current.holderId) ?? "",
      seenAt: result.current.seenAt.toISOString(),
    });
  }

  const takeover = result.previousHolderId !== null && result.previousHolderId !== userId;
  logMap(ctx, { action: takeover ? "takeover" : "lock", siteId, layoutMapId: input.layoutMapId, outcome: "locked" });
  await ctx.live.publishAfterCommit(siteId, [draftEvent(ctx, input.layoutMapId, "lock")]);
  return { lockToken: token };
}

/**
 * `maps.heartbeat` (AC-16): every 30 seconds the lock holder's editor says it is still there. A token
 * that no longer holds the lock answers `lock_lost`, so a taken over editor turns read only.
 */
export async function heartbeatDraft(ctx: MapsContext, input: { layoutMapId: string; lockToken: string }) {
  const { tenantId, siteId } = ctx.access;
  await ctx.db.$transaction(async (tx) => {
    const touched = await tx.$executeRaw`
      UPDATE map_draft SET lock_seen_at = now()
      WHERE layout_map_id = ${input.layoutMapId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
        AND lock_token = ${input.lockToken}::uuid`;
    if (touched > 0) return;
    const draft = await tx.mapDraft.findFirst({
      where: { layoutMapId: input.layoutMapId },
      select: { layoutMapId: true },
    });
    throw new MapError(draft ? "lock_lost" : "not_draft");
  });
  return { ok: true as const };
}

/**
 * `maps.unlock`: the holder leaves the editor and frees the lock, so the map page shows nobody editing.
 * Idempotent: a token that no longer holds the lock, or a draft already gone, changes nothing.
 */
export async function unlockDraft(ctx: MapsContext, input: { layoutMapId: string; lockToken: string }) {
  const { tenantId, siteId } = ctx.access;
  const freed = await ctx.db.$transaction(
    (tx) => tx.$executeRaw`
      UPDATE map_draft SET lock_holder_id = NULL, lock_token = NULL, lock_seen_at = NULL
      WHERE layout_map_id = ${input.layoutMapId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
        AND lock_token = ${input.lockToken}::uuid`,
  );
  if (freed > 0) {
    logMap(ctx, { action: "unlock", siteId, layoutMapId: input.layoutMapId, outcome: "unlocked" });
    await ctx.live.publishAfterCommit(siteId, [draftEvent(ctx, input.layoutMapId, "lock")]);
  }
  return { ok: true as const };
}

/** The version's canvas, once its plan is ready; the document's points must lie on it. */
async function readyCanvas(ctx: MapsContext, layoutMapId: string): Promise<Canvas> {
  const map = await ctx.db.layoutMap.findFirst({
    where: { id: layoutMapId, status: "draft" },
    select: { prepStatus: true, canvasWidth: true, canvasHeight: true },
  });
  if (!map) throw new MapError("not_draft");
  if (map.prepStatus !== "ready" || !map.canvasWidth || !map.canvasHeight) throw new MapError("not_ready");
  return { width: map.canvasWidth, height: map.canvasHeight };
}

/**
 * `maps.saveDraft` (AC-17): the whole document, only by the lock holder and only on top of the revision
 * it was built from. Not audited: map_draft is the working copy.
 */
export async function saveDraft(
  ctx: MapsContext,
  input: { layoutMapId: string; lockToken: string; baseRevision: number; doc: unknown },
) {
  const { tenantId, siteId, userId } = ctx.access;
  const parsed = parseMapDoc(input.doc, await readyCanvas(ctx, input.layoutMapId));
  if (!parsed.ok) throw docRefusal(parsed.problem);

  const revision = await ctx.db.$transaction(async (tx) => {
    await refuseClosedSite(tx, ctx.access);
    const [row] = await tx.$queryRaw<{ revision: number }[]>`
      UPDATE map_draft
      SET doc = ${JSON.stringify(parsed.doc)}::jsonb, revision = revision + 1, lock_seen_at = now(),
        updated_at = now(), updated_by = ${userId}
      WHERE layout_map_id = ${input.layoutMapId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
        AND lock_token = ${input.lockToken}::uuid AND revision = ${input.baseRevision}
      RETURNING revision`;
    if (row) return row.revision;
    const [current] = await tx.$queryRaw<{ token: string | null }[]>`
      SELECT lock_token::text AS token FROM map_draft
      WHERE layout_map_id = ${input.layoutMapId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid`;
    if (!current) throw new MapError("not_draft");
    throw new MapError(current.token === input.lockToken ? "stale_revision" : "lock_lost");
  });
  logMap(ctx, {
    action: "save",
    siteId,
    layoutMapId: input.layoutMapId,
    shapes: parsed.doc.shapes.length,
    outcome: "saved",
  });
  return { revision };
}

/**
 * `maps.discard` (AC-18): the draft version becomes `discarded` (its number is never used again), its
 * document goes, and a preparation still waiting is cancelled. A ready draft needs the caller's lock; a
 * draft still preparing or failed needs none. The published map is untouched.
 */
export async function discardDraft(ctx: MapsContext, input: { layoutMapId: string; lockToken?: string | undefined }) {
  const { tenantId, siteId } = ctx.access;
  await ctx.db.$transaction(async (tx) => {
    await labelAs(tx, ctx, MAP_AUDIT_ACTIONS.discard);
    const [draft] = await tx.$queryRaw<{ prepStatus: string; token: string | null }[]>`
      SELECT m.prep_status::text AS "prepStatus", d.lock_token::text AS token
      FROM layout_map m JOIN map_draft d ON d.layout_map_id = m.id
      WHERE m.id = ${input.layoutMapId}::uuid AND m.tenant_id = ${tenantId}::uuid AND m.site_id = ${siteId}::uuid
        AND m.status = 'draft'
      FOR UPDATE`;
    if (!draft) throw new MapError("not_draft");
    if (draft.prepStatus === "ready" && (input.lockToken === undefined || draft.token !== input.lockToken)) {
      throw new MapError("lock_lost");
    }
    await tx.$executeRaw`
      UPDATE layout_map SET status = 'discarded', discarded_at = now(), updated_at = now()
      WHERE id = ${input.layoutMapId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid AND status = 'draft'`;
    await tx.mapDraft.deleteMany({ where: { layoutMapId: input.layoutMapId } });
  });

  logMap(ctx, { action: "discard", siteId, layoutMapId: input.layoutMapId, outcome: "discarded" });
  await ctx.live.publishAfterCommit(siteId, [draftEvent(ctx, input.layoutMapId, "discarded")]);
  // Best effort: a job already running ends at its zero row update, which removes its file.
  await ctx.jobs.removeWaiting("plans", prepareJobId(input.layoutMapId)).catch(() => false);
  return { ok: true as const };
}

/** Plot values as the batched statements bind them: one array per column, in update order. */
function columns(rows: readonly { id: string; values: PlotValues }[]) {
  return {
    ids: rows.map((row) => row.id),
    numbers: rows.map((row) => row.values.number),
    widths: rows.map((row) => row.values.widthFt),
    depths: rows.map((row) => row.values.depthFt),
    areas: rows.map((row) => row.values.areaSqft),
    facings: rows.map((row) => row.values.facing),
    corners: rows.map((row) => row.values.isCorner),
    roads: rows.map((row) => row.values.roadWidthM),
    gardens: rows.map((row) => row.values.gardenFacing),
    mains: rows.map((row) => row.values.mainRoad),
    tags: rows.map((row) => JSON.stringify(row.values.tags)),
  };
}

/** A locked plot that a conditional write did not return: the publish rolls back and names it (AC-15). */
function plotChanged(
  plots: readonly LockedPlot[],
  expected: readonly string[],
  returned: readonly { id: string }[],
): MapError | null {
  const got = new Set(returned.map((row) => row.id));
  const missing = expected.find((id) => !got.has(id));
  if (missing === undefined) return null;
  const plot = plots.find((candidate) => candidate.id === missing);
  return new MapError("plot_changed", { number: plot?.number ?? "", status: plot?.status ?? "" });
}

/**
 * `maps.publish` (AC-13 to AC-15): in one audited transaction, rechecks the draft against the locked
 * plot rows, writes the plots, freezes the shapes, archives the previous version, and publishes this one.
 * All or nothing; only a commit sends `map.published`.
 */
export async function publishMap(
  ctx: MapsContext,
  input: {
    layoutMapId: string;
    lockToken: string;
    baseRevision: number;
    acknowledgements: { checkId: string; reason: string }[];
  },
) {
  const { tenantId, siteId, userId } = ctx.access;
  const result = await ctx.db.$transaction(
    async (tx) => {
      // 1. The site row (refused once Closed, spec 0012), then the draft and its version, then every live plot of
      // the site by id.
      refuseWhenClosed((await lockSiteForUpdate(tx, ctx.access)).status);
      const [draft] = await tx.$queryRaw<{ doc: unknown; revision: number; token: string | null }[]>`
        SELECT doc, revision, lock_token::text AS token FROM map_draft
        WHERE layout_map_id = ${input.layoutMapId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
        FOR UPDATE`;
      if (!draft) throw new MapError("not_draft");
      if (draft.token !== input.lockToken) throw new MapError("lock_lost");
      if (draft.revision !== input.baseRevision) throw new MapError("stale_revision");
      const [map] = await tx.$queryRaw<
        {
          version: number;
          status: string;
          prepStatus: string;
          canvasWidth: number | null;
          canvasHeight: number | null;
        }[]
      >`
        SELECT version, status::text AS status, prep_status::text AS "prepStatus",
          canvas_width AS "canvasWidth", canvas_height AS "canvasHeight"
        FROM layout_map
        WHERE id = ${input.layoutMapId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
        FOR UPDATE`;
      if (!map || map.status !== "draft") throw new MapError("not_draft");
      if (map.prepStatus !== "ready" || !map.canvasWidth || !map.canvasHeight) throw new MapError("not_ready");
      await labelAs(tx, ctx, MAP_AUDIT_ACTIONS.publish, `Published version ${map.version}`);
      const plots = await tx.$queryRaw<LockedPlot[]>`
        SELECT id, number, width_ft::float8 AS "widthFt", depth_ft::float8 AS "depthFt", area_sqft::float8 AS "areaSqft",
          facing::text AS facing, is_corner AS "isCorner", road_width_m::float8 AS "roadWidthM",
          garden_facing AS "gardenFacing", main_road AS "mainRoad", tags, status::text AS status, sort_order AS "sortOrder"
        FROM plot
        WHERE tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid AND deleted_at IS NULL
        ORDER BY id
        FOR UPDATE`;

      // 2. The checks again, against the rows just locked (AC-15).
      const parsed = parseMapDoc(draft.doc, { width: map.canvasWidth, height: map.canvasHeight });
      if (!parsed.ok) throw docRefusal(parsed.problem);
      const doc = parsed.doc;
      const report = runChecks(doc, { canvas: { width: map.canvasWidth, height: map.canvasHeight }, plots });
      const changed = report.errors.find((issue) => PLOT_STATUS_CODES.includes(issue.code));
      if (changed)
        throw new MapError("plot_changed", {
          number: String(changed.detail.number),
          status: String(changed.detail.status),
        });
      const reasons = new Map(input.acknowledgements.map((ack) => [ack.checkId, ack.reason.trim()]));
      const unacknowledged = report.warnings.filter(
        (warning) => (reasons.get(warning.checkId)?.length ?? 0) < ACK_REASON_MIN,
      );
      if (report.errors.length > 0 || unacknowledged.length > 0) {
        throw new MapError("checks_failed", { errors: report.errors, unacknowledged });
      }

      // 3. Plot writes, batched; each compares the ids it returned with the ids it expected.
      const links = linkPlotShapes(doc.shapes.filter(isPlotShape), plots);
      const plan = planPlotWrites(doc, plots, links);

      if (plan.removals.length > 0) {
        const removed = await tx.$queryRaw<{ id: string }[]>`
          UPDATE plot SET deleted_at = now(), updated_at = now()
          WHERE id = ANY(${plan.removals}::uuid[]) AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
            AND deleted_at IS NULL AND status IN ('available', 'not_for_sale')
            AND NOT EXISTS (SELECT 1 FROM hold h WHERE h.plot_id = plot.id AND h.status = 'active')
            AND NOT EXISTS (
              SELECT 1 FROM booking b WHERE b.plot_id = plot.id AND b.status IN ('pending_approval', 'active', 'completed')
            )
          RETURNING id`;
        const refusal = plotChanged(plots, plan.removals, removed);
        if (refusal) throw refusal;
      }

      const viaTemporary = plan.updates.filter((update) => update.viaTemporary);
      if (viaTemporary.length > 0) {
        const ids = viaTemporary.map((update) => update.plotId);
        const moved = await tx.$queryRaw<{ id: string }[]>`
          UPDATE plot SET number = '~' || id::text, updated_at = now()
          WHERE id = ANY(${ids}::uuid[]) AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
            AND deleted_at IS NULL AND status NOT IN ('held', 'booked')
          RETURNING id`;
        const refusal = plotChanged(plots, ids, moved);
        if (refusal) throw refusal;
      }

      // Direct updates first, so a number a chain wants is free before the temporary ones take it.
      for (const batch of [plan.updates.filter((update) => !update.viaTemporary), viaTemporary]) {
        if (batch.length === 0) continue;
        const c = columns(batch.map((update) => ({ id: update.plotId, values: update.values })));
        const sizeChanged = batch.map((update) => update.sizeChanged);
        const updated = await tx.$queryRaw<{ id: string }[]>`
          UPDATE plot AS p
          SET number = u.number, width_ft = u.width_ft, depth_ft = u.depth_ft, area_sqft = u.area_sqft,
            facing = u.facing::"Facing", is_corner = u.is_corner, road_width_m = u.road_width_m,
            garden_facing = u.garden_facing, main_road = u.main_road,
            tags = ARRAY(SELECT jsonb_array_elements_text(u.tags::jsonb)), updated_at = now()
          FROM unnest(
            ${c.ids}::uuid[], ${c.numbers}::text[], ${c.widths}::numeric[], ${c.depths}::numeric[], ${c.areas}::numeric[],
            ${c.facings}::text[], ${c.corners}::boolean[], ${c.roads}::numeric[], ${c.gardens}::boolean[],
            ${c.mains}::boolean[], ${c.tags}::text[], ${sizeChanged}::boolean[]
          ) AS u(id, number, width_ft, depth_ft, area_sqft, facing, is_corner, road_width_m, garden_facing, main_road, tags, size_changed)
          WHERE p.id = u.id AND p.tenant_id = ${tenantId}::uuid AND p.site_id = ${siteId}::uuid AND p.deleted_at IS NULL
            AND (NOT u.size_changed OR p.status NOT IN ('held', 'booked'))
          RETURNING p.id`;
        const refusal = plotChanged(plots, c.ids, updated);
        if (refusal) throw refusal;
      }

      const createdIds = new Map<string, string>();
      if (plan.creates.length > 0) {
        const rows = await tx.plot.createManyAndReturn({
          data: plan.creates.map((create) => ({ tenantId, siteId, ...create.values, sortOrder: create.sortOrder })),
          select: { id: true, number: true },
        });
        const byNumber = new Map(rows.map((row) => [row.number, row.id]));
        for (const create of plan.creates) createdIds.set(create.shapeId, byNumber.get(create.values.number)!);
      }

      if (plan.sortOrders.length > 0) {
        await tx.$executeRaw`
          UPDATE plot AS p SET sort_order = u.sort_order, updated_at = now()
          FROM unnest(${plan.sortOrders.map((row) => row.plotId)}::uuid[], ${plan.sortOrders.map((row) => row.sortOrder)}::int[])
            AS u(id, sort_order)
          WHERE p.id = u.id AND p.tenant_id = ${tenantId}::uuid AND p.site_id = ${siteId}::uuid`;
      }

      // 4. The frozen shapes of this version.
      await tx.mapShape.createMany({
        data: doc.shapes.map((shape) => ({
          tenantId,
          siteId,
          layoutMapId: input.layoutMapId,
          kind: shape.kind,
          plotId: shape.kind === "plot" ? (links.byShape.get(shape.id) ?? createdIds.get(shape.id)!) : null,
          label: shape.kind === "plot" ? null : shape.label,
          polygon: shape.points.map(roundPoint),
        })),
      });

      // 5. Archive the published version, then publish this one with what was checked and accepted.
      const [{ earlier }] = await tx.$queryRaw<[{ earlier: number }]>`
        SELECT count(*)::int AS earlier FROM layout_map
        WHERE tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid AND status IN ('published', 'archived')`;
      await tx.$executeRaw`
        UPDATE layout_map SET status = 'archived', archived_at = now(), updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid AND status = 'published'`;
      const acknowledgements = report.warnings.map((warning) => ({
        checkId: warning.checkId,
        kind: warning.code,
        detail: warning.detail,
        reason: reasons.get(warning.checkId)!,
      }));
      // The version keeps the scale as { a, b, lengthFt }: a published scale is a reviewed one.
      const scaleLine = doc.scaleLine && { a: doc.scaleLine.a, b: doc.scaleLine.b, lengthFt: doc.scaleLine.lengthFt };
      await tx.$executeRaw`
        UPDATE layout_map
        SET status = 'published', published_at = now(), published_by = ${userId},
          scale_ft_per_unit = ${scaleFromLine(doc.scaleLine)}, scale_line = ${JSON.stringify(scaleLine)}::jsonb,
          north_deg = ${doc.northDeg}, labels = ${JSON.stringify(doc.labels)}::jsonb, summary = ${JSON.stringify(doc.summary)}::jsonb,
          expected_ranges = ${doc.expectedRanges}::text[], acknowledgements = ${JSON.stringify(acknowledgements)}::jsonb,
          plan_table = ${JSON.stringify(doc.planTable)}::jsonb, updated_at = now()
        WHERE id = ${input.layoutMapId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid AND status = 'draft'`;

      // 6. The site's first publish moves it to pre launch (spec 0012 owns every other move), from now.
      const preLaunched =
        earlier === 0 &&
        (await tx.$executeRaw`
          UPDATE site SET status = 'pre_launch', status_changed_at = now(), updated_at = now()
          WHERE id = ${siteId}::uuid AND tenant_id = ${tenantId}::uuid AND status = 'draft'`) === 1;

      // 7. The working copy goes with the draft.
      await tx.mapDraft.deleteMany({ where: { layoutMapId: input.layoutMapId } });

      return {
        version: map.version,
        shapes: doc.shapes.length,
        plotsCreated: plan.creates.length,
        plotsUpdated: plan.updates.length,
        plotsRemoved: plan.removals.length,
        preLaunched,
      };
    },
    { maxWait: 10_000, timeout: 60_000 },
  );

  const { preLaunched, ...counts } = result;
  logMap(ctx, { action: "publish", siteId, layoutMapId: input.layoutMapId, ...counts, outcome: "published" });
  const at = new Date().toISOString();
  await ctx.live.publishAfterCommit(siteId, [
    { type: "map.published", siteId, layoutMapId: input.layoutMapId, version: result.version, at },
    // Spec 0012, AC-17: open profiles, dashboards, and shells read the new status.
    ...(preLaunched ? [{ type: "site.status_changed" as const, siteId, status: "pre_launch", at }] : []),
  ]);
  return {
    version: result.version,
    plotsCreated: result.plotsCreated,
    plotsUpdated: result.plotsUpdated,
    plotsRemoved: result.plotsRemoved,
  };
}

export type PublishedShape = { id: string; kind: ShapeKind; plotId: string | null; label: string | null; points: Pt[] };

/** The published version as Valkey holds it: the same for every role, the preview id included (spec 0009). */
type CachedMap = {
  layoutMapId: string;
  version: number;
  canvasWidth: number;
  canvasHeight: number;
  northDeg: number | null;
  scaleFtPerUnit: number;
  labels: Label[];
  shapes: PublishedShape[];
  previewFileId: string | null;
  planTableRows: number;
};

/**
 * One caller's `maps.published`: the cached map with its preview id turned into `planImage` through the
 * plan rule (spec 0009, AC-14), so the cached object never reaches the wire as is.
 */
export type PublishedMap = Omit<CachedMap, "previewFileId"> & { planImage: { fileId: string } | null };

/**
 * `maps.published` (AC-20): the current published version, or a named published or archived one. A
 * version never changes, so its JSON is cached per version for a day.
 */
export async function publishedMap(ctx: MapsContext, version: number | undefined): Promise<PublishedMap | null> {
  // The site's switch comes fresh from Postgres on every call, never from the cache (spec 0009).
  const map = await ctx.db.layoutMap.findFirst({
    where: version === undefined ? { status: "published" } : { version, status: { in: ["published", "archived"] } },
    select: { id: true, status: true, site: { select: { showPlan: true } } },
  });
  if (!map) {
    if (version !== undefined) throw notFound();
    return null;
  }

  const cached = await ctx.live.readPublishedMap(map.id);
  const { previewFileId, ...shared } = cached
    ? (JSON.parse(cached) as CachedMap)
    : await cachePublishedMap(ctx, map.id);
  const seen =
    previewFileId !== null &&
    canSeePlan({
      planMode: planModeOf(ctx.access),
      showPlan: map.site.showPlan,
      version: map.status === "published" ? "current" : "archived",
    });
  logMap(ctx, {
    action: "published",
    siteId: ctx.access.siteId,
    version: shared.version,
    cache: cached ? "hit" : "miss",
    shapes: shared.shapes.length,
    planImage: seen,
  });
  return { ...shared, planImage: seen ? { fileId: previewFileId } : null };
}

/** Reads one version for the cache: a version never changes, so its JSON is cached for a day. */
async function cachePublishedMap(ctx: MapsContext, layoutMapId: string): Promise<CachedMap> {
  const full = await ctx.db.layoutMap.findFirst({
    where: { id: layoutMapId },
    select: {
      version: true,
      canvasWidth: true,
      canvasHeight: true,
      northDeg: true,
      scaleFtPerUnit: true,
      labels: true,
      previewFileId: true,
      planTable: true,
      shapes: { select: { id: true, kind: true, plotId: true, label: true, polygon: true }, orderBy: { id: "asc" } },
    },
  });
  if (!full?.canvasWidth || !full.canvasHeight || !full.scaleFtPerUnit) throw notFound();
  const result: CachedMap = {
    layoutMapId,
    version: full.version,
    canvasWidth: full.canvasWidth,
    canvasHeight: full.canvasHeight,
    northDeg: full.northDeg === null ? null : Number(full.northDeg),
    scaleFtPerUnit: Number(full.scaleFtPerUnit),
    labels: full.labels as Label[],
    shapes: full.shapes.map((shape) => ({
      id: shape.id,
      kind: shape.kind,
      plotId: shape.plotId,
      label: shape.label,
      points: shape.polygon as Pt[],
    })),
    previewFileId: full.previewFileId,
    planTableRows: planTableSchema.safeParse(full.planTable).data?.length ?? 0,
  };
  await ctx.live.writePublishedMap(layoutMapId, JSON.stringify(result));
  return result;
}

/**
 * `maps.planTable` (spec 0009, AC-12): the current published version's plan table, each row's plot
 * number and area on plan in the table's own order. The rows' boxes (where they sit on the drawing)
 * stay with the editor. Empty with no map.
 */
export async function planTable(
  ctx: MapsContext,
): Promise<{ version: number | null; rows: { number: string; areaSqft: number | null }[] }> {
  const map = await ctx.db.layoutMap.findFirst({
    where: { status: "published" },
    select: { version: true, planTable: true },
  });
  const rows = (map && planTableSchema.safeParse(map.planTable).data) ?? [];
  logMap(ctx, { action: "plan_table", siteId: ctx.access.siteId, version: map?.version, rows: rows.length });
  return { version: map?.version ?? null, rows: rows.map(({ number, areaSqft }) => ({ number, areaSqft })) };
}
