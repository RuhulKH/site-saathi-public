import { NotFoundError, softDelete, type Transaction } from "@site-saathi/db";

import { notFound } from "../../access/errors";
import { findInScopeOrThrow } from "../../access/find";
import type { SiteAccess } from "../../access/resolver";
import type { BookingContext } from "../bookings/context";
import { lockSite } from "../bookings/steps";
import { refuseWhenClosed } from "../sites/closed";
import { calendarDateOf, type CalendarDate } from "./dates";
import { todayOf } from "./ledger";
import { planRulesSchema, stagesOf, type PlanDefinition } from "./plan-rules";
import { storedJson, type CreatePlanInput, type SitePlanSnapshot, type UpdatePlanInput } from "./schema";

type Scope = Pick<SiteAccess, "tenantId" | "siteId">;

/** A live plan template as the counter shows it and a booking reads it (AC-4). */
export type SitePlan = PlanDefinition & { id: string; name: string; version: number; isDefault: boolean };

/** A stage of the site: pending while `reachedOn` is null. */
export type Stage = { id: string; name: string; reachedOn: CalendarDate | null };

type PlanRow = { id: string; name: string; type: string; rules: unknown; version: number; isDefault: boolean };

function sitePlanOf(row: PlanRow): SitePlan {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    isDefault: row.isDefault,
    ...planRulesSchema.parse({ type: row.type, rules: row.rules }),
  };
}

/**
 * A live plan of the site by id, locked FOR SHARE so a save cannot slip between reading it and booking on it
 * (lock order step 7). Null when it is archived or not this site's (`plan_not_available`).
 */
export async function lockPlan(tx: Transaction, scope: Scope, planId: string): Promise<SitePlan | null> {
  const [row] = await tx.$queryRaw<PlanRow[]>`
    SELECT id, name, type::text AS type, rules, version, is_default AS "isDefault"
    FROM payment_plan
    WHERE id = ${planId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid
      AND deleted_at IS NULL
    FOR SHARE`;
  return row ? sitePlanOf(row) : null;
}

/** The site's stages with these ids, archived ones included (a live plan never names one; the archive check sees to it). */
export async function stagesById(tx: Transaction, scope: Scope, ids: readonly string[]): Promise<Stage[]> {
  if (ids.length === 0) return [];
  return tx.$queryRaw<Stage[]>`
    SELECT id, name, reached_on::text AS "reachedOn" FROM site_milestone
    WHERE id = ANY(${[...ids]}::uuid[]) AND tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid`;
}

/** The reached dates `planSchedule` reads. */
export function reachedDatesOf(stages: readonly Stage[]): Map<string, CalendarDate | null> {
  return new Map(stages.map((stage) => [stage.id, stage.reachedOn]));
}

/** The frozen copy a booking keeps of a site plan (`booking_plan.plan_snapshot`). */
export function snapshotOf(plan: SitePlan, stages: readonly Stage[]): SitePlanSnapshot {
  const named = new Map(stages.map((stage) => [stage.id, stage.name]));
  return {
    ...planRulesSchema.parse({ type: plan.type, rules: plan.rules }),
    name: plan.name,
    version: plan.version,
    stages: stagesOf(plan).map((id) => ({ id, name: named.get(id) ?? "" })),
  };
}

/** `paymentPlans.forCounter` (AC-4): the site's live plans, default first then by name, its stages, and today. */
export type CounterPlans = { plans: SitePlan[]; stages: Stage[]; today: CalendarDate };

/**
 * `paymentPlans.forCounter` (AC-4): what the counter's Plan picker and schedule preview need. Read in one
 * transaction so today comes from the Postgres clock, as every due date does.
 */
export async function plansForCounter(ctx: Pick<BookingContext, "db">): Promise<CounterPlans> {
  return ctx.db.$transaction(async (tx) => {
    const [plans, stages, today] = await Promise.all([
      tx.paymentPlan.findMany({
        select: { id: true, name: true, type: true, rules: true, version: true, isDefault: true },
        orderBy: [{ isDefault: "desc" }, { name: "asc" }, { id: "asc" }],
      }),
      tx.siteMilestone.findMany({
        select: { id: true, name: true, reachedOn: true },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      }),
      todayOf(tx),
    ]);
    return {
      plans: plans.map(sitePlanOf),
      stages: stages.map((stage) => ({
        id: stage.id,
        name: stage.name,
        reachedOn: stage.reachedOn ? calendarDateOf(stage.reachedOn) : null,
      })),
      today,
    };
  });
}

// The Payment plans page (spec 0011, AC-1). A save, archive, or restore takes the site row FOR SHARE, so it
// waits for a stage archive (FOR UPDATE) while the counter keeps booking; then the plan and the site's current
// default FOR UPDATE in ascending id. Raw SQL is not filtered by the scoped client, so every statement binds
// tenant_id and site_id from ctx.access.

/** What the plan template and stage services take from a site procedure's context. */
export type PlansContext = Pick<BookingContext, "db" | "access" | "resolver" | "log">;

/** The call's fields on the request's wide event (spec 0011, Observability): ids, versions, outcomes. */
type PlanLogFields = {
  action: "create" | "update" | "archive" | "restore";
  planId?: string;
  version?: number;
  outcome: string;
};

function logPlan(ctx: Pick<PlansContext, "log">, fields: PlanLogFields) {
  ctx.log?.set({ paymentPlans: fields });
}

/** The unique index a Postgres unique violation names, read from the Prisma driver adapter's error. */
export function uniqueIndexOf(error: unknown): string | null {
  const cause = (
    error as { meta?: { driverAdapterError?: { cause?: { originalCode?: string; constraint?: { index?: string } } } } }
  )?.meta?.driverAdapterError?.cause;
  return cause?.originalCode === "23505" ? (cause.constraint?.index ?? null) : null;
}

/** Naming deletedAt turns the soft delete read filter off (spec 0003), so archived plans are read too. */
const ANY_DELETED_AT = { OR: [{ deletedAt: null }, { deletedAt: { not: null } }] };

/** A plan on the Payment plans page (AC-1). */
export type PlanTemplate = SitePlan & { archived: boolean };

/** A stage on the Payment plans page (AC-2). In use: a live plan or a live installment needs it, so it stays. */
export type StageView = Stage & { sortOrder: number; inUse: boolean };

export type PlansOverview = { plans: PlanTemplate[]; stages: StageView[]; today: CalendarDate };

type TemplateRow = PlanRow & { deletedAt: Date | null };

function templateOf(row: TemplateRow): PlanTemplate {
  return { ...sitePlanOf(row), archived: row.deletedAt !== null };
}

/**
 * The stages, of these, that something still needs (AC-2): a live plan's rows name it, or an installment that is
 * not superseded waits for it. The same rule refuses archiving one (`softDelete`, `stage_in_use`).
 */
export async function stagesInUse(tx: Transaction, scope: Scope, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT m.id::text AS id FROM unnest(${[...ids]}::uuid[]) AS m(id)
    WHERE EXISTS (
        SELECT 1 FROM payment_plan p
        WHERE p.tenant_id = ${scope.tenantId}::uuid AND p.site_id = ${scope.siteId}::uuid AND p.deleted_at IS NULL
          AND p.rules -> 'rows' @> jsonb_build_array(jsonb_build_object('due', jsonb_build_object('milestoneId', m.id::text))))
      OR EXISTS (
        SELECT 1 FROM installment i
        WHERE i.tenant_id = ${scope.tenantId}::uuid AND i.site_id = ${scope.siteId}::uuid AND i.milestone_id = m.id
          AND i.status <> 'superseded')`;
  return new Set(rows.map((row) => row.id));
}

/**
 * `paymentPlans.overview` (AC-1, AC-2): the site's plans (live first, the default leading, then by name; archived
 * ones only when asked for), its live stages in order with whether each is in use, and today, for the editor's
 * sample schedule and the stage date picker. One transaction, so today comes from the Postgres clock.
 */
export async function plansOverview(
  ctx: PlansContext,
  input: { includeArchived?: boolean | undefined },
): Promise<PlansOverview> {
  return ctx.db.$transaction(async (tx) => {
    const [rows, stages, today] = await Promise.all([
      tx.paymentPlan.findMany({
        where: input.includeArchived ? ANY_DELETED_AT : {},
        select: { id: true, name: true, type: true, rules: true, version: true, isDefault: true, deletedAt: true },
        orderBy: [{ isDefault: "desc" }, { name: "asc" }, { id: "asc" }],
      }),
      tx.siteMilestone.findMany({
        select: { id: true, name: true, sortOrder: true, reachedOn: true },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }, { id: "asc" }],
      }),
      todayOf(tx),
    ]);
    const inUse = await stagesInUse(
      tx,
      ctx.access,
      stages.map((stage) => stage.id),
    );
    const plans = rows.map(templateOf);
    return {
      plans: [...plans.filter((plan) => !plan.archived), ...plans.filter((plan) => plan.archived)],
      stages: stages.map((stage) => ({
        id: stage.id,
        name: stage.name,
        sortOrder: stage.sortOrder,
        reachedOn: stage.reachedOn ? calendarDateOf(stage.reachedOn) : null,
        inUse: inUse.has(stage.id),
      })),
      today,
    };
  });
}

/** Why a plan cannot be saved or restored as it is (AC-1), beyond its shape, which the input schema checks. */
export type PlanProblem =
  /** A row waits for a stage that is archived or not this site's. */
  | { kind: "stage_not_live"; milestoneId: string }
  /** The editor sent another type: a plan's type never changes. */
  | { kind: "type_frozen" };

/** Rows naming a stage that is not live on the site. The caller's site lock keeps a stage archive out until commit. */
async function deadStagesOf(tx: Transaction, plan: PlanDefinition): Promise<PlanProblem[]> {
  const ids = stagesOf(plan);
  if (ids.length === 0) return [];
  const live = await tx.siteMilestone.findMany({ where: { id: { in: ids } }, select: { id: true } });
  const found = new Set(live.map((stage) => stage.id));
  return ids.flatMap((milestoneId) =>
    found.has(milestoneId) ? [] : [{ kind: "stage_not_live" as const, milestoneId }],
  );
}

/** Whether another live plan of the site has this name, ignoring case (`payment_plan_name_key`). */
async function planNameTaken(tx: Transaction, scope: Scope, name: string, exceptId: string | null): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM payment_plan
    WHERE tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid AND deleted_at IS NULL
      AND lower(name) = lower(${name}) AND id IS DISTINCT FROM ${exceptId}::uuid
    LIMIT 1`;
  return rows.length > 0;
}

type LockedPlan = { id: string; type: string; version: number; isDefault: boolean };

/**
 * Locks the plan being saved and the site's current default FOR UPDATE, in ascending id (AC-1), so two admins
 * moving the default at once never deadlock: the second waits, then clashes on `payment_plan_one_default`.
 */
function lockPlanAndDefault(tx: Transaction, scope: Scope, planId: string | null): Promise<LockedPlan[]> {
  return tx.$queryRaw<LockedPlan[]>`
    SELECT id, type::text AS type, version, is_default AS "isDefault" FROM payment_plan
    WHERE tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid AND deleted_at IS NULL
      AND (id = ${planId}::uuid OR is_default)
    ORDER BY id
    FOR UPDATE`;
}

/** The old default stops being the default: a change to that plan, so a new version of it. */
async function clearDefault(tx: Transaction, scope: Scope, planId: string, by: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE payment_plan SET is_default = false, version = version + 1, updated_at = now(), updated_by = ${by}
    WHERE id = ${planId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid
      AND is_default`;
}

/** A plan's version now, archived or not: what a `stale` answer carries. */
async function planVersionOf(db: Pick<Transaction, "paymentPlan">, planId: string): Promise<number> {
  const row = await db.paymentPlan.findFirst({ where: { id: planId, ...ANY_DELETED_AT }, select: { version: true } });
  return row?.version ?? 0;
}

export type CreatePlanResult =
  | { outcome: "created"; plan: PlanTemplate }
  | { outcome: "name_taken" | "stale" }
  | { outcome: "invalid"; problems: PlanProblem[] };

/**
 * `paymentPlans.create` (AC-1): a live plan whose type is fixed from now on. The input schema checked its rules;
 * here every stage they name must be live and the name free among live plans. As the default it takes over from
 * the old one (a new version of that plan); another default chosen at the same moment answers `stale`.
 */
export async function createPlan(ctx: PlansContext, input: CreatePlanInput): Promise<CreatePlanResult> {
  const { tenantId, siteId, userId } = ctx.access;
  let result: CreatePlanResult;
  try {
    result = await ctx.db.$transaction(async (tx): Promise<CreatePlanResult> => {
      refuseWhenClosed((await lockSite(tx, ctx.access, { gate: false })).status);
      const problems = await deadStagesOf(tx, input);
      if (problems.length > 0) return { outcome: "invalid", problems };
      if (await planNameTaken(tx, ctx.access, input.name, null)) return { outcome: "name_taken" };
      if (input.isDefault) {
        const [oldDefault] = await lockPlanAndDefault(tx, ctx.access, null);
        if (oldDefault) await clearDefault(tx, ctx.access, oldDefault.id, userId);
      }
      const [created] = await tx.$queryRaw<TemplateRow[]>`
        INSERT INTO payment_plan (tenant_id, site_id, name, type, rules, is_default)
        VALUES (${tenantId}::uuid, ${siteId}::uuid, ${input.name}, ${input.type}::"PaymentPlanType",
          ${storedJson(input.rules)}::jsonb, ${input.isDefault})
        RETURNING id, name, type::text AS type, rules, version, is_default AS "isDefault", deleted_at AS "deletedAt"`;
      if (!created) throw new Error("paymentPlans.create: the insert returned no row");
      return { outcome: "created", plan: templateOf(created) };
    });
  } catch (error) {
    // Another admin took the name, or made another plan the default, at the same moment.
    const index = uniqueIndexOf(error);
    if (index === "payment_plan_name_key") result = { outcome: "name_taken" };
    else if (index === "payment_plan_one_default") result = { outcome: "stale" };
    else throw error;
  }

  logPlan(ctx, {
    action: "create",
    outcome: result.outcome,
    ...(result.outcome === "created" ? { planId: result.plan.id, version: result.plan.version } : {}),
  });
  return result;
}

export type UpdatePlanResult =
  | { outcome: "updated"; plan: PlanTemplate }
  | { outcome: "stale"; version: number }
  | { outcome: "name_taken" }
  | { outcome: "invalid"; problems: PlanProblem[] };

/**
 * `paymentPlans.update` (AC-1): one conditional UPDATE on the version the editor loaded, adding 1 to it. Its
 * type stays; its stages must be live and its name free. Bookings already made keep their frozen copy, so the
 * change reaches only later bookings. Saved or archived by someone else since answers `stale` with the version.
 */
export async function updatePlan(ctx: PlansContext, input: UpdatePlanInput): Promise<UpdatePlanResult> {
  const { tenantId, siteId, userId } = ctx.access;
  await findInScopeOrThrow(ctx, "paymentPlan", input.planId);
  let result: UpdatePlanResult;
  try {
    result = await ctx.db.$transaction(async (tx): Promise<UpdatePlanResult> => {
      refuseWhenClosed((await lockSite(tx, ctx.access, { gate: false })).status);
      const locked = await lockPlanAndDefault(tx, ctx.access, input.planId);
      const plan = locked.find((row) => row.id === input.planId);
      if (!plan || plan.version !== input.expectedVersion) {
        return { outcome: "stale", version: plan?.version ?? (await planVersionOf(tx, input.planId)) };
      }
      if (plan.type !== input.type) return { outcome: "invalid", problems: [{ kind: "type_frozen" }] };
      const problems = await deadStagesOf(tx, input);
      if (problems.length > 0) return { outcome: "invalid", problems };
      if (await planNameTaken(tx, ctx.access, input.name, input.planId)) return { outcome: "name_taken" };
      const oldDefault = locked.find((row) => row.isDefault && row.id !== input.planId);
      if (input.isDefault && oldDefault) await clearDefault(tx, ctx.access, oldDefault.id, userId);

      const [saved] = await tx.$queryRaw<TemplateRow[]>`
        UPDATE payment_plan
        SET name = ${input.name}, rules = ${storedJson(input.rules)}::jsonb, is_default = ${input.isDefault},
          version = version + 1, updated_at = now(), updated_by = ${userId}
        WHERE id = ${input.planId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
          AND version = ${input.expectedVersion} AND deleted_at IS NULL
        RETURNING id, name, type::text AS type, rules, version, is_default AS "isDefault", deleted_at AS "deletedAt"`;
      // The row is locked and its version was just read.
      if (!saved) throw new Error("paymentPlans.update: the locked plan changed under its lock");
      return { outcome: "updated", plan: templateOf(saved) };
    });
  } catch (error) {
    const index = uniqueIndexOf(error);
    if (index === "payment_plan_name_key") result = { outcome: "name_taken" };
    else if (index === "payment_plan_one_default")
      result = { outcome: "stale", version: await planVersionOf(ctx.db, input.planId) };
    else throw error;
  }

  logPlan(ctx, {
    action: "update",
    planId: input.planId,
    outcome: result.outcome,
    ...(result.outcome === "updated" ? { version: result.plan.version } : {}),
  });
  return result;
}

export type ArchivePlanResult =
  { outcome: "archived" | "restored" | "name_taken" } | { outcome: "invalid"; problems: PlanProblem[] };

/**
 * `paymentPlans.setArchived` (AC-1). Archive is spec 0003's soft delete, which here also clears the default flag
 * and makes a new version: the counter stops offering the plan, and bookings keep their frozen copy. Restore
 * makes a new version once the name is free again among live plans and every stage the rows name is still
 * live. Asking for the state a plan is already in changes nothing.
 */
export async function setPlanArchived(
  ctx: PlansContext,
  input: { planId: string; archived: boolean },
): Promise<ArchivePlanResult> {
  const { tenantId, siteId, userId } = ctx.access;
  await findInScopeOrThrow(ctx, "paymentPlan", input.planId, { includeDeleted: true });
  let version: number | undefined;
  let result: ArchivePlanResult;
  try {
    result = await ctx.db.$transaction(async (tx): Promise<ArchivePlanResult> => {
      refuseWhenClosed((await lockSite(tx, ctx.access, { gate: false })).status);
      if (input.archived) {
        try {
          version = (await softDelete(tx, "paymentPlan", input.planId, { tenantId, by: userId })).version;
        } catch (error) {
          // Already archived.
          if (!(error instanceof NotFoundError)) throw error;
        }
        return { outcome: "archived" };
      }

      const [row] = await tx.$queryRaw<TemplateRow[]>`
        SELECT id, name, type::text AS type, rules, version, is_default AS "isDefault", deleted_at AS "deletedAt"
        FROM payment_plan
        WHERE id = ${input.planId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
        FOR UPDATE`;
      if (!row) throw notFound();
      if (row.deletedAt === null) return { outcome: "restored" };
      const problems = await deadStagesOf(tx, planRulesSchema.parse({ type: row.type, rules: row.rules }));
      if (problems.length > 0) return { outcome: "invalid", problems };
      if (await planNameTaken(tx, ctx.access, row.name, row.id)) return { outcome: "name_taken" };
      const [restored] = await tx.$queryRaw<{ version: number }[]>`
        UPDATE payment_plan
        SET deleted_at = NULL, deleted_by = NULL, version = version + 1, updated_at = now(), updated_by = ${userId}
        WHERE id = ${input.planId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
          AND deleted_at IS NOT NULL
        RETURNING version`;
      version = restored?.version;
      return { outcome: "restored" };
    });
  } catch (error) {
    // A plan with the same name was made live at the same moment.
    if (uniqueIndexOf(error) !== "payment_plan_name_key") throw error;
    result = { outcome: "name_taken" };
  }

  logPlan(ctx, {
    action: input.archived ? "archive" : "restore",
    planId: input.planId,
    outcome: result.outcome,
    ...(version === undefined ? {} : { version }),
  });
  return result;
}
