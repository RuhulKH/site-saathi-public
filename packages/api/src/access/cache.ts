import type { RedisOptions } from "ioredis";

import type { Valkey } from "../lib/valkey";
import type { AccessSource } from "./source";

/** How long a cached profile or scope entry lives. Only a backstop: the change listener bumps keys. */
export const ACCESS_CACHE_TTL_SECONDS = 300;

/** A hung Valkey fails fast to Postgres after this long. */
export const ACCESS_CACHE_COMMAND_TIMEOUT_MS = 50;

const FALLBACK_WARNING_INTERVAL_MS = 60_000;

/** A key bump is tried this many times in all, a little apart, before the cache steps aside. */
const BUMP_ATTEMPTS = 3;
const BUMP_RETRY_DELAY_MS = 20;

/** While the cache has stepped aside after a failed bump, a new epoch is tried this often. */
export const ACCESS_CACHE_RECOVERY_INTERVAL_MS = 1_000;

/** The cache's own ioredis connection: no offline queue and no retries, so a slow Valkey never stalls a check. */
export const ACCESS_CACHE_CONNECTION: RedisOptions = {
  connectionName: "access-cache",
  commandTimeout: ACCESS_CACHE_COMMAND_TIMEOUT_MS,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 0,
};

/** Valkey keys (spec 0004). A new epoch or user version makes every older entry unreachable. */
export const accessKeys = {
  epoch: "access:epoch",
  version: (userId: string) => `access:ver:${userId}`,
  profile: (epoch: string, userId: string, version: string) => `access:profile:${epoch}:${userId}:${version}`,
  site: (epoch: string, siteId: string) => `access:site:${epoch}:${siteId}`,
  tenant: (epoch: string, tenantId: string) => `access:tenant:${epoch}:${tenantId}`,
};

export type AccessCache = {
  /** The origin source with the cache in front. */
  source: AccessSource;
  /** A tenant, a site, or a reconnect changed things for many users at once. */
  bumpEpoch(): Promise<void>;
  /** One user's memberships or super admin flag changed. */
  bumpVersion(userId: string): Promise<void>;
  /** The change listener's health: while it is down, changes may be missed, so checks read Postgres. */
  setListening(listening: boolean): void;
};

type CacheLog = (message: string, fields: Record<string, unknown>) => void;

type Increment = { ok: true } | { ok: false; error: unknown };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Role lookups served from Valkey (AC-15), in front of `origin`. Any Valkey error or timeout, the
 * listener being down, or `enabled: false` reads straight from `origin`; the warning is logged at
 * most once a minute. When the connection comes back, a new epoch starts, so entries written before
 * are never used again. A bump that still fails after its retries is logged as an error, and the
 * cache steps aside (every check reads `origin`) until a new epoch started after it succeeds, since
 * the entries that bump should have retired are still reachable (AC-14).
 */
export function createAccessCache({
  origin,
  valkey,
  enabled,
  onWarning,
  onError,
}: {
  origin: AccessSource;
  valkey: Valkey;
  enabled: boolean;
  onWarning: CacheLog;
  onError: CacheLog;
}): AccessCache {
  let listening = false;
  let lastWarningAt = 0;
  let readyBefore = false;
  // False from a failed bump until a new epoch started after it lands.
  let trusted = true;
  // Counts failed bumps, so an epoch bump that overlapped a failure does not restore trust.
  let failedBumps = 0;
  let recovery: ReturnType<typeof setTimeout> | undefined;

  function warn(error: unknown) {
    const now = Date.now();
    if (now - lastWarningAt < FALLBACK_WARNING_INTERVAL_MS) return;
    lastWarningAt = now;
    onWarning("access cache unavailable, reading from Postgres", { access: { cache: { error: messageOf(error) } } });
  }

  async function increment(key: string): Promise<Increment> {
    let error: unknown = null;
    for (let attempt = 0; attempt < BUMP_ATTEMPTS; attempt += 1) {
      if (attempt > 0) await pause(BUMP_RETRY_DELAY_MS * attempt);
      try {
        await valkey.incr(key);
        return { ok: true };
      } catch (failure) {
        error = failure;
      }
    }
    return { ok: false, error };
  }

  /** Starts a new epoch; trust returns only when no bump failed while it ran. */
  async function newEpoch(): Promise<Increment> {
    const failedBefore = failedBumps;
    const result = await increment(accessKeys.epoch);
    if (result.ok && failedBumps === failedBefore) trusted = true;
    return result;
  }

  /** Tries a new epoch every second until one lands; failures here are the outage, already logged. */
  function scheduleRecovery() {
    if (recovery) return;
    recovery = setTimeout(() => {
      recovery = undefined;
      void newEpoch().then((result) => {
        if (!result.ok) warn(result.error);
        if (!trusted) scheduleRecovery();
      });
    }, ACCESS_CACHE_RECOVERY_INTERVAL_MS);
  }

  function stepAside(fields: Record<string, unknown>, error: unknown) {
    failedBumps += 1;
    trusted = false;
    onError("access cache bump failed, reading from Postgres until a new epoch starts", {
      access: { cache: { ...fields, error: messageOf(error) } },
    });
    scheduleRecovery();
  }

  async function bumpEpoch() {
    const result = await newEpoch();
    if (!result.ok) stepAside({ bump: "epoch" }, result.error);
  }

  valkey.on("ready", () => {
    if (readyBefore) void bumpEpoch();
    readyBefore = true;
  });

  /** Reads one entry: the epoch (and the user's version) first, then the entry; loads and stores on a miss. */
  async function cached<T>(
    epoch: () => Promise<string | null>,
    keyOf: (epoch: string, version: string) => string,
    versionKey: string | null,
    load: () => Promise<T>,
  ) {
    if (!enabled || !listening || !trusted) return load();
    let key: string;
    try {
      const [current, version] = await Promise.all([epoch(), versionKey ? valkey.get(versionKey) : null]);
      key = keyOf(current ?? "0", version ?? "0");
      const hit = await valkey.get(key);
      if (hit !== null) return JSON.parse(hit) as T;
    } catch (error) {
      warn(error);
      return load();
    }
    const value = await load();
    valkey.set(key, JSON.stringify(value), "EX", ACCESS_CACHE_TTL_SECONDS).catch(warn);
    return value;
  }

  /** The three lookups, each reading the epoch through `epoch`. */
  function lookups(epoch: () => Promise<string | null>): AccessSource {
    return {
      profile: (userId) =>
        cached(
          epoch,
          (current, version) => accessKeys.profile(current, userId, version),
          accessKeys.version(userId),
          () => origin.profile(userId),
        ),
      site: (siteId) =>
        cached(
          epoch,
          (current) => accessKeys.site(current, siteId),
          null,
          () => origin.site(siteId),
        ),
      tenant: (tenantId) =>
        cached(
          epoch,
          (current) => accessKeys.tenant(current, tenantId),
          null,
          () => origin.tenant(tenantId),
        ),
    };
  }

  const readEpoch = () => valkey.get(accessKeys.epoch);

  return {
    source: {
      ...lookups(readEpoch),
      // One check reads the epoch once: profile and site together, then the tenant, in three round trips.
      forCheck() {
        let epoch: Promise<string | null> | null = null;
        return lookups(() => (epoch ??= readEpoch()));
      },
    },
    bumpEpoch,
    bumpVersion: async (userId) => {
      const result = await increment(accessKeys.version(userId));
      if (!result.ok) stepAside({ bump: "version", userId }, result.error);
    },
    setListening(next) {
      listening = next;
    },
  };
}
