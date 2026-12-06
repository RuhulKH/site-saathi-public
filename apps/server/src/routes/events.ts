import type { AccessResolver } from "@site-saathi/api/access/resolver";
import { log } from "evlog";
import { Hono } from "hono";
import { getBunServer } from "hono/bun";
import { createMiddleware } from "hono/factory";
import { streamSSE } from "hono/streaming";

import { checkAccess, noteSuperAdmin, UUID_PATTERN } from "../access/http";
import type { HubMessage, SiteEventHub } from "../events/hub";
import { requireSession } from "../middleware/session";
import type { AppEnv } from "../types";

const HEARTBEAT_MS = 15_000;

/** setTimeout's ceiling; a later session expiry closes at this point and the browser reconnects. */
const MAX_TIMER_MS = 2_147_483_647;

/** A random `retry:` between 1 and 5 seconds, so browsers do not all reconnect in the same instant. */
function reconnectDelayMs() {
  return 1000 + Math.floor(Math.random() * 4001);
}

type BunServerLike = {
  timeout(request: Request, seconds: number): void;
};

export function createEventsRoutes(hub: SiteEventHub, resolver: AccessResolver) {
  const routes = new Hono<AppEnv>();

  // Taken before the session is read, so a sign out, a role change, a suspension, or a site change
  // that lands at any point while this stream is checked and opened still refuses it (AC-14, AC-23).
  const markCloses = createMiddleware<AppEnv>(async (c, next) => {
    c.set("closeMark", hub.mark());
    await next();
  });

  // AC-22: map.view on the site, checked before any stream opens.
  routes.get("/sites/:siteId", markCloses, requireSession, async (c) => {
    const siteId = c.req.param("siteId");
    if (!UUID_PATTERN.test(siteId)) {
      return c.json({ error: "invalid_site_id" }, 400);
    }
    const checked = await checkAccess(c, resolver, () => resolver.site(c.get("session"), siteId, "map.view"));
    if (!checked.ok) return checked.response;
    const { access } = checked;
    await noteSuperAdmin(c, resolver, access);

    // The one allowed Bun only call: turn off Bun's 10 second idle timeout for this stream.
    getBunServer<BunServerLike>(c)?.timeout(c.req.raw, 0);

    const mark = c.get("closeMark");
    if (mark === undefined) throw new Error("markCloses must run before the events route");
    return streamSSE(c, async (stream) => {
      // Ends on a browser disconnect, on a hub close (access changed, sign out), or at session expiry.
      let close = () => {};
      const closed = new Promise<void>((resolve) => {
        close = resolve;
        stream.onAbort(resolve);
      });

      // Writes go through one chain so events and heartbeats never interleave.
      let tail = Promise.resolve();
      const enqueue = (write: () => Promise<unknown>) => {
        tail = tail.then(write).then(
          () => {},
          () => {},
        );
      };
      const send = (message: HubMessage) => enqueue(() => stream.writeSSE(message));

      // Queued first and not awaited: the hub registers the stream before anything waits on the network.
      enqueue(() =>
        stream.writeSSE({
          event: "ready",
          data: JSON.stringify({ siteId }),
          retry: reconnectDelayMs(),
        }),
      );
      const added = await hub.add(
        siteId,
        { send, close, userId: access.userId, tenantId: access.tenantId, sessionId: access.sessionId },
        mark,
      );
      if (added.outcome === "closed") {
        // Access changed since the check: end now, and the browser reconnects and is checked again.
        await tail;
        return;
      }

      const heartbeat = setInterval(() => enqueue(() => stream.write(": heartbeat\n\n")), HEARTBEAT_MS);
      const expiry = setTimeout(
        close,
        Math.min(Math.max(access.sessionExpiresAt.getTime() - Date.now(), 0), MAX_TIMER_MS),
      );

      await closed;
      clearInterval(heartbeat);
      clearTimeout(expiry);
      await added.remove().catch((error: unknown) => {
        log.warn({
          message: "leaving a site channel failed",
          events: { siteId, error: error instanceof Error ? error.message : String(error) },
        });
      });
    });
  });

  return routes;
}
