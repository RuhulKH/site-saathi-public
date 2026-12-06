import type { AccessCache } from "@site-saathi/api/access/cache";
import {
  createListenerClient,
  LISTENER_CONNECT_TIMEOUT_MS,
  type AccessChange,
  type ListenerClient,
} from "@site-saathi/db/listen";

import type { SiteEventHub } from "../events/hub";

/** The listener connection is checked this often (AC-15). */
export const LISTENER_HEARTBEAT_INTERVAL_MS = 5_000;

/** A heartbeat slower than this counts as a dropped connection; `LISTEN` gets as long. */
export const LISTENER_HEARTBEAT_TIMEOUT_MS = 2_000;

const RECONNECT_DELAY_MS = 1_000;

type ListenerLog = {
  warn(fields: Record<string, unknown>): void;
  error(fields: Record<string, unknown>): void;
};

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Each server replica's `LISTEN access_changed` (spec 0004). Every role change, suspension, site
 * removal, and sign out reaches every replica within a second: the cache keys move on and the
 * affected live streams close, so the browser reconnects and is checked again (AC-14, AC-23). After
 * any reconnect, a new epoch starts and every stream on the replica closes, since changes may have
 * been missed meanwhile; until the listener is up, access checks read Postgres.
 */
export function startAccessChangeListener({
  databaseUrl,
  cache,
  hub,
  log,
}: {
  databaseUrl: string;
  cache: AccessCache;
  hub: SiteEventHub;
  log: ListenerLog;
}) {
  let client: ListenerClient | null = null;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let reconnect: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  async function apply(change: AccessChange) {
    switch (change.kind) {
      case "user":
        await cache.bumpVersion(change.userId);
        hub.closeUser(change.userId, change.siteId);
        break;
      case "tenant":
        await cache.bumpEpoch();
        hub.closeTenant(change.tenantId);
        break;
      case "site":
        await cache.bumpEpoch();
        hub.closeSite(change.siteId);
        break;
      case "session":
        hub.closeSession(change.sessionId);
        break;
    }
  }

  function scheduleReconnect() {
    if (stopped || reconnect) return;
    reconnect = setTimeout(() => {
      reconnect = undefined;
      void connect();
    }, RECONNECT_DELAY_MS);
  }

  function drop(current: ListenerClient, reason: unknown) {
    if (client !== current) return;
    client = null;
    cache.setListening(false);
    clearInterval(heartbeat);
    current.removeAllListeners();
    current.on("error", () => {});
    current.end().catch(() => {});
    log.warn({ access: { listener: "dropped", reason: reason instanceof Error ? reason.message : String(reason) } });
    scheduleReconnect();
  }

  async function connect() {
    const next = createListenerClient({ DATABASE_URL: databaseUrl });
    next.on("notification", (message) => {
      if (message.channel !== "access_changed" || !message.payload) return;
      let change: AccessChange;
      try {
        change = JSON.parse(message.payload) as AccessChange;
      } catch {
        return;
      }
      apply(change).catch((error: unknown) =>
        log.error({ access: { listener: "apply_failed", kind: change.kind, error: String(error) } }),
      );
    });
    next.on("error", (error) => drop(next, error));
    next.on("end", () => drop(next, "connection ended"));

    // Both bounded, so a connection that hangs is dropped and tried again instead of waiting forever.
    try {
      await withTimeout(next.connect(), LISTENER_CONNECT_TIMEOUT_MS);
      await withTimeout(next.query("LISTEN access_changed"), LISTENER_HEARTBEAT_TIMEOUT_MS);
    } catch (error) {
      next.removeAllListeners();
      next.on("error", () => {});
      next.end().catch(() => {});
      log.warn({
        access: { listener: "connect_failed", reason: error instanceof Error ? error.message : String(error) },
      });
      scheduleReconnect();
      return;
    }
    if (stopped) {
      await next.end().catch(() => {});
      return;
    }

    client = next;
    await cache.bumpEpoch();
    hub.closeAll();
    cache.setListening(true);
    heartbeat = setInterval(() => {
      withTimeout(next.query("SELECT 1"), LISTENER_HEARTBEAT_TIMEOUT_MS).catch((error: unknown) => drop(next, error));
    }, LISTENER_HEARTBEAT_INTERVAL_MS);
  }

  void connect();

  return {
    isListening: () => client !== null,
    async stop() {
      stopped = true;
      clearTimeout(reconnect);
      clearInterval(heartbeat);
      cache.setListening(false);
      const current = client;
      client = null;
      await current?.end().catch(() => {});
    },
  };
}
