import { EventEmitter } from "node:events";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { Valkey } from "../lib/valkey";
import { accessKeys, ACCESS_CACHE_RECOVERY_INTERVAL_MS, ACCESS_CACHE_TTL_SECONDS, createAccessCache } from "./cache";
import type { AccessProfile, AccessSource } from "./source";

/**
 * An in memory stand in for the commands the cache uses. `failing` makes every command throw,
 * `failIncrs` makes that many INCRs throw, and `reads` lists every key a GET asked for.
 */
class FakeValkey extends EventEmitter {
  store = new Map<string, string>();
  ttl = new Map<string, number>();
  reads: string[] = [];
  failing = false;
  failIncrs = 0;
  /** An INCR of a key listed here waits for its promise. */
  incrGates = new Map<string, Promise<void>>();

  private check() {
    if (this.failing) throw new Error("Command timed out");
  }

  async get(key: string) {
    this.check();
    this.reads.push(key);
    return this.store.get(key) ?? null;
  }

  async set(key: string, value: string, _ex: "EX", seconds: number) {
    this.check();
    this.store.set(key, value);
    this.ttl.set(key, seconds);
    return "OK";
  }

  async incr(key: string) {
    await this.incrGates.get(key);
    this.check();
    if (this.failIncrs > 0) {
      this.failIncrs -= 1;
      throw new Error("Command timed out");
    }
    const next = Number(this.store.get(key) ?? "0") + 1;
    this.store.set(key, String(next));
    return next;
  }
}

const PROFILE: AccessProfile = { userId: "u1", isSuperAdmin: false, tenants: { t1: ["builder_admin"] }, sites: {} };

function setup({ enabled = true, listening = true } = {}) {
  const valkey = new FakeValkey();
  const origin = {
    profile: vi.fn(async (userId: string) => ({ ...PROFILE, userId })),
    site: vi.fn(async () => ({ tenantId: "t1", deleted: false, name: "Site A" })),
    tenant: vi.fn(async () => ({ status: "active" as const, name: "Tenant 1" })),
  } satisfies AccessSource;
  const onWarning = vi.fn();
  const onError = vi.fn();
  const cache = createAccessCache({ origin, valkey: valkey as unknown as Valkey, enabled, onWarning, onError });
  cache.setListening(listening);
  return { valkey, origin, onWarning, onError, cache };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the access cache (AC-15)", () => {
  it("serves a profile from Valkey after the first load, for 300 seconds", async () => {
    const { cache, origin, valkey } = setup();
    expect(await cache.source.profile("u1")).toEqual(PROFILE);
    expect(await cache.source.profile("u1")).toEqual(PROFILE);
    expect(origin.profile).toHaveBeenCalledTimes(1);
    expect(valkey.ttl.get(accessKeys.profile("0", "u1", "0"))).toBe(ACCESS_CACHE_TTL_SECONDS);
  });

  it("loads again after the user's version moves on, and leaves other users cached", async () => {
    const { cache, origin } = setup();
    await cache.source.profile("u1");
    await cache.source.profile("u2");
    await cache.bumpVersion("u1");
    await cache.source.profile("u1");
    await cache.source.profile("u2");
    expect(origin.profile.mock.calls.map(([userId]) => userId)).toEqual(["u1", "u2", "u1"]);
  });

  it("loads profiles and scope entries again after a new epoch", async () => {
    const { cache, origin } = setup();
    await cache.source.site("s1");
    await cache.source.tenant("t1");
    await cache.source.profile("u1");
    await cache.bumpEpoch();
    await cache.source.site("s1");
    await cache.source.tenant("t1");
    await cache.source.profile("u1");
    expect([origin.site, origin.tenant, origin.profile].map((load) => load.mock.calls.length)).toEqual([2, 2, 2]);
  });

  it("reads Postgres for every check with ACCESS_CACHE_ENABLED=false", async () => {
    const { cache, origin, valkey } = setup({ enabled: false });
    await cache.source.profile("u1");
    await cache.source.profile("u1");
    expect(origin.profile).toHaveBeenCalledTimes(2);
    expect(valkey.store.size).toBe(0);
  });

  it("reads Postgres while the change listener is down, since changes may be missed", async () => {
    const { cache, origin } = setup({ listening: false });
    await cache.source.profile("u1");
    await cache.source.profile("u1");
    expect(origin.profile).toHaveBeenCalledTimes(2);
  });

  it("falls back to Postgres when Valkey fails, and warns at most once a minute", async () => {
    const { cache, origin, valkey, onWarning } = setup();
    valkey.failing = true;
    await expect(cache.source.profile("u1")).resolves.toEqual(PROFILE);
    await expect(cache.source.site("s1")).resolves.toMatchObject({ name: "Site A" });
    await cache.source.tenant("t1");
    expect(origin.profile).toHaveBeenCalledTimes(1);
    expect(onWarning).toHaveBeenCalledTimes(1);
  });

  it("starts a new epoch when the cache connection comes back, so older entries are never used", async () => {
    const { cache, origin, valkey } = setup();
    valkey.emit("ready");
    await cache.source.profile("u1");
    valkey.emit("ready");
    await vi.waitFor(() => expect(valkey.store.get(accessKeys.epoch)).toBe("1"));
    await cache.source.profile("u1");
    expect(origin.profile).toHaveBeenCalledTimes(2);
  });
});

describe("a bump that fails (AC-14)", () => {
  it("tries a failed bump again, and stays quiet when a retry lands", async () => {
    const { cache, origin, valkey, onError } = setup();
    await cache.source.profile("u1");
    valkey.failIncrs = 2;

    await cache.bumpVersion("u1");
    await cache.source.profile("u1");

    expect(valkey.store.get(accessKeys.version("u1"))).toBe("1");
    expect(onError).not.toHaveBeenCalled();
    expect(origin.profile).toHaveBeenCalledTimes(2);
  });

  it("logs a bump that keeps failing as an error every time, with ids only, and reads Postgres from then on", async () => {
    vi.useFakeTimers();
    const { cache, origin, valkey, onError } = setup();
    await cache.source.profile("u1");
    valkey.failIncrs = 6;

    const first = cache.bumpVersion("u1");
    await vi.advanceTimersByTimeAsync(100);
    await first;
    const second = cache.bumpVersion("u2");
    await vi.advanceTimersByTimeAsync(100);
    await second;

    expect(onError).toHaveBeenCalledTimes(2);
    expect(onError.mock.calls[0]).toEqual([
      expect.stringContaining("bump failed"),
      { access: { cache: { bump: "version", userId: "u1", error: "Command timed out" } } },
    ]);
    // The entry the failed bump should have retired is never served.
    await cache.source.profile("u1");
    await cache.source.profile("u1");
    expect(origin.profile).toHaveBeenCalledTimes(3);
  });

  it("serves from Valkey again once a new epoch lands after the failure", async () => {
    vi.useFakeTimers();
    const { cache, origin, valkey } = setup();
    valkey.failIncrs = 3;
    const bumping = cache.bumpVersion("u1");
    await vi.advanceTimersByTimeAsync(100);
    await bumping;

    await vi.advanceTimersByTimeAsync(ACCESS_CACHE_RECOVERY_INTERVAL_MS);
    expect(valkey.store.get(accessKeys.epoch)).toBe("1");
    await cache.source.profile("u1");
    await cache.source.profile("u1");
    expect(origin.profile).toHaveBeenCalledTimes(1);
  });

  it("keeps trying a new epoch every second while Valkey is down, warning at most once a minute", async () => {
    vi.useFakeTimers();
    const { cache, valkey, onError, onWarning } = setup();
    valkey.failIncrs = 3;
    const bumping = cache.bumpEpoch();
    await vi.advanceTimersByTimeAsync(100);
    await bumping;

    valkey.failIncrs = 3 * 5;
    await vi.advanceTimersByTimeAsync(5 * (ACCESS_CACHE_RECOVERY_INTERVAL_MS + 100));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onWarning).toHaveBeenCalledTimes(1);
    expect(valkey.store.get(accessKeys.epoch)).toBeUndefined();

    await vi.advanceTimersByTimeAsync(ACCESS_CACHE_RECOVERY_INTERVAL_MS + 100);
    expect(valkey.store.get(accessKeys.epoch)).toBe("1");
  });

  it("does not trust a new epoch that was already under way when a bump failed", async () => {
    vi.useFakeTimers();
    const { cache, origin, valkey } = setup();
    let open = () => {};
    valkey.incrGates.set(
      accessKeys.epoch,
      new Promise<void>((resolve) => {
        open = resolve;
      }),
    );
    // The epoch's INCR is under way while all three attempts of the version's fail.
    const epoch = cache.bumpEpoch();
    valkey.failIncrs = 3;
    const version = cache.bumpVersion("u1");
    await vi.advanceTimersByTimeAsync(100);
    await version;
    open();
    await epoch;
    expect(valkey.store.get(accessKeys.epoch)).toBe("1");

    await cache.source.profile("u1");
    await cache.source.profile("u1");
    expect(origin.profile).toHaveBeenCalledTimes(2);
  });
});

describe("one access check", () => {
  it("reads the epoch once across its lookups", async () => {
    const { cache, valkey } = setup();
    const lookups = cache.source.forCheck!();

    await Promise.all([lookups.profile("u1"), lookups.site("s1")]);
    await lookups.tenant("t1");

    expect(valkey.reads.filter((key) => key === accessKeys.epoch)).toHaveLength(1);
  });

  it("reads the epoch again for the next check, so a new epoch is seen", async () => {
    const { cache, origin } = setup();
    await cache.source.forCheck!().profile("u1");
    await cache.bumpEpoch();
    await cache.source.forCheck!().profile("u1");

    expect(origin.profile).toHaveBeenCalledTimes(2);
  });
});
