import { createAccessResolver } from "@site-saathi/api/access/resolver";
import { siteChannel } from "@site-saathi/api/lib/events";
import { sessionFor } from "@site-saathi/api/test/access-world";
import { IDS, memoryAccessWorld } from "@site-saathi/api/test/memory-access";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createSiteEventHub, type SiteEventHub } from "../events/hub";
import { fakeEventDatabase, FakeSubscriber, mount } from "../test/fakes";
import { createEventsRoutes } from "./events";

const auth = vi.hoisted(() => ({ api: { getSession: vi.fn() } }));
vi.mock("../services", () => ({ auth }));

// hono/bun reads the Bun global when imported, and these tests run on Node: stand in for the one
// helper the route uses, with hono's own logic.
vi.mock("hono/bun", () => ({
  getBunServer: (c: { env: Record<string, unknown> }) => ("server" in c.env ? c.env.server : c.env),
}));

const decoder = new TextDecoder();
const openStreams: { cancel(): Promise<void> }[] = [];

/** Reads an SSE response as text, one chunk at a time. */
function sse(response: Response) {
  const reader = response.body!.getReader();
  let seen = "";
  const stream = {
    async until(text: string) {
      while (!seen.includes(text)) {
        const { value, done } = await reader.read();
        if (done) throw new Error(`The stream ended before ${JSON.stringify(text)}; it sent ${JSON.stringify(seen)}`);
        seen += decoder.decode(value, { stream: true });
      }
      return seen;
    },
    async ended() {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return seen;
        seen += decoder.decode(value, { stream: true });
      }
    },
    cancel: () => reader.cancel().catch(() => {}),
  };
  openStreams.push(stream);
  return stream;
}

function setup(
  userId: string | null,
  expiresAt?: Date,
  { duringCheck }: { duringCheck?: (hub: SiteEventHub) => void } = {},
) {
  const world = memoryAccessWorld();
  // The resolver's client only records audit events here (spec 0006); the world is in memory.
  const { db, denials } = fakeEventDatabase();
  const subscriber = new FakeSubscriber();
  const hub = createSiteEventHub(subscriber.asValkey());
  // A change that commits while the access check reads the site.
  const source = duringCheck
    ? {
        ...world.source,
        site: async (siteId: string) => {
          const site = await world.source.site(siteId);
          duringCheck(hub);
          return site;
        },
      }
    : world.source;
  const resolver = createAccessResolver({ db, source });
  auth.api.getSession.mockResolvedValue(userId ? sessionFor(userId, expiresAt) : null);
  const bun = { timeout: vi.fn() };
  const { app, log } = mount("/events", createEventsRoutes(hub, resolver));
  const open = (siteId: string) => app.request(`/events/sites/${siteId}`, {}, { server: bun });
  return { world, hub, subscriber, log, bun, open, denials };
}

/** Opens a stream that passed its check and waits until the hub holds it. */
async function connected(ctx: ReturnType<typeof setup>, siteId: string) {
  const response = await ctx.open(siteId);
  expect(response.status).toBe(200);
  const stream = sse(response);
  const ready = await stream.until("\n\n");
  await vi.waitFor(() => expect(ctx.hub.clientCount()).toBe(1));
  return { response, stream, ready };
}

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(openStreams.splice(0).map((stream) => stream.cancel()));
});

describe("GET /events/sites/:siteId (AC-22)", () => {
  it("answers 401 without a session, before any stream opens", async () => {
    const { open, subscriber } = setup(null);

    const response = await open(IDS.siteA);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(subscriber.subscribe).not.toHaveBeenCalled();
  });

  it("answers 400 for a malformed site id", async () => {
    const { open } = setup(IDS.staffA);

    const response = await open("not-a-site");

    expect([response.status, await response.json()]).toEqual([400, { error: "invalid_site_id" }]);
  });

  // covers: AC-16
  it("answers 404 for an unknown or soft deleted site", async () => {
    const { open } = setup(IDS.admin1);

    for (const siteId of [IDS.unknown, IDS.siteGone]) {
      const response = await open(siteId);
      expect([response.status, await response.json()]).toEqual([404, { error: "not_found" }]);
    }
  });

  // covers: AC-1, AC-16
  it("refuses another site of the tenant and another tenant's site with 403 and the reason, logging ids only", async () => {
    const { open, log, subscriber, bun, denials } = setup(IDS.staffA);

    for (const siteId of [IDS.siteB, IDS.siteC]) {
      const response = await open(siteId);
      expect([response.status, await response.json()]).toEqual([
        403,
        { error: "forbidden", reason: "no_role_on_site" },
      ]);
    }
    const denied = (siteId: string, tenantId: string, outside: boolean) => ({
      access: {
        denied: { userId: IDS.staffA, siteId, tenantId, action: "map.view", outside, reason: "no_role_on_site" },
      },
    });
    expect(log.warn).toHaveBeenCalledWith("access denied", denied(IDS.siteB, IDS.t1, false));
    expect(log.warn).toHaveBeenCalledWith("access denied", denied(IDS.siteC, IDS.t2, true));
    // Spec 0006, AC-8: a sibling site keeps its builder; another builder's site is recorded with no
    // tenant or site, the probed site staying the entity.
    expect(denials).toEqual([
      [IDS.t1, IDS.siteB, "site", IDS.siteB, "map.view", "no_role_on_site", IDS.staffA, "request-test"],
      [null, null, "site", IDS.siteC, "map.view", "no_role_on_site", IDS.staffA, "request-test"],
    ]);
    expect(subscriber.subscribe).not.toHaveBeenCalled();
    expect(bun.timeout).not.toHaveBeenCalled();
  });

  // covers: AC-13
  it("refuses staff of a suspended tenant with tenant_suspended", async () => {
    const ctx = setup(IDS.staffA);
    ctx.world.tenants[IDS.t1]!.status = "suspended";

    const response = await ctx.open(IDS.siteA);

    expect([response.status, await response.json()]).toEqual([403, { error: "forbidden", reason: "tenant_suspended" }]);
  });

  it("opens with a ready event naming the site, a reconnect delay of 1 to 5 seconds, and Bun's idle timeout off", async () => {
    const ctx = setup(IDS.staffA);

    const { response, ready } = await connected(ctx, IDS.siteA);

    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(ready).toContain("event: ready");
    expect(ready).toContain(`data: {"siteId":"${IDS.siteA}"}`);
    const retry = Number(/retry: (\d+)/.exec(ready)?.[1]);
    expect(retry).toBeGreaterThanOrEqual(1000);
    expect(retry).toBeLessThanOrEqual(5000);
    expect(ctx.bun.timeout).toHaveBeenCalledWith(expect.any(Request), 0);
    expect(ctx.subscriber.channels).toEqual(new Set([siteChannel(IDS.siteA)]));
  });

  it("forwards the site's published events to the stream", async () => {
    const ctx = setup(IDS.staffA);
    const { stream } = await connected(ctx, IDS.siteA);

    ctx.subscriber.emit("message", siteChannel(IDS.siteA), '{"type":"plot.status","plotId":"p1"}');

    await expect(stream.until('data: {"type":"plot.status","plotId":"p1"}')).resolves.toBeTruthy();
  });

  // covers: AC-12
  it("marks the wide event with ids only when the super admin opens a stream outside their memberships", async () => {
    const ctx = setup(IDS.superAdmin);

    await connected(ctx, IDS.siteC);

    expect(ctx.log.set).toHaveBeenCalledWith({
      access: { superAdmin: { userId: IDS.superAdmin, tenantId: IDS.t2, siteId: IDS.siteC, action: "map.view" } },
    });
  });
});

describe("closing a stream (AC-14, AC-23)", () => {
  // covers: AC-14
  it("ends the stream and leaves the site's channel when the user's access changes", async () => {
    const ctx = setup(IDS.staffA);
    const { stream } = await connected(ctx, IDS.siteA);

    expect(ctx.hub.closeUser(IDS.staffA, IDS.siteA)).toBe(1);

    await stream.ended();
    await vi.waitFor(() => expect(ctx.hub.clientCount()).toBe(0));
    expect(ctx.subscriber.channels.size).toBe(0);
  });

  // covers: AC-23
  it("ends the stream when its session signs out", async () => {
    const ctx = setup(IDS.staffA);
    const { stream } = await connected(ctx, IDS.siteA);

    expect(ctx.hub.closeSession(`session-${IDS.staffA}`)).toBe(1);

    await stream.ended();
  });

  // covers: AC-23
  it("ends the stream when the session expires, and not before", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-10-25T10:00:00Z"));
    const ctx = setup(IDS.staffA, new Date("2026-10-25T10:01:00Z"));
    const { stream } = await connected(ctx, IDS.siteA);

    await vi.advanceTimersByTimeAsync(59_000);
    expect(ctx.hub.clientCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(1_000);
    await stream.ended();
    await vi.waitFor(() => expect(ctx.hub.clientCount()).toBe(0));
  });

  // covers: AC-14
  it("refuses a stream whose user loses access while it is being checked, and never joins the channel", async () => {
    const ctx = setup(IDS.staffA, undefined, { duringCheck: (hub) => hub.closeUser(IDS.staffA, IDS.siteA) });

    const response = await ctx.open(IDS.siteA);
    expect(response.status).toBe(200);
    const sent = await sse(response).ended();

    expect(sent).toMatch(/^event: ready\n/);
    expect(ctx.hub.clientCount()).toBe(0);
    expect(ctx.subscriber.subscribe).not.toHaveBeenCalled();
  });

  // covers: AC-13
  it("refuses a stream whose tenant is suspended while it is being checked", async () => {
    const ctx = setup(IDS.staffA, undefined, { duringCheck: (hub) => hub.closeTenant(IDS.t1) });

    await sse(await ctx.open(IDS.siteA)).ended();

    expect(ctx.hub.clientCount()).toBe(0);
  });

  // covers: AC-23
  it("refuses a stream whose session signs out while the session is read", async () => {
    const ctx = setup(IDS.staffA);
    const session = sessionFor(IDS.staffA);
    auth.api.getSession.mockImplementationOnce(async () => {
      ctx.hub.closeSession(session.session.id);
      return session;
    });

    await sse(await ctx.open(IDS.siteA)).ended();

    expect(ctx.hub.clientCount()).toBe(0);
  });

  it("opens normally when a change since the check named someone else", async () => {
    const ctx = setup(IDS.staffA, undefined, { duringCheck: (hub) => hub.closeUser(IDS.admin1) });

    await connected(ctx, IDS.siteA);
  });

  it("leaves the hub when the browser disconnects", async () => {
    const ctx = setup(IDS.staffA);
    const { stream } = await connected(ctx, IDS.siteA);

    await stream.cancel();

    await vi.waitFor(() => expect(ctx.hub.clientCount()).toBe(0));
    expect(ctx.subscriber.channels.size).toBe(0);
  });
});
