import { EventEmitter } from "node:events";

import type { AccessCache } from "@site-saathi/api/access/cache";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSiteEventHub, type HubSubscriber, type SiteEventHub } from "../events/hub";
import { FakeSubscriber } from "../test/fakes";
import { LISTENER_CONNECT_TIMEOUT_MS } from "@site-saathi/db/listen";

import { LISTENER_HEARTBEAT_INTERVAL_MS, LISTENER_HEARTBEAT_TIMEOUT_MS, startAccessChangeListener } from "./listener";

const pg = vi.hoisted(() => ({ make: (): unknown => null }));
vi.mock("@site-saathi/db/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@site-saathi/db/listen")>()),
  createListenerClient: () => pg.make(),
}));

/** The dedicated `LISTEN` connection: one per connect attempt, in order. */
class FakePgClient extends EventEmitter {
  connect = vi.fn(async () => {});
  query = vi.fn(async (_sql: string) => ({ rows: [] }));
  end = vi.fn(async () => {});

  notify(payload: unknown, channel = "access_changed") {
    this.emit("notification", { channel, payload: typeof payload === "string" ? payload : JSON.stringify(payload) });
  }
}

let clients: FakePgClient[] = [];
let configure: (client: FakePgClient) => void = () => {};
pg.make = () => {
  const client = new FakePgClient();
  configure(client);
  clients.push(client);
  return client;
};

/** Lets the listener's awaited connect and query calls finish. */
const settle = () => vi.advanceTimersByTimeAsync(0);

let running: { stop(): Promise<void> } | null = null;

function start(hub: SiteEventHub = createSiteEventHub(new FakeSubscriber().asValkey())) {
  const cache = { bumpVersion: vi.fn(async () => {}), bumpEpoch: vi.fn(async () => {}), setListening: vi.fn() };
  const log = { warn: vi.fn(), error: vi.fn() };
  const listener = startAccessChangeListener({
    databaseUrl: "postgres://listener.test/site_saathi",
    cache: cache as unknown as AccessCache,
    hub,
    log,
  });
  running = listener;
  return { hub, cache, log, listener };
}

async function openStream(
  hub: SiteEventHub,
  siteId: string,
  fields: Pick<HubSubscriber, "userId" | "tenantId" | "sessionId">,
) {
  const stream = { send: vi.fn(), close: vi.fn(), ...fields };
  await hub.add(siteId, stream, hub.mark());
  return stream;
}

const isClosed = (stream: { close: { mock: { calls: unknown[] } } }) => stream.close.mock.calls.length > 0;

beforeEach(() => {
  vi.useFakeTimers();
  clients = [];
  configure = () => {};
});

afterEach(async () => {
  await running?.stop();
  running = null;
  vi.useRealTimers();
});

describe("connecting (AC-15)", () => {
  it("listens on access_changed, then starts a new epoch and closes every stream before serving from the cache", async () => {
    const hub = createSiteEventHub(new FakeSubscriber().asValkey());
    const early = await openStream(hub, "site-a", { userId: "u1", tenantId: "t1", sessionId: "s1" });

    const { cache, listener } = start(hub);
    await settle();

    expect(clients[0]!.query).toHaveBeenCalledWith("LISTEN access_changed");
    expect(isClosed(early)).toBe(true);
    expect(cache.setListening).toHaveBeenLastCalledWith(true);
    expect(cache.bumpEpoch.mock.invocationCallOrder[0]).toBeLessThan(cache.setListening.mock.invocationCallOrder[0]!);
    expect(listener.isListening()).toBe(true);
  });

  it("retries a failed connect every second, reading Postgres meanwhile", async () => {
    configure = (client) => {
      if (clients.length === 0) client.connect.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));
    };
    const { cache, log, listener } = start();
    await settle();

    expect(listener.isListening()).toBe(false);
    expect(cache.setListening).not.toHaveBeenCalledWith(true);
    expect(log.warn).toHaveBeenCalledWith({ access: { listener: "connect_failed", reason: "connect ECONNREFUSED" } });

    await vi.advanceTimersByTimeAsync(1_000);
    expect(clients).toHaveLength(2);
    expect(listener.isListening()).toBe(true);
  });

  it("gives up on a connect that hangs after 5 seconds, then tries again", async () => {
    configure = (client) => {
      if (clients.length === 0) client.connect.mockReturnValueOnce(new Promise<void>(() => {}));
    };
    const { log, listener } = start();
    await vi.advanceTimersByTimeAsync(LISTENER_CONNECT_TIMEOUT_MS - 1);
    expect(log.warn).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(log.warn).toHaveBeenCalledWith({
      access: { listener: "connect_failed", reason: `no answer within ${LISTENER_CONNECT_TIMEOUT_MS} ms` },
    });
    expect(clients[0]!.end).toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(clients).toHaveLength(2);
    expect(listener.isListening()).toBe(true);
  });

  it("gives up on a LISTEN that hangs after 2 seconds, then tries again", async () => {
    configure = (client) => {
      if (clients.length === 0) client.query.mockReturnValueOnce(new Promise(() => {}));
    };
    const { log, listener } = start();
    await vi.advanceTimersByTimeAsync(LISTENER_HEARTBEAT_TIMEOUT_MS);

    expect(listener.isListening()).toBe(false);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ access: expect.objectContaining({ listener: "connect_failed" }) }),
    );

    await vi.advanceTimersByTimeAsync(1_000);
    expect(listener.isListening()).toBe(true);
  });
});

describe("applying changes (AC-14, AC-23)", () => {
  async function listening() {
    const ctx = start();
    await settle();
    ctx.cache.bumpEpoch.mockClear();
    const streams = {
      u1OnA: await openStream(ctx.hub, "site-a", { userId: "u1", tenantId: "t1", sessionId: "s1" }),
      u1OnB: await openStream(ctx.hub, "site-b", { userId: "u1", tenantId: "t1", sessionId: "s1" }),
      u2OnC: await openStream(ctx.hub, "site-c", { userId: "u2", tenantId: "t2", sessionId: "s2" }),
    };
    const closed = () =>
      Object.entries(streams)
        .filter(([, stream]) => isClosed(stream))
        .map(([name]) => name);
    return { ...ctx, client: clients[0]!, closed };
  }

  it("moves a user's cache version on and closes their streams on the site the change names", async () => {
    const { client, cache, closed } = await listening();

    client.notify({ kind: "user", userId: "u1", tenantId: "t1", siteId: "site-b" });
    await settle();

    expect(cache.bumpVersion).toHaveBeenCalledWith("u1");
    expect(cache.bumpEpoch).not.toHaveBeenCalled();
    expect(closed()).toEqual(["u1OnB"]);
  });

  it("closes every stream of a user when the change names no site, as for a super admin flag", async () => {
    const { client, closed } = await listening();

    client.notify({ kind: "user", userId: "u1" });
    await settle();

    expect(closed()).toEqual(["u1OnA", "u1OnB"]);
  });

  it("starts a new epoch and closes the tenant's streams when a tenant is suspended", async () => {
    const { client, cache, closed } = await listening();

    client.notify({ kind: "tenant", tenantId: "t2" });
    await settle();

    expect(cache.bumpEpoch).toHaveBeenCalledTimes(1);
    expect(closed()).toEqual(["u2OnC"]);
  });

  it("starts a new epoch and closes the site's streams when a site is removed", async () => {
    const { client, cache, closed } = await listening();

    client.notify({ kind: "site", siteId: "site-a", tenantId: "t1" });
    await settle();

    expect(cache.bumpEpoch).toHaveBeenCalledTimes(1);
    expect(closed()).toEqual(["u1OnA"]);
  });

  // covers: AC-23
  it("closes a signed out session's streams and leaves the cache alone", async () => {
    const { client, cache, closed } = await listening();

    client.notify({ kind: "session", sessionId: "s1", userId: "u1" });
    await settle();

    expect(closed()).toEqual(["u1OnA", "u1OnB"]);
    expect(cache.bumpVersion).not.toHaveBeenCalled();
    expect(cache.bumpEpoch).not.toHaveBeenCalled();
  });

  it("ignores other channels, empty payloads, and payloads that are not JSON", async () => {
    const { client, cache, log, closed } = await listening();

    client.notify({ kind: "user", userId: "u1" }, "site_events");
    client.emit("notification", { channel: "access_changed", payload: undefined });
    client.notify("{not json");
    await settle();

    expect(closed()).toEqual([]);
    expect(cache.bumpVersion).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });

  it("logs a change it could not apply and keeps listening", async () => {
    const { client, cache, log, listener } = await listening();
    cache.bumpVersion.mockRejectedValueOnce(new Error("Command timed out"));

    client.notify({ kind: "user", userId: "u1" });
    await settle();

    expect(log.error).toHaveBeenCalledWith({
      access: { listener: "apply_failed", kind: "user", error: "Error: Command timed out" },
    });
    expect(listener.isListening()).toBe(true);
  });
});

describe("a dropped connection (AC-15)", () => {
  it("stops serving from the cache, then reconnects within a second with a new epoch, closing every stream", async () => {
    const { hub, cache, log, listener } = start();
    await settle();
    clients[0]!.emit("error", new Error("terminating connection due to administrator command"));

    expect(listener.isListening()).toBe(false);
    expect(cache.setListening).toHaveBeenLastCalledWith(false);
    expect(log.warn).toHaveBeenCalledWith({
      access: { listener: "dropped", reason: "terminating connection due to administrator command" },
    });

    const meanwhile = await openStream(hub, "site-a", { userId: "u1", tenantId: "t1", sessionId: "s1" });
    cache.bumpEpoch.mockClear();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(clients).toHaveLength(2);
    expect(cache.bumpEpoch).toHaveBeenCalledTimes(1);
    expect(isClosed(meanwhile)).toBe(true);
    expect(listener.isListening()).toBe(true);
  });

  it("checks the connection every 5 seconds and drops one that does not answer within 2 seconds", async () => {
    configure = (client) => {
      if (clients.length === 0) {
        client.query.mockImplementation((sql: string) =>
          sql === "SELECT 1" ? new Promise(() => {}) : Promise.resolve({ rows: [] }),
        );
      }
    };
    const { log, listener } = start();
    await settle();

    await vi.advanceTimersByTimeAsync(LISTENER_HEARTBEAT_INTERVAL_MS);
    expect(clients[0]!.query).toHaveBeenLastCalledWith("SELECT 1");
    await vi.advanceTimersByTimeAsync(LISTENER_HEARTBEAT_TIMEOUT_MS - 1);
    expect(listener.isListening()).toBe(true);

    await vi.advanceTimersByTimeAsync(1);
    expect(listener.isListening()).toBe(false);
    expect(log.warn).toHaveBeenCalledWith({ access: { listener: "dropped", reason: "no answer within 2000 ms" } });
  });

  it("keeps a connection whose heartbeat answers", async () => {
    const { listener } = start();
    await settle();

    await vi.advanceTimersByTimeAsync(LISTENER_HEARTBEAT_INTERVAL_MS * 3);

    expect(clients[0]!.query.mock.calls.filter(([sql]) => sql === "SELECT 1")).toHaveLength(3);
    expect(clients).toHaveLength(1);
    expect(listener.isListening()).toBe(true);
  });

  it("stops for good: no reconnect after stop, even when the old connection ends", async () => {
    const { cache, listener } = start();
    await settle();

    await listener.stop();
    clients[0]!.emit("end");
    await vi.advanceTimersByTimeAsync(10_000);

    expect(clients[0]!.end).toHaveBeenCalled();
    expect(cache.setListening).toHaveBeenLastCalledWith(false);
    expect(clients).toHaveLength(1);
    expect(listener.isListening()).toBe(false);
  });
});
