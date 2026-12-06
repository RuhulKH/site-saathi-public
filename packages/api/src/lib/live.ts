import type { RedisOptions } from "ioredis";

import { siteChannel, type SiteEvent } from "./events";
import type { Valkey } from "./valkey";

/** How long a site's status snapshot stays cached (spec 0001): a reconnect wave costs one query per site per second. */
export const SNAPSHOT_TTL_SECONDS = 1;

/** The rate limit window (spec 0005, AC-16). */
export const RATE_LIMIT_WINDOW_SECONDS = 60;

/** Spec 0017: the customer KYC rate limit's and the admin view tripwire's fixed window. */
export const KYC_WINDOW_SECONDS = 60 * 60;

/** Spec 0017, AC-7: repeat opens of one slot by one viewer within this long write no second view event. */
export const KYC_VIEW_DEDUPE_SECONDS = 10 * 60;

/** A hung Valkey fails fast: bookings commit in Postgres, and the snapshot refetch catches screens up. */
export const LIVE_COMMAND_TIMEOUT_MS = 200;

const WARNING_INTERVAL_MS = 60_000;

/** The live connection: no offline queue and no retries, so a slow or missing Valkey never stalls a booking. */
export const LIVE_CONNECTION: RedisOptions = {
  connectionName: "server-live",
  commandTimeout: LIVE_COMMAND_TIMEOUT_MS,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 0,
};

/** How long a published map version's JSON stays cached (spec 0007); a version never changes. */
export const MAP_CACHE_TTL_SECONDS = 24 * 60 * 60;

/** One viewer opening one stored file in one KYC slot (spec 0017, AC-7; spec 0018, AC-19). */
export type KycView = { userId: string; recordId: string; documentType: string; storedFileId: string };

/** Valkey keys (spec 0001 prefixes: `site:` for snapshots, `rl:` for rate limits, `cache:` for caches). Each carries a TTL. */
export const liveKeys = {
  snapshot: (siteId: string) => `site:${siteId}:snapshot`,
  holdActions: (userId: string) => `rl:hold:${userId}`,
  /** Spec 0017: a customer's KYC saves, consents, and uploads this hour (AC-15). */
  kycActions: (userId: string) => `rl:kyc:${userId}`,
  /**
   * Spec 0017, AC-7: set for 10 minutes once a viewer's opening of one slot is recorded. The stored file is part of it,
   * so a replaced photo's first open is a new view (spec 0018, AC-19).
   */
  kycViewed: ({ userId, recordId, documentType, storedFileId }: KycView) =>
    `rl:kycview:${userId}:${recordId}:${documentType}:${storedFileId}`,
  /** Spec 0018, AC-18: launch page reads from one client address this minute (calls that come through Caddy). */
  launchPageReads: (ip: string) => `rl:launchpage:${ip}`,
  /** Spec 0018, AC-8: an account's online registrations this hour. */
  registerActions: (userId: string) => `rl:register:${userId}`,
  /** Spec 0017: every KYC photo a user opened this hour, for the admin view tripwire. */
  kycViews: (userId: string) => `rl:kycviews:${userId}`,
  /** v2: spec 0009 added the preview id and the plan table's size, which entries before it lack. */
  publishedMap: (layoutMapId: string) => `cache:map:${layoutMapId}:v2`,
};

/** What the booking procedures need from Valkey. Every method fails soft: Postgres stays the truth. */
export type SiteLive = {
  /** The cached snapshot JSON, or null on a miss or any Valkey failure. */
  readSnapshot(siteId: string): Promise<string | null>;
  writeSnapshot(siteId: string, value: string): Promise<void>;
  /**
   * After commit only: drops the site's cached snapshot, then publishes each event. A failure logs a
   * warning and never throws; the screens catch up from the next snapshot.
   */
  publishAfterCommit(siteId: string, events: readonly SiteEvent[]): Promise<void>;
  /**
   * Counts one hold action (claim or release) for the user and says whether it is within `limit` this
   * minute. Fails open: with Valkey unreachable the call goes through and a warning logs at most once a minute.
   */
  countHoldAction(userId: string, limit: number): Promise<boolean>;
  /** Spec 0017, AC-15: counts one customer KYC write this hour against `limit`. Fails open, like the hold limit. */
  countKycAction(userId: string, limit: number): Promise<boolean>;
  /** Spec 0018, AC-18: counts one public launch page read from a client address this minute. Fails open. */
  countLaunchPageRead(ip: string, limit: number): Promise<boolean>;
  /** Spec 0018, AC-8: counts one online registration by the account this hour. Fails open. */
  countRegisterAction(userId: string, limit: number): Promise<boolean>;
  /**
   * Spec 0017, AC-7: whether this viewer's opening of this slot was recorded in the last 10 minutes. False on a miss or
   * any Valkey failure, so the view is recorded.
   */
  kycViewedRecently(view: KycView): Promise<boolean>;
  /** Marks a view as recorded for 10 minutes, only after its audit event is written. */
  markKycViewed(view: KycView): Promise<void>;
  /** Counts one KYC photo opening by the user this hour, for the tripwire; null when Valkey cannot say. */
  countKycView(userId: string): Promise<number | null>;
  /** A published map version's cached JSON (spec 0007), or null on a miss or any Valkey failure. */
  readPublishedMap(layoutMapId: string): Promise<string | null>;
  writePublishedMap(layoutMapId: string, value: string): Promise<void>;
};

type Warn = (message: string, fields: Record<string, unknown>) => void;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Logs at most once a minute, so an outage on launch day does not flood the logs. */
function throttle(onWarning: Warn): Warn {
  let lastAt = 0;
  return (message, fields) => {
    const now = Date.now();
    if (now - lastAt < WARNING_INTERVAL_MS) return;
    lastAt = now;
    onWarning(message, fields);
  };
}

/**
 * Counts one hit in a fixed window and returns the window's count so far. Up to twice a limit can pass across a
 * window's edge, which is fine for these guards. Throws when Valkey cannot answer.
 */
async function countInWindow(valkey: Valkey, key: string, windowSeconds: number) {
  // SET NX first, so the key always carries its TTL even if INCR ran alone.
  const results = await valkey.multi().set(key, "0", "EX", windowSeconds, "NX").incr(key).exec();
  const [, incr] = results ?? [];
  if (!incr || incr[0]) throw incr?.[0] ?? new Error("rate limit transaction was discarded");
  return Number(incr[1]);
}

export function createSiteLive({ valkey, onWarning }: { valkey: Valkey; onWarning: Warn }): SiteLive {
  const warnCache = throttle(onWarning);
  const warnRateLimit = throttle(onWarning);
  const warnKyc = throttle(onWarning);
  const warnLaunch = throttle(onWarning);

  return {
    async readSnapshot(siteId) {
      try {
        return await valkey.get(liveKeys.snapshot(siteId));
      } catch (error) {
        warnCache("status snapshot cache unavailable, reading from Postgres", {
          live: { siteId, error: errorText(error) },
        });
        return null;
      }
    },

    async writeSnapshot(siteId, value) {
      try {
        await valkey.set(liveKeys.snapshot(siteId), value, "EX", SNAPSHOT_TTL_SECONDS);
      } catch (error) {
        warnCache("status snapshot not cached", { live: { siteId, error: errorText(error) } });
      }
    },

    async publishAfterCommit(siteId, events) {
      try {
        await valkey.del(liveKeys.snapshot(siteId));
      } catch (error) {
        onWarning("status snapshot not cleared after a change", { live: { siteId, error: errorText(error) } });
      }
      // All at once, so a desk swap's two events wait on one round trip, not one each.
      await Promise.all(
        events.map(async (event) => {
          try {
            await valkey.publish(siteChannel(siteId), JSON.stringify(event));
          } catch (error) {
            onWarning("site event not published", { live: { siteId, type: event.type, error: errorText(error) } });
          }
        }),
      );
    },

    async countHoldAction(userId, limit) {
      try {
        return (await countInWindow(valkey, liveKeys.holdActions(userId), RATE_LIMIT_WINDOW_SECONDS)) <= limit;
      } catch (error) {
        warnRateLimit("hold rate limit unavailable, letting calls through", { live: { error: errorText(error) } });
        return true;
      }
    },
    async countKycAction(userId, limit) {
      try {
        return (await countInWindow(valkey, liveKeys.kycActions(userId), KYC_WINDOW_SECONDS)) <= limit;
      } catch (error) {
        warnKyc("KYC rate limit unavailable, letting calls through", { live: { error: errorText(error) } });
        return true;
      }
    },
    async countLaunchPageRead(ip, limit) {
      try {
        return (await countInWindow(valkey, liveKeys.launchPageReads(ip), RATE_LIMIT_WINDOW_SECONDS)) <= limit;
      } catch (error) {
        warnLaunch("launch rate limit unavailable, letting calls through", { live: { error: errorText(error) } });
        return true;
      }
    },
    async countRegisterAction(userId, limit) {
      try {
        return (await countInWindow(valkey, liveKeys.registerActions(userId), KYC_WINDOW_SECONDS)) <= limit;
      } catch (error) {
        warnLaunch("launch rate limit unavailable, letting calls through", { live: { error: errorText(error) } });
        return true;
      }
    },
    async kycViewedRecently(view) {
      try {
        return (await valkey.exists(liveKeys.kycViewed(view))) === 1;
      } catch (error) {
        warnKyc("KYC view dedupe unavailable, recording every view", { live: { error: errorText(error) } });
        return false;
      }
    },
    async markKycViewed(view) {
      try {
        await valkey.set(liveKeys.kycViewed(view), "1", "EX", KYC_VIEW_DEDUPE_SECONDS);
      } catch (error) {
        warnKyc("KYC view dedupe unavailable, recording every view", { live: { error: errorText(error) } });
      }
    },
    async countKycView(userId) {
      try {
        return await countInWindow(valkey, liveKeys.kycViews(userId), KYC_WINDOW_SECONDS);
      } catch (error) {
        warnKyc("KYC view tripwire unavailable", { live: { error: errorText(error) } });
        return null;
      }
    },

    async readPublishedMap(layoutMapId) {
      try {
        return await valkey.get(liveKeys.publishedMap(layoutMapId));
      } catch (error) {
        warnCache("published map cache unavailable, reading from Postgres", {
          live: { layoutMapId, error: errorText(error) },
        });
        return null;
      }
    },

    async writePublishedMap(layoutMapId, value) {
      try {
        await valkey.set(liveKeys.publishedMap(layoutMapId), value, "EX", MAP_CACHE_TTL_SECONDS);
      } catch (error) {
        warnCache("published map not cached", { live: { layoutMapId, error: errorText(error) } });
      }
    },
  };
}
