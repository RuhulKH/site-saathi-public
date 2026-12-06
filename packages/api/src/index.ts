import {
  createAuditedClient,
  createScopedClient,
  DataGuardError,
  ScopeError,
  type AuditContext,
} from "@site-saathi/db";
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import { z } from "zod";

import { AccessError, type DenialReason } from "./access/errors";
import { logSuperAdmin } from "./access/log";
import { BookingError, type BookingErrorReason } from "./modules/bookings/errors";
import { KycDecryptError } from "./modules/kyc/errors";
import { MapError, type MapErrorDetail, type MapErrorReason } from "./modules/maps/errors";
import { recordDenial, recordSuperAdminAccess, type EventSink } from "./audit/events";
import type { PlatformAction, SiteAction, TenantAction } from "./access/policy";
import type { Context } from "./context";

/** What each procedure declares; the router walk test reads it (AC-3). */
export type ProcedureMeta =
  | { kind: "public" }
  | { kind: "authed" }
  | { kind: "site"; action: SiteAction; allowRequest: boolean }
  | { kind: "tenant"; action: TenantAction }
  | { kind: "platform"; action: PlatformAction };

export const t = initTRPC
  .context<Context>()
  .meta<ProcedureMeta>()
  .create({
    // bigint money and Date stamps arrive as themselves (spec 0005, AC-21); every client sets the same transformer.
    transformer: superjson,
    // A refusal carries a stable reason code the web app maps to a message (AC-16; spec 0005's BookingError),
    // and a map refusal the values its message names (spec 0007's MapError).
    errorFormatter({ shape, error }) {
      const { cause } = error;
      const reason: DenialReason | BookingErrorReason | MapErrorReason | null =
        cause instanceof AccessError || cause instanceof BookingError || cause instanceof MapError
          ? cause.reason
          : null;
      const detail: MapErrorDetail | null = cause instanceof MapError ? cause.detail : null;
      return { ...shape, data: { ...shape.data, reason, detail } };
    },
  });

export const router = t.router;

/** Where a call's audit events go (spec 0006). */
const eventSink = (ctx: Context): EventSink => ({
  db: ctx.resolver.unscopedDb,
  log: ctx.log,
  requestId: ctx.requestId,
});

/**
 * Every procedure passes through here. An AccessError from any layer (resolver, procedure,
 * findInScopeOrThrow) becomes its tRPC code, and a denial is logged with ids only and recorded as
 * an `access.denied` entry (spec 0006). A BookingError (spec 0005) or MapError (spec 0007) becomes its code. ScopeError and
 * DataGuardError mean a code bug: they stay INTERNAL_SERVER_ERROR and log at error level.
 */
const boundary = t.middleware(async ({ ctx, next }) => {
  const result = await next();
  if (result.ok) return result;
  const cause = result.error.cause;
  if (cause instanceof AccessError) {
    await recordDenial(eventSink(ctx), cause);
    throw new TRPCError({ code: cause.code, message: cause.message, cause });
  }
  if (cause instanceof BookingError || cause instanceof MapError) {
    throw new TRPCError({ code: cause.code, message: cause.message, cause });
  }
  if (cause instanceof ScopeError || cause instanceof DataGuardError) {
    ctx.log?.error(cause, { access: { codeBug: cause.name } });
  }
  // Spec 0017: a KYC value that cannot be decrypted is a real failure; ids and the reason code only.
  if (cause instanceof KycDecryptError) {
    ctx.log?.error(cause, { kyc: { recordId: cause.recordId, reason: cause.reason } });
  }
  return result;
});

const base = t.procedure.use(boundary);

/** No session needed. Allowlist only: `healthCheck` (#20 adds rate limited launch page reads). */
export const publicProcedure = base.meta({ kind: "public" });

/** A signed in caller and nothing else; only `access.me` uses it. */
export const authedProcedure = base.meta({ kind: "authed" }).use(({ ctx, next }) => {
  if (!ctx.session) throw new AccessError("UNAUTHORIZED");
  return next({ ctx: { session: ctx.session } });
});

/** Who the call's writes are attributed to: always the session user, never anything from the input (spec 0006). */
export function auditContextOf(
  access: { userId: string; isSuperAdmin: boolean; action: string },
  requestId: string,
): AuditContext {
  return {
    actorType: "user",
    actorId: access.userId,
    superAdmin: access.isSuperAdmin,
    action: access.action,
    requestId,
  };
}

function siteBuilder(action: SiteAction, allowRequest: boolean) {
  return base
    .meta({ kind: "site", action, allowRequest })
    .input(z.object({ siteId: z.uuid() }))
    .use(async ({ ctx, input, meta, next }) => {
      if (meta?.kind !== "site") throw new Error("A site procedure must keep its site meta.");
      const access = await ctx.resolver.site(ctx.session, input.siteId, meta.action, {
        allowRequest: meta.allowRequest,
      });
      if (access.superAdminOutside) await recordSuperAdminAccess(eventSink(ctx), access);
      const db = createScopedClient(ctx.resolver.unscopedDb, {
        tenantId: access.tenantId,
        siteId: access.siteId,
        userId: access.userId,
        mode: access.mode,
        ownRules: access.ownRules,
        siteCustomersOnly: access.siteCustomersOnly,
        audit: auditContextOf(access, ctx.requestId),
      });
      return next({ ctx: { access, db } });
    });
}

/**
 * A procedure on one site: `siteId` (uuid) in the input, one declared action, mode `all` or `own`.
 * Its own `.input()` merges in. `ctx.db` is scoped to the site's tenant and the site.
 */
export function siteProcedure(action: SiteAction) {
  return siteBuilder(action, false);
}

/** Like siteProcedure, but mode `request` also passes: the caller may open a request, not act directly. */
export function siteRequestProcedure(action: SiteAction) {
  return siteBuilder(action, true);
}

/** A procedure on one tenant: `tenantId` (uuid) in the input; `ctx.db` is scoped to that tenant. */
export function tenantProcedure(action: TenantAction) {
  return base
    .meta({ kind: "tenant", action })
    .input(z.object({ tenantId: z.uuid() }))
    .use(async ({ ctx, input, meta, next }) => {
      if (meta?.kind !== "tenant") throw new Error("A tenant procedure must keep its tenant meta.");
      const access = await ctx.resolver.tenant(ctx.session, input.tenantId, meta.action);
      if (access.superAdminOutside) await recordSuperAdminAccess(eventSink(ctx), access);
      const db = createScopedClient(ctx.resolver.unscopedDb, {
        tenantId: access.tenantId,
        userId: access.userId,
        mode: access.mode,
        ownRules: access.ownRules,
        siteCustomersOnly: false,
        audit: auditContextOf(access, ctx.requestId),
      });
      return next({ ctx: { access, db } });
    });
}

/**
 * Super admin only, for a `platform` action. `ctx.db` is unscoped; every call is logged (AC-12).
 * Its writes run only inside `ctx.db.$transaction`, labelled with the super admin (spec 0006).
 */
export function superAdminProcedure(action: PlatformAction) {
  return base.meta({ kind: "platform", action }).use(async ({ ctx, meta, next }) => {
    if (meta?.kind !== "platform") throw new Error("A super admin procedure must keep its platform meta.");
    const access = await ctx.resolver.platform(ctx.session, meta.action);
    logSuperAdmin(ctx.log, access);
    const db = createAuditedClient(ctx.resolver.unscopedDb, auditContextOf(access, ctx.requestId));
    return next({ ctx: { access, db } });
  });
}
