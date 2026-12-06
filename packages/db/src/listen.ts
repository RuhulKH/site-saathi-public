import pg from "pg";

import type { DatabaseConfig } from "./config";

/** How the listener shows up in `pg_stat_activity`. */
export const LISTENER_APPLICATION_NAME = "site-saathi-access-listener";

/** A connect that has not finished in this long is dropped and tried again. */
export const LISTENER_CONNECT_TIMEOUT_MS = 5_000;

/**
 * What the `access_changed` triggers send (migration `access_control`, spec 0004). `siteId` comes
 * only from `site_member`, `tenantId` from both membership tables; a super admin flag change names
 * the user alone. The trigger tests in `access-triggers.pg.test.ts` pin each shape.
 */
export type AccessChange =
  | { kind: "user"; userId: string; tenantId?: string; siteId?: string }
  | { kind: "tenant"; tenantId: string }
  | { kind: "site"; siteId: string; tenantId: string }
  | { kind: "session"; sessionId: string; userId: string };

/**
 * A dedicated Postgres connection for `LISTEN` (spec 0004): one per server replica, outside the
 * pool, with TCP keepalive and a connect timeout. The caller runs `LISTEN` and its own heartbeat.
 */
export function createListenerClient(env: DatabaseConfig) {
  return new pg.Client({
    connectionString: env.DATABASE_URL,
    keepAlive: true,
    connectionTimeoutMillis: LISTENER_CONNECT_TIMEOUT_MS,
    application_name: LISTENER_APPLICATION_NAME,
  });
}

export type ListenerClient = ReturnType<typeof createListenerClient>;
