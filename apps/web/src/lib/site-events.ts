"use client";

import type { SiteEvent } from "@site-saathi/api/lib/events";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent } from "react";

const SAFETY_REFETCH_MS = 30_000;

/** After a stream stops for good, a new one opens after this pause, doubling each time up to the cap. */
export const REOPEN_DELAY_MS = 2_000;
export const REOPEN_DELAY_MAX_MS = 30_000;

/** The stream's answers that mean access is gone: signed out, refused, or the site no longer exists. */
const ACCESS_GONE = new Set([401, 403, 404]);

/**
 * Asks the stream route once for its answer, which `EventSource` hides. Only the status is read; a
 * 200 stream is dropped at once. No answer at all is server trouble, not a refusal.
 */
async function accessGone(url: string) {
  const controller = new AbortController();
  try {
    const response = await fetch(url, { signal: controller.signal });
    return ACCESS_GONE.has(response.status);
  } catch {
    return false;
  } finally {
    controller.abort();
  }
}

type SiteEventHandlers = {
  /** A status change; apply it only when its `statusVersion` is newer than the cached one. */
  onEvent: (event: SiteEvent) => void;
  /**
   * Refetch the status snapshot. Called on every connect and reconnect, on `resync`,
   * and every 30 seconds while the screen is visible (a lost event's safety net).
   */
  onSync: () => void;
};

/**
 * Subscribes to a site's live stream (`GET /events/sites/:siteId`) on the app origin. The server
 * closes the stream when the user's access changes; the browser reconnects and is checked again.
 */
export function useSiteEvents(siteId: string | null, handlers: SiteEventHandlers) {
  const router = useRouter();
  const onEvent = useEffectEvent(handlers.onEvent);
  const onSync = useEffectEvent(handlers.onSync);
  // Load access again on the server, so the site layout shows the forbidden, suspended, or not found
  // screen when access is gone (AC-14, AC-22); that screen unmounts this hook.
  const onClosed = useEffectEvent(() => router.refresh());

  useEffect(() => {
    if (!siteId) return;
    const url = `/events/sites/${encodeURIComponent(siteId)}`;
    let source: EventSource | null = null;
    let reopen: ReturnType<typeof setTimeout> | undefined;
    let delay = REOPEN_DELAY_MS;
    let stopped = false;

    const open = () => {
      const next = new EventSource(url);
      source = next;
      // The server sends `ready` first on every connection, so this also covers reconnects.
      next.addEventListener("ready", () => {
        delay = REOPEN_DELAY_MS;
        onSync();
      });
      next.addEventListener("resync", () => onSync());
      next.addEventListener("message", (message) => {
        onEvent(JSON.parse(message.data) as SiteEvent);
      });
      next.addEventListener("error", () => {
        if (next.readyState !== EventSource.CLOSED) return;
        // EventSource stops for good on any answer but a 200 and does not say which. Only a 401, 403,
        // or 404 means access is gone (spec 0004), so only then load access again. On a 502 or 503
        // while the server restarts, the site layout cannot load either, and the error page would
        // replace the screen. While the screen stays up, a new stream opens after a pause that grows
        // on each failure.
        void accessGone(url).then((gone) => {
          if (gone && !stopped) onClosed();
        });
        reopen = setTimeout(open, delay);
        delay = Math.min(delay * 2, REOPEN_DELAY_MAX_MS);
      });
    };
    open();

    const timer = setInterval(() => {
      if (document.visibilityState === "visible") onSync();
    }, SAFETY_REFETCH_MS);

    return () => {
      stopped = true;
      clearInterval(timer);
      clearTimeout(reopen);
      source?.close();
    };
  }, [siteId]);
}
