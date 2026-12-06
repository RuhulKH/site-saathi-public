import { LiveChildrenError, NotFoundError, softDelete, type Transaction } from "@site-saathi/db";

import { notFound } from "../../access/errors";
import { findInScopeOrThrow } from "../../access/find";
import type { SiteAccess } from "../../access/resolver";
import { lockSite, lockSiteForUpdate } from "../bookings/steps";
import { refuseWhenClosed } from "../sites/closed";
import type { CalendarDate } from "./dates";
import { todayOf } from "./ledger";
import { stagesInUse, uniqueIndexOf, type PlansContext, type StageView } from "./plans";

// A site's development stages (spec 0011, AC-2). Marking, correcting, undoing, and archiving a stage take the
// site row FOR UPDATE, so they serialize with bookings, collections, plan changes, and plan saves (all FOR
// SHARE); adding, renaming, and moving take it FOR SHARE. Raw SQL binds tenant_id and site_id from ctx.access.

type Scope = Pick<SiteAccess, "tenantId" | "siteId">;

/** The call's fields on the request's wide event (spec 0011, Observability): ids, counts, outcomes, never reasons. */
type StageLogFields = {
  action: "create" | "update" | "archive" | "mark_reached" | "undo";
  milestoneId?: string;
  rowsDated?: number;
  rowsCleared?: number;
  correction?: boolean;
  outcome: string;
};

function logStage(ctx: Pick<PlansContext, "log">, fields: StageLogFields) {
  ctx.log?.set({ milestones: fields });
}

type StageRow = { id: string; name: string; sortOrder: number; reachedOn: CalendarDate | null };

/** The site's live stages in their order: by position, ties by name (AC-2). */
function liveStages(tx: Transaction, scope: Scope): Promise<StageRow[]> {
  return tx.$queryRaw<StageRow[]>`
    SELECT id, name, sort_order AS "sortOrder", reached_on::text AS "reachedOn" FROM site_milestone
    WHERE tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid AND deleted_at IS NULL
    ORDER BY sort_order, name, id`;
}

/** A live stage, read under the site lock every stage change takes. An archived one is NOT_FOUND. */
async function stageUnderLock(tx: Transaction, scope: Scope, milestoneId: string): Promise<StageRow> {
  const [row] = await tx.$queryRaw<StageRow[]>`
    SELECT id, name, sort_order AS "sortOrder", reached_on::text AS "reachedOn" FROM site_milestone
    WHERE id = ${milestoneId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid
      AND deleted_at IS NULL`;
  if (!row) throw notFound();
  return row;
}

/** Whether another live stage of the site has this name, ignoring case (`site_milestone_name_key`). */
async function stageNameTaken(tx: Transaction, scope: Scope, name: string, exceptId: string | null): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM site_milestone
    WHERE tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid AND deleted_at IS NULL
      AND lower(name) = lower(${name}) AND id IS DISTINCT FROM ${exceptId}::uuid
    LIMIT 1`;
  return rows.length > 0;
}

export type SaveStageResult = { outcome: "saved"; stage: StageView } | { outcome: "name_taken" };

/** `milestones.create` (AC-2): a pending stage, placed after every other. */
export async function createStage(ctx: PlansContext, input: { name: string }): Promise<SaveStageResult> {
  const { tenantId, siteId } = ctx.access;
  let result: SaveStageResult;
  try {
    result = await ctx.db.$transaction(async (tx): Promise<SaveStageResult> => {
      refuseWhenClosed((await lockSite(tx, ctx.access, { gate: false })).status);
      if (await stageNameTaken(tx, ctx.access, input.name, null)) return { outcome: "name_taken" };
      const [created] = await tx.$queryRaw<StageRow[]>`
        INSERT INTO site_milestone (tenant_id, site_id, name, sort_order)
        SELECT ${tenantId}::uuid, ${siteId}::uuid, ${input.name}, COALESCE(max(sort_order), 0) + 1
        FROM site_milestone WHERE tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
        RETURNING id, name, sort_order AS "sortOrder", reached_on::text AS "reachedOn"`;
      if (!created) throw new Error("milestones.create: the insert returned no row");
      return { outcome: "saved", stage: { ...created, inUse: false } };
    });
  } catch (error) {
    // Another admin added a stage with the same name at the same moment.
    if (uniqueIndexOf(error) !== "site_milestone_name_key") throw error;
    result = { outcome: "name_taken" };
  }

  logStage(ctx, {
    action: "create",
    outcome: result.outcome,
    ...(result.outcome === "saved" ? { milestoneId: result.stage.id } : {}),
  });
  return result;
}

/**
 * Positions after the stages at `from` and `to` (neighbours) trade places: their two values swapped, or, when
 * the two tie (two stages added at once), every live stage numbered 1 to n in the new order. Changed rows only.
 */
function movedOrders(order: readonly StageRow[], from: number, to: number): { id: string; sortOrder: number }[] {
  const moving = order[from];
  const other = order[to];
  if (!moving || !other) return [];
  if (moving.sortOrder !== other.sortOrder) {
    return [
      { id: moving.id, sortOrder: other.sortOrder },
      { id: other.id, sortOrder: moving.sortOrder },
    ];
  }
  const next = order.map((stage, index) => (index === from ? other : index === to ? moving : stage));
  return next.flatMap((stage, index) =>
    stage.sortOrder === index + 1 ? [] : [{ id: stage.id, sortOrder: index + 1 }],
  );
}

/**
 * `milestones.update` (AC-2): renames a stage, or moves it up or down past its neighbour by trading positions
 * (rows locked and changed in ascending id). Moving the first up or the last down changes nothing.
 */
export async function updateStage(
  ctx: PlansContext,
  input: { milestoneId: string; name?: string | undefined; move?: "up" | "down" | undefined },
): Promise<SaveStageResult> {
  const { tenantId, siteId, userId } = ctx.access;
  await findInScopeOrThrow(ctx, "siteMilestone", input.milestoneId);
  let result: SaveStageResult;
  try {
    result = await ctx.db.$transaction(async (tx): Promise<SaveStageResult> => {
      refuseWhenClosed((await lockSite(tx, ctx.access, { gate: false })).status);
      const order = await liveStages(tx, ctx.access);
      const at = order.findIndex((stage) => stage.id === input.milestoneId);
      const stage = order[at];
      // Archived since it was read.
      if (!stage) throw notFound();
      let saved = stage;

      if (input.name !== undefined && input.name !== stage.name) {
        if (await stageNameTaken(tx, ctx.access, input.name, stage.id)) return { outcome: "name_taken" };
        await tx.$executeRaw`
          UPDATE site_milestone SET name = ${input.name}, updated_at = now(), updated_by = ${userId}
          WHERE id = ${stage.id}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
            AND deleted_at IS NULL`;
        saved = { ...saved, name: input.name };
      }

      const to = input.move === "up" ? at - 1 : input.move === "down" ? at + 1 : at;
      const changes = to === at ? [] : movedOrders(order, at, to);
      if (changes.length > 0) {
        const ids = changes.map((change) => change.id);
        await tx.$queryRaw`
          SELECT id FROM site_milestone
          WHERE id = ANY(${ids}::uuid[]) AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
          ORDER BY id
          FOR UPDATE`;
        await tx.$executeRaw`
          UPDATE site_milestone m SET sort_order = r.sort_order, updated_at = now(), updated_by = ${userId}
          FROM jsonb_to_recordset(${JSON.stringify(changes.map((change) => ({ id: change.id, sort_order: change.sortOrder })))}::jsonb)
            AS r(id uuid, sort_order int)
          WHERE m.id = r.id AND m.tenant_id = ${tenantId}::uuid AND m.site_id = ${siteId}::uuid`;
        saved = { ...saved, sortOrder: changes.find((change) => change.id === stage.id)?.sortOrder ?? saved.sortOrder };
      }

      const inUse = await stagesInUse(tx, ctx.access, [stage.id]);
      return { outcome: "saved", stage: { ...saved, inUse: inUse.has(stage.id) } };
    });
  } catch (error) {
    if (uniqueIndexOf(error) !== "site_milestone_name_key") throw error;
    result = { outcome: "name_taken" };
  }

  logStage(ctx, { action: "update", milestoneId: input.milestoneId, outcome: result.outcome });
  return result;
}

/**
 * `milestones.archive` (AC-2): spec 0003's soft delete, refused with `stage_in_use` while a live plan's rows name
 * the stage or a live installment waits for it. It takes the site row FOR UPDATE, so no plan save, booking, or
 * plan change can start using the stage meanwhile.
 */
export async function archiveStage(
  ctx: PlansContext,
  milestoneId: string,
): Promise<{ outcome: "archived" | "stage_in_use" }> {
  const { tenantId, userId } = ctx.access;
  await findInScopeOrThrow(ctx, "siteMilestone", milestoneId);
  const outcome = await ctx.db.$transaction(async (tx) => {
    refuseWhenClosed((await lockSiteForUpdate(tx, ctx.access)).status);
    try {
      await softDelete(tx, "siteMilestone", milestoneId, { tenantId, by: userId });
      return "archived" as const;
    } catch (error) {
      if (error instanceof LiveChildrenError) return "stage_in_use" as const;
      // Archived by someone else since it was read.
      if (error instanceof NotFoundError) throw notFound();
      throw error;
    }
  });

  logStage(ctx, { action: "archive", milestoneId, outcome });
  return { outcome };
}

/**
 * Dates every live installment waiting for a stage (AC-2), or undates them with null, in one statement: the later
 * of the stage's date and the row's plan start, plus its days to pay. Paid rows and rows of bookings that are no
 * longer active are included on purpose, since their due date is for the record (#32 reads it). Money never
 * moves. Returns how many rows it changed.
 */
function dateStageRows(
  tx: Transaction,
  scope: Scope,
  milestoneId: string,
  reachedOn: CalendarDate | null,
): Promise<number> {
  return tx.$executeRaw`
    UPDATE installment i
    SET due_date = CASE WHEN ${reachedOn}::date IS NULL THEN NULL
        ELSE greatest(${reachedOn}::date, bp.starts_on) + i.days_to_pay END,
      updated_at = now()
    FROM booking_plan bp
    WHERE i.milestone_id = ${milestoneId}::uuid AND i.tenant_id = ${scope.tenantId}::uuid
      AND i.site_id = ${scope.siteId}::uuid AND i.status <> 'superseded' AND bp.id = i.booking_plan_id`;
}

export type MarkReachedResult = { outcome: "reached"; rowsDated: number } | { outcome: "bad_date" | "reason_required" };

/**
 * `milestones.markReached` (AC-2): a pending stage is marked with no reason, which clears the last one; a reached
 * stage's date is corrected only with a reason. The date is no later than today in Asia/Kolkata. Then every live
 * installment on the stage gets its due date (`dateStageRows`), and the answer says how many.
 */
export async function markStageReached(
  ctx: PlansContext,
  input: { milestoneId: string; reachedOn: CalendarDate; reason?: string | undefined },
): Promise<MarkReachedResult> {
  const { tenantId, siteId, userId } = ctx.access;
  await findInScopeOrThrow(ctx, "siteMilestone", input.milestoneId);
  let correction = false;
  const result = await ctx.db.$transaction(async (tx): Promise<MarkReachedResult> => {
    await lockSiteForUpdate(tx, ctx.access);
    const stage = await stageUnderLock(tx, ctx.access, input.milestoneId);
    if (input.reachedOn > (await todayOf(tx))) return { outcome: "bad_date" };
    correction = stage.reachedOn !== null;
    const reason = input.reason || null;
    if (correction && reason === null) return { outcome: "reason_required" };

    const marked = await tx.$queryRaw<{ id: string }[]>`
      UPDATE site_milestone
      SET reached_on = ${input.reachedOn}::date, reached_by = ${userId}, change_reason = ${correction ? reason : null},
        updated_at = now(), updated_by = ${userId}
      WHERE id = ${input.milestoneId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
        AND deleted_at IS NULL AND (reached_on IS NULL) = ${!correction}
      RETURNING id`;
    if (marked.length === 0) throw new Error("milestones.markReached: the locked stage changed under its lock");
    return { outcome: "reached", rowsDated: await dateStageRows(tx, ctx.access, input.milestoneId, input.reachedOn) };
  });

  logStage(ctx, {
    action: "mark_reached",
    milestoneId: input.milestoneId,
    correction,
    outcome: result.outcome,
    ...(result.outcome === "reached" ? { rowsDated: result.rowsDated } : {}),
  });
  return result;
}

export type UndoStageResult =
  { outcome: "undone"; rowsCleared: number } | { outcome: "not_reached" | "reason_required" };

/**
 * `milestones.undo` (AC-2): a reached stage is pending again, with a reason, and every live installment on it
 * loses its due date. Payments and paid amounts never change.
 */
export async function undoStage(
  ctx: PlansContext,
  input: { milestoneId: string; reason: string },
): Promise<UndoStageResult> {
  const { tenantId, siteId, userId } = ctx.access;
  await findInScopeOrThrow(ctx, "siteMilestone", input.milestoneId);
  const result = await ctx.db.$transaction(async (tx): Promise<UndoStageResult> => {
    await lockSiteForUpdate(tx, ctx.access);
    const stage = await stageUnderLock(tx, ctx.access, input.milestoneId);
    if (stage.reachedOn === null) return { outcome: "not_reached" };
    if (input.reason === "") return { outcome: "reason_required" };

    const undone = await tx.$queryRaw<{ id: string }[]>`
      UPDATE site_milestone
      SET reached_on = NULL, reached_by = NULL, change_reason = ${input.reason}, updated_at = now(), updated_by = ${userId}
      WHERE id = ${input.milestoneId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
        AND deleted_at IS NULL AND reached_on IS NOT NULL
      RETURNING id`;
    if (undone.length === 0) throw new Error("milestones.undo: the locked stage changed under its lock");
    return { outcome: "undone", rowsCleared: await dateStageRows(tx, ctx.access, input.milestoneId, null) };
  });

  logStage(ctx, {
    action: "undo",
    milestoneId: input.milestoneId,
    correction: true,
    outcome: result.outcome,
    ...(result.outcome === "undone" ? { rowsCleared: result.rowsCleared } : {}),
  });
  return result;
}
