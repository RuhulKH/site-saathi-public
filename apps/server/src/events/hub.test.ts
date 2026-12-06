import { siteChannel } from "@site-saathi/api/lib/events";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FakeSubscriber } from "../test/fakes";
import { createSiteEventHub, RECENT_CLOSE_MS, type HubSubscriber, type SiteEventHub } from "./hub";

function setup() {
  const subscriber = new FakeSubscriber();
  const hub = createSiteEventHub(subscriber.asValkey());
  return { subscriber, hub };
}

function client(fields: Partial<Omit<HubSubscriber, "send" | "close">> = {}) {
  return {
    send: vi.fn(),
    close: vi.fn(),
    userId: "user-1",
    tenantId: "tenant-1",
    sessionId: "session-1",
    ...fields,
  } satisfies HubSubscriber;
}

/** Adds a client whose check starts now, and returns its removal function. */
async function added(hub: SiteEventHub, siteId: string, stream: HubSubscriber) {
  const result = await hub.add(siteId, stream, hub.mark());
  if (result.outcome !== "added") throw new Error("expected the hub to add the stream");
  return result.remove;
}

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the site event hub", () => {
  it("subscribes to a site's channel on its first client and leaves it after the last", async () => {
    const { hub, subscriber } = setup();

    const removeFirst = await added(hub, "site-a", client());
    const removeSecond = await added(hub, "site-a", client({ userId: "user-2" }));
    expect(subscriber.subscribe).toHaveBeenCalledTimes(1);
    expect(subscriber.channels).toEqual(new Set([siteChannel("site-a")]));

    await removeFirst();
    expect(subscriber.unsubscribe).not.toHaveBeenCalled();
    await removeSecond();
    expect(subscriber.channels.size).toBe(0);
    expect(hub.clientCount()).toBe(0);
  });

  it("sends a published event only to the clients of that site", async () => {
    const { hub, subscriber } = setup();
    const onA = client();
    const onB = client();
    await added(hub, "site-a", onA);
    await added(hub, "site-b", onB);

    subscriber.emit("message", siteChannel("site-a"), '{"type":"plot.status"}');

    expect(onA.send).toHaveBeenCalledWith({ data: '{"type":"plot.status"}' });
    expect(onB.send).not.toHaveBeenCalled();
  });

  it("ignores a message on a channel that names no site", async () => {
    const { hub, subscriber } = setup();
    const onA = client();
    await added(hub, "site-a", onA);

    subscriber.emit("message", "access:epoch", "1");

    expect(onA.send).not.toHaveBeenCalled();
  });

  it("asks every client to resync when the connection comes back, but not on the first connect", async () => {
    const { hub, subscriber } = setup();
    const onA = client();
    await added(hub, "site-a", onA);

    subscriber.emit("ready");
    expect(onA.send).not.toHaveBeenCalled();
    subscriber.emit("ready");
    expect(onA.send).toHaveBeenCalledWith({ event: "resync", data: "{}" });
  });

  it("forgets a site whose subscribe failed, so the next client tries again", async () => {
    const { hub, subscriber } = setup();
    subscriber.subscribe.mockRejectedValueOnce(new Error("Connection is closed."));

    await expect(hub.add("site-a", client(), hub.mark())).rejects.toThrow("Connection is closed.");
    expect(hub.clientCount()).toBe(0);

    await added(hub, "site-a", client());
    expect(subscriber.subscribe).toHaveBeenCalledTimes(2);
    expect(hub.clientCount()).toBe(1);
  });
});

describe("closing streams whose access changed (AC-14, AC-23)", () => {
  async function crowd() {
    const ctx = setup();
    const streams = {
      userOnA: client({ userId: "u1", tenantId: "t1", sessionId: "s1" }),
      userOnB: client({ userId: "u1", tenantId: "t1", sessionId: "s1" }),
      userOnC: client({ userId: "u1", tenantId: "t2", sessionId: "s2" }),
      otherOnA: client({ userId: "u2", tenantId: "t1", sessionId: "s3" }),
    };
    await added(ctx.hub, "site-a", streams.userOnA);
    await added(ctx.hub, "site-b", streams.userOnB);
    await added(ctx.hub, "site-c", streams.userOnC);
    await added(ctx.hub, "site-a", streams.otherOnA);
    const closed = () =>
      Object.entries(streams)
        .filter(([, stream]) => stream.close.mock.calls.length > 0)
        .map(([name]) => name);
    return { ...ctx, closed };
  }

  it("closes every stream of a user, or only one site's when the change names it", async () => {
    const all = await crowd();
    expect(all.hub.closeUser("u1")).toBe(3);
    expect(all.closed()).toEqual(["userOnA", "userOnB", "userOnC"]);

    const one = await crowd();
    expect(one.hub.closeUser("u1", "site-b")).toBe(1);
    expect(one.closed()).toEqual(["userOnB"]);
  });

  it("closes every stream on a removed site", async () => {
    const { hub, closed } = await crowd();
    expect(hub.closeSite("site-a")).toBe(2);
    expect(closed()).toEqual(["userOnA", "otherOnA"]);
  });

  it("closes every stream in a suspended tenant", async () => {
    const { hub, closed } = await crowd();
    expect(hub.closeTenant("t2")).toBe(1);
    expect(closed()).toEqual(["userOnC"]);
  });

  // covers: AC-23
  it("closes only the streams of a session that signed out", async () => {
    const { hub, closed } = await crowd();
    expect(hub.closeSession("s1")).toBe(2);
    expect(closed()).toEqual(["userOnA", "userOnB"]);
  });

  it("closes everything after a reconnect, when changes may have been missed", async () => {
    const { hub, closed } = await crowd();
    expect(hub.closeAll()).toBe(4);
    expect(closed()).toHaveLength(4);
  });

  it("closes every picked stream even when each removes itself as it closes", async () => {
    const { hub } = setup();
    const streams = [client(), client(), client()];
    for (const stream of streams) {
      const remove = await added(hub, "site-a", stream);
      stream.close.mockImplementation(() => void remove());
    }

    expect(hub.closeUser("user-1")).toBe(3);
    expect(streams.every((stream) => stream.close.mock.calls.length === 1)).toBe(true);
    expect(hub.clientCount()).toBe(0);
  });
});

describe("a stream that registers after a close (AC-14, AC-23)", () => {
  const user = { userId: "u1", tenantId: "t1", sessionId: "s1" };

  // covers: AC-14, AC-23
  it.each([
    ["the user's access changed", (hub: SiteEventHub) => hub.closeUser("u1")],
    ["the user's access on this site changed", (hub: SiteEventHub) => hub.closeUser("u1", "site-a")],
    ["the session signed out", (hub: SiteEventHub) => hub.closeSession("s1")],
    ["the tenant was suspended", (hub: SiteEventHub) => hub.closeTenant("t1")],
    ["the site was removed", (hub: SiteEventHub) => hub.closeSite("site-a")],
    ["the listener reconnected", (hub: SiteEventHub) => hub.closeAll()],
  ])("refuses a stream checked before %s, and never subscribes for it", async (_change, close) => {
    const { hub, subscriber } = setup();
    const mark = hub.mark();
    close(hub);

    await expect(hub.add("site-a", client(user), mark)).resolves.toEqual({ outcome: "closed" });
    expect(hub.clientCount()).toBe(0);
    expect(subscriber.subscribe).not.toHaveBeenCalled();
  });

  it.each([
    ["another user", (hub: SiteEventHub) => hub.closeUser("u2")],
    ["the same user on another site", (hub: SiteEventHub) => hub.closeUser("u1", "site-b")],
    ["another session", (hub: SiteEventHub) => hub.closeSession("s2")],
    ["another tenant", (hub: SiteEventHub) => hub.closeTenant("t2")],
    ["another site", (hub: SiteEventHub) => hub.closeSite("site-b")],
  ])("adds a stream when the close since its check named %s", async (_who, close) => {
    const { hub } = setup();
    const mark = hub.mark();
    close(hub);

    await expect(hub.add("site-a", client(user), mark)).resolves.toMatchObject({ outcome: "added" });
    expect(hub.clientCount()).toBe(1);
  });

  it("adds a stream whose check began after the close", async () => {
    const { hub } = setup();
    hub.closeUser("u1");

    await expect(hub.add("site-a", client(user), hub.mark())).resolves.toMatchObject({ outcome: "added" });
  });

  // covers: AC-14
  it("holds a stream from the moment it is added, so a close during the site's subscribe still ends it", async () => {
    const { hub, subscriber } = setup();
    const subscribed = deferred<number>();
    subscriber.subscribe.mockReturnValueOnce(subscribed.promise);
    const stream = client(user);

    const adding = hub.add("site-a", stream, hub.mark());
    expect(hub.clientCount()).toBe(1);
    expect(hub.closeUser("u1")).toBe(1);
    expect(stream.close).toHaveBeenCalledTimes(1);

    subscribed.resolve(1);
    await expect(adding).resolves.toMatchObject({ outcome: "added" });
  });

  it("has every client that joins during a site's subscribe wait for it, and drops them all when it fails", async () => {
    const { hub, subscriber } = setup();
    const subscribed = deferred<number>();
    subscriber.subscribe.mockReturnValueOnce(subscribed.promise);

    const first = hub.add("site-a", client(user), hub.mark());
    const second = hub.add("site-a", client({ ...user, userId: "u2" }), hub.mark());
    expect(subscriber.subscribe).toHaveBeenCalledTimes(1);
    subscribed.reject(new Error("Connection is closed."));

    await expect(first).rejects.toThrow("Connection is closed.");
    await expect(second).rejects.toThrow("Connection is closed.");
    expect(hub.clientCount()).toBe(0);
  });

  it("forgets a close after a minute, and then refuses a check older than that, since it can no longer tell", async () => {
    vi.useFakeTimers();
    const { hub } = setup();
    const stale = hub.mark();
    hub.closeUser("u2");
    const fresh = hub.mark();

    vi.advanceTimersByTime(RECENT_CLOSE_MS);
    hub.closeUser("u3");

    await expect(hub.add("site-a", client(user), stale)).resolves.toEqual({ outcome: "closed" });
    await expect(hub.add("site-a", client(user), fresh)).resolves.toMatchObject({ outcome: "added" });
  });
});
