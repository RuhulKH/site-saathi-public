import { afterEach, describe, expect, it, vi } from "vitest";

import type { SiteEvent } from "./events";
import { createSiteLive, liveKeys } from "./live";
import type { Valkey } from "./valkey";

/** A Valkey stand in: counters, a key store, and published messages; `fail` makes every command reject. */
function fakeValkey() {
  const store = new Map<string, string>();
  const published: [string, string][] = [];
  const calls: unknown[][] = [];
  const state = { fail: false };
  const check = () => {
    if (state.fail) throw new Error("connection is closed");
  };

  const valkey = {
    async get(key: string) {
      check();
      return store.get(key) ?? null;
    },
    async set(key: string, value: string, ...args: unknown[]) {
      check();
      calls.push(["set", key, value, ...args]);
      store.set(key, value);
      return "OK";
    },
    async del(key: string) {
      check();
      calls.push(["del", key]);
      return store.delete(key) ? 1 : 0;
    },
    async publish(channel: string, message: string) {
      check();
      published.push([channel, message]);
      return 1;
    },
    multi() {
      const queued: (() => unknown)[] = [];
      const chain = {
        set(key: string, value: string, ...args: unknown[]) {
          queued.push(() => {
            calls.push(["set", key, value, ...args]);
            if (!store.has(key)) store.set(key, value);
            return "OK";
          });
          return chain;
        },
        incr(key: string) {
          queued.push(() => {
            const next = Number(store.get(key) ?? "0") + 1;
            store.set(key, String(next));
            return next;
          });
          return chain;
        },
        async exec() {
          check();
          return queued.map((run) => [null, run()]);
        },
      };
      return chain;
    },
  };
  return { valkey: valkey as unknown as Valkey, store, published, calls, state };
}

const EVENT: SiteEvent = {
  type: "plot.status",
  siteId: "s1",
  plotId: "p1",
  status: "held",
  statusVersion: 1,
  at: "2026-11-03T05:00:00.000Z",
};

afterEach(() => {
  vi.useRealTimers();
});

// Spec 0005, AC-16.
describe("the hold rate limit", () => {
  it("sets the key with its TTL first, then counts, and refuses the 11th call in the window", async () => {
    const fake = fakeValkey();
    const live = createSiteLive({ valkey: fake.valkey, onWarning: vi.fn() });

    const allowed = [];
    for (let call = 0; call < 11; call += 1) allowed.push(await live.countHoldAction("u1", 10));

    expect(allowed).toEqual([...Array(10).fill(true), false]);
    expect(fake.calls[0]).toEqual(["set", liveKeys.holdActions("u1"), "0", "EX", 60, "NX"]);
    expect(await live.countHoldAction("u2", 10)).toBe(true);
  });

  it("lets calls through when Valkey is unreachable, warning at most once a minute", async () => {
    vi.useFakeTimers();
    const fake = fakeValkey();
    fake.state.fail = true;
    const onWarning = vi.fn();
    const live = createSiteLive({ valkey: fake.valkey, onWarning });

    expect(await live.countHoldAction("u1", 10)).toBe(true);
    expect(await live.countHoldAction("u1", 10)).toBe(true);
    expect(onWarning).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    await live.countHoldAction("u1", 10);
    expect(onWarning).toHaveBeenCalledTimes(2);
  });
});

// Spec 0018, AC-8, AC-18.
describe("the launch rate limits", () => {
  it("counts launch page reads per address in a minute and registrations per account in an hour", async () => {
    const fake = fakeValkey();
    const live = createSiteLive({ valkey: fake.valkey, onWarning: vi.fn() });

    const reads = [];
    for (let call = 0; call < 61; call += 1) reads.push(await live.countLaunchPageRead("203.0.113.9", 60));
    expect(reads.at(-1)).toBe(false);
    expect(reads.filter(Boolean)).toHaveLength(60);
    expect(fake.calls[0]).toEqual(["set", liveKeys.launchPageReads("203.0.113.9"), "0", "EX", 60, "NX"]);

    const registers = [];
    for (let call = 0; call < 6; call += 1) registers.push(await live.countRegisterAction("u1", 5));
    expect(registers).toEqual([...Array(5).fill(true), false]);
    expect(fake.calls).toContainEqual(["set", liveKeys.registerActions("u1"), "0", "EX", 3600, "NX"]);
  });

  it("lets calls through when Valkey is unreachable, warning at most once a minute", async () => {
    vi.useFakeTimers();
    const fake = fakeValkey();
    fake.state.fail = true;
    const onWarning = vi.fn();
    const live = createSiteLive({ valkey: fake.valkey, onWarning });

    expect(await live.countLaunchPageRead("203.0.113.9", 60)).toBe(true);
    expect(await live.countRegisterAction("u1", 5)).toBe(true);
    expect(onWarning).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    await live.countLaunchPageRead("203.0.113.9", 60);
    expect(onWarning).toHaveBeenCalledTimes(2);
  });
});

// Spec 0001 and 0005, AC-10.
describe("snapshots and events", () => {
  it("drops the site's snapshot after commit, then publishes each event on the site channel", async () => {
    const fake = fakeValkey();
    const live = createSiteLive({ valkey: fake.valkey, onWarning: vi.fn() });
    await live.writeSnapshot("s1", "{}");
    expect(await live.readSnapshot("s1")).toBe("{}");

    await live.publishAfterCommit("s1", [EVENT, { ...EVENT, plotId: "p2" }]);

    expect(await live.readSnapshot("s1")).toBeNull();
    expect(fake.published.map(([channel, message]) => [channel, JSON.parse(message).plotId])).toEqual([
      ["site:s1:events", "p1"],
      ["site:s1:events", "p2"],
    ]);
    expect(fake.calls.find((call) => call[0] === "set")).toEqual(["set", liveKeys.snapshot("s1"), "{}", "EX", 1]);
  });

  it("never throws when Valkey fails: a missed snapshot reads Postgres, a lost event waits for the refetch", async () => {
    const fake = fakeValkey();
    fake.state.fail = true;
    const onWarning = vi.fn();
    const live = createSiteLive({ valkey: fake.valkey, onWarning });

    await expect(live.readSnapshot("s1")).resolves.toBeNull();
    await expect(live.writeSnapshot("s1", "{}")).resolves.toBeUndefined();
    await expect(live.publishAfterCommit("s1", [EVENT])).resolves.toBeUndefined();
    expect(onWarning).toHaveBeenCalledWith("site event not published", {
      live: { siteId: "s1", type: "plot.status", error: "connection is closed" },
    });
  });
});
