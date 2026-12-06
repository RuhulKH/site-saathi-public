import { AccessError } from "@site-saathi/api/access/errors";
import type { AccessResolver } from "@site-saathi/api/access/resolver";
import { recordDenial, recordSuperAdminAccess, type EventSink } from "@site-saathi/api/audit/events";
import type { Context } from "hono";

import { requestIdOf } from "../request-id";
import type { AppEnv } from "../types";

/** A uuid, any case: what z.uuid() accepts for the tRPC procedures. */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Where a route's audit events go (spec 0006): the unscoped client, the wide event, the request id. */
export function eventSinkOf(c: Context<AppEnv>, resolver: Pick<AccessResolver, "unscopedDb">): EventSink {
  const log = c.get("log");
  return { db: resolver.unscopedDb, log, requestId: requestIdOf(log) };
}

/**
 * The answer to a failed access check on a Hono route (AC-16): 401, 403 `{ error: "forbidden", reason }`,
 * or 404. A denial is logged with ids and the reason only, and recorded as an `access.denied` entry.
 */
export async function accessDenied(
  c: Context<AppEnv>,
  resolver: Pick<AccessResolver, "unscopedDb">,
  error: AccessError,
) {
  await recordDenial(eventSinkOf(c, resolver), error);
  switch (error.code) {
    case "FORBIDDEN":
      return c.json({ error: "forbidden", reason: error.reason }, 403);
    case "NOT_FOUND":
      return c.json({ error: "not_found" }, 404);
    case "UNAUTHORIZED":
      return c.json({ error: "unauthorized" }, 401);
  }
}

/** Runs an access check; an AccessError becomes the route's answer instead of a 500. */
export async function checkAccess<T>(
  c: Context<AppEnv>,
  resolver: Pick<AccessResolver, "unscopedDb">,
  check: () => Promise<T>,
): Promise<{ ok: true; access: T } | { ok: false; response: Response }> {
  try {
    return { ok: true, access: await check() };
  } catch (error) {
    if (error instanceof AccessError) return { ok: false, response: await accessDenied(c, resolver, error) };
    throw error;
  }
}

/** The wide event mark and the `access.super_admin` entry when a super admin acts outside their builders. */
export function noteSuperAdmin(
  c: Context<AppEnv>,
  resolver: Pick<AccessResolver, "unscopedDb">,
  access: { userId: string; action: string; tenantId?: string; siteId?: string; superAdminOutside: boolean },
) {
  return access.superAdminOutside ? recordSuperAdminAccess(eventSinkOf(c, resolver), access) : Promise.resolve();
}
