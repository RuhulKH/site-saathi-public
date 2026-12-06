import { randomUUID } from "node:crypto";

import type { Database, Hold, Transaction } from "@site-saathi/db";

import { forbidden, notFound, withIds } from "../../access/errors";
import { findInScopeOrThrow } from "../../access/find";
import type { RequestLog } from "../../access/log";
import { modeFor } from "../../access/policy";
import type { AccessResolver, SiteAccess } from "../../access/resolver";
import { userNames } from "../../access/users";
import type { PricesChangedEvent } from "../../lib/events";
import type { JobProducer } from "../../lib/jobs";
import type { SiteLive } from "../../lib/live";
import { lockSiteForUpdate } from "../bookings/steps";
import { quoteTokensOf, type QuoteTokens } from "../bookings/tokens";
import { refuseClosedSite, refuseWhenClosed } from "../sites/closed";
import { PRICE_TAKE_EFFECT_JOB, takeEffectJobId, type PriceTakeEffectData } from "./jobs";
import {
  instantOf,
  listInForceAt,
  priceForBooking,
  pricingPlotOf,
  publishedListOf,
  versionOf,
  type PriceListVersion,
  type PublishedList,
  type Quote,
} from "./lists";
import { centiOfText, isPriced, priceOf } from "./pricing";
import { HISTORY_PAGE_SIZE, SCHEDULE_MAX_DAYS, SCHEDULE_MIN_LEAD_SECONDS, STANDARD_CHARGES } from "./rules";
import { duplicateIn, publishableContentSchema, jsonText, type PublishInput, type SaveDraftInput } from "./schema";

// Spec 0010, Transactions. Start and save take no site lock, so holds and bookings never wait on a
// draft; publish takes the site row FOR UPDATE, so it serializes with bookings (FOR SHARE). Raw SQL is
// not filtered by the scoped client, so every statement binds tenant_id and site_id from ctx.access.

/** What the price procedures take from a site procedure's context. */
export type PricesContext = {
  db: Database;
  access: SiteAccess;
  resolver: AccessResolver;
  live: SiteLive;
  jobs: JobProducer;
  log: RequestLog | null;
  requestId: string;
  /** The shortest lead a scheduled publish may have; tests set it lower (spec 0010, time in tests). */
  scheduleMinLeadSeconds?: number;
};

/** The call's fields on the request's wide event (spec 0010, Observability): ids, versions, counts, outcomes. */
type PricesLogFields = {
  action: "start_draft" | "save_draft" | "publish" | "withdraw" | "discard";
  priceListId?: string;
  version?: number;
  when?: "now" | "scheduled";
  plotsPriced?: number;
  outcome: string;
};

function logPrices(ctx: Pick<PricesContext, "log">, fields: PricesLogFields) {
  ctx.log?.set({ prices: fields });
}

function pricesChanged(
  ctx: Pick<PricesContext, "access">,
  priceListId: string,
  scope: PricesChangedEvent["scope"],
): PricesChangedEvent {
  return { type: "prices.changed", siteId: ctx.access.siteId, priceListId, scope, at: new Date().toISOString() };
}

/** Whether the caller may edit, publish, and see drafts: `site.set_prices` (the super admin always may). */
function setsPrices(access: Pick<SiteAccess, "isSuperAdmin" | "roles">): boolean {
  return access.isSuperAdmin || modeFor(access.roles, "site.set_prices").mode === "all";
}

/**
 * The unique index a Prisma write broke, from the driver adapter's error shape. The tests "makes one
 * draft and one draft_exists from two starts" and "answers bad_time ..." (prices.pg.test.ts) fail if an
 * upgrade changes it.
 */
function uniqueIndexOf(error: unknown): string | null {
  const cause = (
    error as { meta?: { driverAdapterError?: { cause?: { originalCode?: string; constraint?: { index?: string } } } } }
  )?.meta?.driverAdapterError?.cause;
  return cause?.originalCode === "23505" ? (cause.constraint?.index ?? null) : null;
}

/**
 * `prices.current` (AC-9): the list in force at the server clock, without its note, for every `map.view`
 * holder. Plots and the panel price with it in the browser; never an upcoming version (AC-8).
 */
export async function currentPrices(ctx: PricesContext): Promise<{ list: PublishedList | null }> {
  const row = await ctx.db.$transaction(async (tx) => listInForceAt(tx, await instantOf(tx)));
  return { list: row ? publishedListOf(row) : null };
}

export type QuoteResult =
  | ({ outcome: "priced"; tokens: QuoteTokens } & Quote)
  | { outcome: "no_price_list" }
  | { outcome: "not_priced"; reason: "status_not_priced" | "rate_not_positive" | "total_too_large" };

/** The list an active hold on the plot began under, or null when there is no hold or it began with none. */
async function heldListOf(tx: Transaction, scope: Pick<SiteAccess, "tenantId" | "siteId">, plotId: string) {
  const [hold] = await tx.$queryRaw<{ priceListId: string | null }[]>`
    SELECT price_list_id AS "priceListId" FROM hold
    WHERE plot_id = ${plotId}::uuid AND tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid
      AND status = 'active'`;
  return hold?.priceListId ?? null;
}

/**
 * `prices.quote` (AC-13): what booking the selected hold or Book now plot would charge now, from the
 * same sources as the booking transaction, without its locks. A plot held by someone books only by
 * converting that hold, so its hold's list prices it. Ownership rules as `booking.create`. Spec 0016, AC-10: also the
 * tokens the booking would apply ahead of the cash, for the hold's buyer or the Book now buyer's mobile.
 */
export async function quotePrice(
  ctx: PricesContext,
  source: { kind: "hold"; holdId: string } | { kind: "plot"; plotId: string; buyerMobile?: string },
): Promise<QuoteResult> {
  let hold: Hold | null = null;
  let plotId: string;
  if (source.kind === "hold") {
    hold = await findInScopeOrThrow(ctx, "hold", source.holdId);
    plotId = hold.plotId;
  } else {
    plotId = (await findInScopeOrThrow(ctx, "plot", source.plotId)).id;
  }
  return ctx.db.$transaction(async (tx): Promise<QuoteResult> => {
    const plot = await pricingPlotOf(tx, ctx.access, plotId);
    if (!plot) throw notFound();
    if (!isPriced(plot.status)) return { outcome: "not_priced", reason: "status_not_priced" };
    const heldList = hold ? hold.priceListId : await heldListOf(tx, ctx.access, plotId);
    const pricing = await priceForBooking(tx, plot, heldList);
    if (pricing.outcome !== "priced") return pricing;
    const tokens = await quoteTokensOf(
      tx,
      ctx.access,
      hold
        ? { holdId: hold.id, customerId: hold.customerId }
        : { mobile: source.kind === "plot" ? source.buyerMobile : undefined },
    );
    return { outcome: "priced", ...pricing.quote, tokens };
  });
}

/** A version for the Prices page, with the names of who published and withdrew it, and its source's number. */
export type VersionView = PriceListVersion & {
  publishedByName: string | null;
  withdrawnByName: string | null;
  basedOnVersion: number | null;
};

/** Adds the publisher's and withdrawer's names and the copied version's number to each version. */
async function viewsOf(ctx: PricesContext, versions: readonly PriceListVersion[]): Promise<VersionView[]> {
  const ids = versions.flatMap((version) => [version.publishedBy, version.withdrawnBy]);
  const sourceIds = versions.flatMap((version) => (version.basedOnId === null ? [] : [version.basedOnId]));
  const [names, sources] = await Promise.all([
    userNames(
      ctx.resolver,
      ids.filter((id): id is string => id !== null),
    ),
    sourceIds.length === 0
      ? []
      : ctx.db.priceList.findMany({ where: { id: { in: sourceIds } }, select: { id: true, version: true } }),
  ]);
  const nameOf = (id: string | null) => (id === null ? null : (names.get(id) ?? null));
  return versions.map((version) => ({
    ...version,
    publishedByName: nameOf(version.publishedBy),
    withdrawnByName: nameOf(version.withdrawnBy),
    basedOnVersion: sources.find((source) => source.id === version.basedOnId)?.version ?? null,
  }));
}

/**
 * `prices.overview` (AC-1): the list in force, the upcoming one, and for `site.set_prices` holders the
 * draft's id, version, and save token. `at` is the server time of the read, which decides the phases.
 */
export async function priceOverview(ctx: PricesContext) {
  const editor = setsPrices(ctx.access);
  const read = await ctx.db.$transaction(async (tx) => {
    const at = await instantOf(tx);
    const inForce = await listInForceAt(tx, at);
    const upcoming = await tx.priceList.findFirst({
      where: { status: "published", effectiveFrom: { gt: at } },
      orderBy: { effectiveFrom: "asc" },
    });
    const draft = editor
      ? await tx.priceList.findFirst({
          where: { status: "draft" },
          select: { id: true, version: true, updatedAt: true },
        })
      : null;
    return { at, inForce, upcoming, draft };
  });
  const views = await viewsOf(
    ctx,
    [read.inForce, read.upcoming].flatMap((row) => (row ? [versionOf(row)] : [])),
  );
  const viewOf = (id: string | undefined) => views.find((view) => view.id === id) ?? null;
  return { at: read.at, inForce: viewOf(read.inForce?.id), upcoming: viewOf(read.upcoming?.id), draft: read.draft };
}

/** `prices.version` (AC-1): one version read only, or a draft for its editor. A draft needs `site.set_prices`. */
export async function priceListVersion(ctx: PricesContext, priceListId: string): Promise<VersionView> {
  const row = await findInScopeOrThrow(ctx, "priceList", priceListId);
  if (row.status === "draft" && !setsPrices(ctx.access)) {
    const { userId, tenantId, siteId } = ctx.access;
    throw withIds(forbidden("no_permission"), { userId, tenantId, siteId, action: "site.set_prices" });
  }
  const [view] = await viewsOf(ctx, [versionOf(row)]);
  if (!view) throw new Error("prices.version: the version view is missing");
  return view;
}

export type StartDraftResult = { outcome: "started" | "draft_exists"; priceListId: string; updatedAt: Date };

/**
 * `prices.startDraft` (AC-2): a copy of the highest published version's rates (not its note), or a blank
 * draft listing the four standard charges with no amounts. One draft per site: the `price_list_one_draft`
 * unique settles a race, and the loser answers `draft_exists` with the winner's id.
 */
export async function startDraft(ctx: PricesContext): Promise<StartDraftResult> {
  const { tenantId, siteId } = ctx.access;
  const existing = () =>
    ctx.db.priceList.findFirst({ where: { status: "draft" }, select: { id: true, updatedAt: true } });

  let result: StartDraftResult;
  try {
    result = await ctx.db.$transaction(async (tx): Promise<StartDraftResult> => {
      await refuseClosedSite(tx, ctx.access);
      const draft = await tx.priceList.findFirst({ where: { status: "draft" }, select: { id: true, updatedAt: true } });
      if (draft) return { outcome: "draft_exists", priceListId: draft.id, updatedAt: draft.updatedAt };
      const row = await tx.priceList.findFirst({ where: { status: "published" }, orderBy: { version: "desc" } });
      const source = row && versionOf(row);
      const { _max } = await tx.priceList.aggregate({ _max: { version: true } });
      const blankCharges = STANDARD_CHARGES.map((charge) => ({ id: randomUUID(), ...charge, amountPaise: null }));
      // The copy keeps the premium and charge ids: they key rows within one version only.
      const [created] = await tx.$queryRaw<{ id: string; updatedAt: Date }[]>`
        INSERT INTO price_list (tenant_id, site_id, version, based_on_id, base_rate_paise_per_sqft, premiums, charges)
        VALUES (${tenantId}::uuid, ${siteId}::uuid, ${(_max.version ?? 0) + 1}, ${source?.id ?? null}::uuid,
          ${source?.baseRatePaisePerSqft ?? null}::bigint, ${jsonText(source?.premiums ?? [])}::jsonb,
          ${jsonText(source?.charges ?? blankCharges)}::jsonb)
        RETURNING id, updated_at AS "updatedAt"`;
      if (!created) throw new Error("prices.startDraft: the draft insert returned no row");
      return { outcome: "started", priceListId: created.id, updatedAt: created.updatedAt };
    });
  } catch (error) {
    // Drafts are the only inserts, so a clash on either key means another start won.
    const index = uniqueIndexOf(error);
    if (index !== "price_list_one_draft" && index !== "price_list_site_id_version_key") throw error;
    const winner = await existing();
    if (!winner) throw error;
    result = { outcome: "draft_exists", priceListId: winner.id, updatedAt: winner.updatedAt };
  }

  logPrices(ctx, { action: "start_draft", priceListId: result.priceListId, outcome: result.outcome });
  if (result.outcome === "started") {
    await ctx.live.publishAfterCommit(siteId, [pricesChanged(ctx, result.priceListId, "versions")]);
  }
  return result;
}

export type SaveDraftResult =
  | { outcome: "saved"; updatedAt: Date }
  | { outcome: "stale_draft" | "not_draft" | "duplicate_premium" | "duplicate_charge" };

/**
 * `prices.saveDraft` (AC-3): one conditional UPDATE on the draft's save token, no site lock. A draft saved
 * by someone else since answers `stale_draft` and changes nothing.
 */
export async function saveDraft(ctx: PricesContext, input: SaveDraftInput): Promise<SaveDraftResult> {
  const { tenantId, siteId } = ctx.access;
  await findInScopeOrThrow(ctx, "priceList", input.priceListId);
  const duplicate = duplicateIn(input);
  const result: SaveDraftResult = duplicate
    ? { outcome: duplicate }
    : await ctx.db.$transaction(async (tx): Promise<SaveDraftResult> => {
        await refuseClosedSite(tx, ctx.access);
        const [saved] = await tx.$queryRaw<{ updatedAt: Date }[]>`
          UPDATE price_list
          SET note = ${input.note}, base_rate_paise_per_sqft = ${input.baseRatePaisePerSqft}::bigint,
            premiums = ${jsonText(input.premiums)}::jsonb,
            charges = ${jsonText(input.charges)}::jsonb,
            updated_at = date_trunc('milliseconds', clock_timestamp())
          WHERE id = ${input.priceListId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
            AND status = 'draft' AND updated_at = ${input.updatedAt}
          RETURNING updated_at AS "updatedAt"`;
        if (saved) return { outcome: "saved", updatedAt: saved.updatedAt };
        const current = await tx.priceList.findUnique({ where: { id: input.priceListId }, select: { status: true } });
        return { outcome: current?.status === "draft" ? "stale_draft" : "not_draft" };
      });

  logPrices(ctx, { action: "save_draft", priceListId: input.priceListId, outcome: result.outcome });
  if (result.outcome === "saved") {
    await ctx.live.publishAfterCommit(siteId, [pricesChanged(ctx, input.priceListId, "versions")]);
  }
  return result;
}

/** Why a draft cannot be published (AC-6), each named for the page to word. */
export type PublishProblem =
  | { kind: "base_rate_missing" }
  | { kind: "amount_missing"; chargeId: string }
  | { kind: "invalid_content" }
  | { kind: "plot_not_priced"; plotNumber: string; reason: "rate_not_positive" | "total_too_large" };

/**
 * Every problem with publishing this version: missing amounts, then every live plot, whatever its
 * status, that would have no price under it (AC-5). Also the count of plots it prices.
 */
async function publishProblems(
  tx: Transaction,
  version: PriceListVersion,
): Promise<{ problems: PublishProblem[]; plotsPriced: number }> {
  const missing: PublishProblem[] = [
    ...(version.baseRatePaisePerSqft === null ? [{ kind: "base_rate_missing" as const }] : []),
    ...version.charges.flatMap((charge) =>
      charge.amountPaise === null ? [{ kind: "amount_missing" as const, chargeId: charge.id }] : [],
    ),
  ];
  if (missing.length > 0) return { problems: missing, plotsPriced: 0 };
  const content = publishableContentSchema.safeParse(version);
  if (!content.success) return { problems: [{ kind: "invalid_content" }], plotsPriced: 0 };

  const plots = await tx.plot.findMany({
    select: {
      number: true,
      areaSqft: true,
      isCorner: true,
      gardenFacing: true,
      mainRoad: true,
      facing: true,
      tags: true,
    },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
  });
  const problems = plots.flatMap((plot): PublishProblem[] => {
    const price = priceOf(content.data, { ...plot, areaCenti: centiOfText(plot.areaSqft.toFixed(2)) });
    return price.ok ? [] : [{ kind: "plot_not_priced", plotNumber: plot.number, reason: price.reason }];
  });
  return { problems, plotsPriced: plots.length - problems.length };
}

export type PublishResult =
  | { outcome: "published"; version: number; effectiveFrom: Date }
  | { outcome: "stale_draft" | "not_draft" | "bad_time" }
  | { outcome: "invalid"; problems: PublishProblem[] }
  | { outcome: "upcoming_exists"; priceListId: string };

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `prices.publish` (AC-6, AC-7): under the site lock, one clock reading; the draft as loaded, checked
 * whole (every live plot priced), refused while another version is upcoming; then one conditional
 * UPDATE on the save token. Now writes the same instant to `effective_from` and `published_at`, and
 * every open screen refetches on `prices.changed` after commit. A time must be at least a minute and
 * at most a year ahead; open Prices pages refetch, and a delayed job tells every screen when it starts.
 */
export async function publishPrices(ctx: PricesContext, input: PublishInput): Promise<PublishResult> {
  const { tenantId, siteId, userId } = ctx.access;
  await findInScopeOrThrow(ctx, "priceList", input.priceListId);
  const minLeadMs = (ctx.scheduleMinLeadSeconds ?? SCHEDULE_MIN_LEAD_SECONDS) * 1000;

  let plotsPriced = 0;
  let result: PublishResult;
  try {
    result = await ctx.db.$transaction(async (tx): Promise<PublishResult> => {
      refuseWhenClosed((await lockSiteForUpdate(tx, ctx.access)).status);
      const now = await instantOf(tx);
      const row = await tx.priceList.findUnique({ where: { id: input.priceListId } });
      if (!row) throw notFound();
      if (row.status !== "draft") return { outcome: "not_draft" };
      if (row.updatedAt.getTime() !== input.updatedAt.getTime()) return { outcome: "stale_draft" };

      const checked = await publishProblems(tx, versionOf(row));
      if (checked.problems.length > 0) return { outcome: "invalid", problems: checked.problems };
      const upcoming = await tx.priceList.findFirst({
        where: { status: "published", effectiveFrom: { gt: now } },
        select: { id: true },
      });
      if (upcoming) return { outcome: "upcoming_exists", priceListId: upcoming.id };

      const effectiveFrom = input.when.kind === "now" ? now : input.when.at;
      if (
        input.when.kind === "at" &&
        (effectiveFrom.getTime() < now.getTime() + minLeadMs ||
          effectiveFrom.getTime() > now.getTime() + SCHEDULE_MAX_DAYS * DAY_MS)
      ) {
        return { outcome: "bad_time" };
      }

      const [published] = await tx.$queryRaw<{ version: number; effectiveFrom: Date }[]>`
        UPDATE price_list
        SET status = 'published', effective_from = ${effectiveFrom}, published_at = ${now}, published_by = ${userId},
          updated_at = ${now}
        WHERE id = ${input.priceListId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
          AND status = 'draft' AND updated_at = ${input.updatedAt}
        RETURNING version, effective_from AS "effectiveFrom"`;
      // The row was read under the site lock, but a save takes none: one slipped in since.
      if (!published) return { outcome: "stale_draft" };
      plotsPriced = checked.plotsPriced;
      return { outcome: "published", version: published.version, effectiveFrom: published.effectiveFrom };
    });
  } catch (error) {
    // Now landed on the millisecond a scheduled version starts.
    if (uniqueIndexOf(error) !== "price_list_published_effective_key") throw error;
    result = { outcome: "bad_time" };
  }

  const scheduled = input.when.kind === "at";
  logPrices(ctx, {
    action: "publish",
    priceListId: input.priceListId,
    when: scheduled ? "scheduled" : "now",
    outcome: result.outcome,
    ...(result.outcome === "published" ? { version: result.version, plotsPriced } : {}),
  });
  if (result.outcome !== "published") return result;
  await ctx.live.publishAfterCommit(siteId, [
    pricesChanged(ctx, input.priceListId, scheduled ? "versions" : "in_force"),
  ]);
  if (scheduled) {
    const data: PriceTakeEffectData = { siteId, priceListId: input.priceListId };
    // A lost job only delays a refresh, never a price, so the publish still answers `published`.
    await ctx.jobs
      .add("maintenance", PRICE_TAKE_EFFECT_JOB, data, takeEffectJobId(input.priceListId), {
        delayMs: result.effectiveFrom.getTime() - Date.now(),
      })
      .catch((error: unknown) =>
        ctx.log?.warn("price list switch over job not enqueued", {
          prices: { priceListId: input.priceListId, error: error instanceof Error ? error.message : String(error) },
        }),
      );
  }
  return result;
}

/** A trigger's refusal (SQLSTATE 23001), as the Prisma driver adapter reports it. */
function isRestrictViolation(error: unknown): boolean {
  const cause = (error as { meta?: { driverAdapterError?: { cause?: { originalCode?: string } } } })?.meta
    ?.driverAdapterError?.cause;
  return cause?.originalCode === "23001";
}

/**
 * `prices.withdraw` (AC-8): an upcoming version becomes `withdrawn` and never takes effect; its job goes.
 * One conditional UPDATE under the site lock, so a version that started meanwhile answers `not_upcoming`.
 */
export async function withdrawPrices(
  ctx: PricesContext,
  priceListId: string,
): Promise<{ outcome: "withdrawn" | "not_upcoming" }> {
  const { tenantId, siteId, userId } = ctx.access;
  await findInScopeOrThrow(ctx, "priceList", priceListId);
  let outcome: "withdrawn" | "not_upcoming";
  try {
    outcome = await ctx.db.$transaction(async (tx) => {
      refuseWhenClosed((await lockSiteForUpdate(tx, ctx.access)).status);
      const rows = await tx.$queryRaw<{ id: string }[]>`
        UPDATE price_list
        SET status = 'withdrawn', withdrawn_at = date_trunc('milliseconds', clock_timestamp()), withdrawn_by = ${userId}
        WHERE id = ${priceListId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
          AND status = 'published' AND effective_from > date_trunc('milliseconds', clock_timestamp())
        RETURNING id`;
      return rows.length === 1 ? "withdrawn" : "not_upcoming";
    });
  } catch (error) {
    // It took effect between this statement's clock reading and the price_list_flow trigger's.
    if (!isRestrictViolation(error)) throw error;
    outcome = "not_upcoming";
  }

  logPrices(ctx, { action: "withdraw", priceListId, outcome });
  if (outcome === "withdrawn") {
    await ctx.jobs.removeWaiting("maintenance", takeEffectJobId(priceListId)).catch(() => false);
    await ctx.live.publishAfterCommit(siteId, [pricesChanged(ctx, priceListId, "versions")]);
  }
  return { outcome };
}

/**
 * `prices.discard` (AC-3): the draft becomes `discarded`; its version number is never used again and
 * no price changes. Under the site lock, like publish and withdraw.
 */
export async function discardDraft(
  ctx: PricesContext,
  priceListId: string,
): Promise<{ outcome: "discarded" | "not_draft" }> {
  const { tenantId, siteId } = ctx.access;
  await findInScopeOrThrow(ctx, "priceList", priceListId);
  const outcome = await ctx.db.$transaction(async (tx) => {
    await lockSiteForUpdate(tx, ctx.access);
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE price_list SET status = 'discarded', discarded_at = date_trunc('milliseconds', clock_timestamp())
      WHERE id = ${priceListId}::uuid AND tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid
        AND status = 'draft'
      RETURNING id`;
    return rows.length === 1 ? ("discarded" as const) : ("not_draft" as const);
  });

  logPrices(ctx, { action: "discard", priceListId, outcome });
  if (outcome === "discarded") {
    await ctx.live.publishAfterCommit(siteId, [pricesChanged(ctx, priceListId, "versions")]);
  }
  return { outcome };
}

/**
 * `prices.history` (AC-1): every version but the one in force, the upcoming one, and the draft (past,
 * withdrawn, and discarded), newest version first, a page at a time. `at` decides which is which.
 */
export async function priceHistory(
  ctx: PricesContext,
  input: { cursor?: number | undefined; limit?: number | undefined },
): Promise<{ versions: VersionView[]; nextCursor: number | null; at: Date }> {
  const limit = input.limit ?? HISTORY_PAGE_SIZE;
  const read = await ctx.db.$transaction(async (tx) => {
    const at = await instantOf(tx);
    const inForce = await listInForceAt(tx, at);
    const rows = await tx.priceList.findMany({
      where: {
        ...(input.cursor === undefined ? {} : { version: { lt: input.cursor } }),
        OR: [
          { status: { in: ["withdrawn", "discarded"] } },
          { status: "published", effectiveFrom: { lte: at }, ...(inForce ? { id: { not: inForce.id } } : {}) },
        ],
      },
      orderBy: { version: "desc" },
      take: limit + 1,
    });
    return { at, rows };
  });
  const page = read.rows.slice(0, limit);
  const last = page.at(-1);
  return {
    versions: await viewsOf(ctx, page.map(versionOf)),
    nextCursor: read.rows.length > limit && last ? last.version : null,
    at: read.at,
  };
}
