import { siteChannel, siteIdFromChannel } from "@site-saathi/api/lib/events";
import type { Valkey } from "@site-saathi/api/lib/valkey";

/**
 * How long the hub remembers a close. A stream whose access check began before a close that names
 * it is refused when it registers; a check older than this is refused too, since the hub can no
 * longer tell. Checks take milliseconds, so only a stalled request ever meets the limit.
 */
export const RECENT_CLOSE_MS = 60_000;

export type HubMessage = {
  /** SSE event name; site events use the default `message` event. */
  event?: string;
  data: string;
};

/** One open stream: how to write to it, how to end it, and whose it is (spec 0004). */
export type HubSubscriber = {
  send: (message: HubMessage) => void;
  /** Ends the stream with no `resync`; the browser reconnects and is checked again. */
  close: () => void;
  userId: string;
  tenantId: string;
  sessionId: string;
};

/** A point before an access check, from `mark()`: closes after it can refuse the stream. */
export type CloseMark = number;

export type HubAddResult =
  | { outcome: "added"; remove: () => Promise<void> }
  /** A close since the mark names this stream: its check may be stale, so the browser must reconnect. */
  | { outcome: "closed" };

type ClosePick = (client: HubSubscriber, siteId: string) => boolean;

type RecentClose = { seq: number; at: number; pick: ClosePick };

/**
 * One dedicated subscriber connection per server replica. It subscribes to a site's channel on
 * that site's first client and unsubscribes on the last. When the connection comes back after a
 * Valkey blip, every client gets a `resync` event. The close methods end streams whose access changed,
 * and are remembered for a minute, so a stream checked before a close cannot register after it.
 */
export function createSiteEventHub(subscriber: Valkey) {
  const subscribers = new Map<string, Set<HubSubscriber>>();
  // A site's SUBSCRIBE while it is in flight, so every client that joins meanwhile waits for it.
  const subscribing = new Map<string, Promise<unknown>>();
  let connectedBefore = false;
  let closeSeq = 0;
  let recentCloses: RecentClose[] = [];
  // Every close up to this one has been forgotten.
  let forgottenThrough = 0;

  function broadcast(set: Iterable<HubSubscriber>, message: HubMessage) {
    for (const client of set) client.send(message);
  }

  /** Closes every stream the filter picks and remembers the close; each stream removes itself as its callback ends. */
  function closeWhere(pick: ClosePick) {
    const now = Date.now();
    const forgotten = recentCloses.filter((close) => now - close.at >= RECENT_CLOSE_MS);
    if (forgotten.length > 0) {
      forgottenThrough = Math.max(forgottenThrough, ...forgotten.map((close) => close.seq));
    }
    closeSeq += 1;
    recentCloses = [
      ...recentCloses.filter((close) => now - close.at < RECENT_CLOSE_MS),
      { seq: closeSeq, at: now, pick },
    ];

    const closing: HubSubscriber[] = [];
    for (const [siteId, set] of subscribers) {
      for (const client of set) if (pick(client, siteId)) closing.push(client);
    }
    for (const client of closing) client.close();
    return closing.length;
  }

  function closedSince(mark: CloseMark, client: HubSubscriber, siteId: string) {
    if (mark < forgottenThrough) return true;
    return recentCloses.some((close) => close.seq > mark && close.pick(client, siteId));
  }

  /** Drops a client; the site's channel is left once its last client goes. */
  function forget(siteId: string, client: HubSubscriber) {
    const current = subscribers.get(siteId);
    if (!current?.delete(client) || current.size > 0) return false;
    subscribers.delete(siteId);
    return true;
  }

  subscriber.on("message", (channel: string, message: string) => {
    const siteId = siteIdFromChannel(channel);
    const set = siteId ? subscribers.get(siteId) : undefined;
    if (set) broadcast(set, { data: message });
  });

  subscriber.on("ready", () => {
    if (connectedBefore) {
      for (const set of subscribers.values()) broadcast(set, { event: "resync", data: "{}" });
    }
    connectedBefore = true;
  });

  return {
    /** Marks the start of an access check; pass it to `add` once the check passes. */
    mark(): CloseMark {
      return closeSeq;
    },

    /**
     * Adds a client for a site, unless a close since `mark` names it. The client is registered at
     * once, before the site's SUBSCRIBE, so a close that lands while the stream opens still reaches it.
     */
    async add(siteId: string, client: HubSubscriber, mark: CloseMark): Promise<HubAddResult> {
      if (closedSince(mark, client, siteId)) return { outcome: "closed" };

      let set = subscribers.get(siteId);
      if (!set) {
        set = new Set();
        subscribers.set(siteId, set);
        subscribing.set(
          siteId,
          subscriber.subscribe(siteChannel(siteId)).finally(() => subscribing.delete(siteId)),
        );
      }
      set.add(client);

      try {
        await subscribing.get(siteId);
      } catch (error) {
        forget(siteId, client);
        throw error;
      }

      return {
        outcome: "added",
        remove: async () => {
          if (forget(siteId, client)) await subscriber.unsubscribe(siteChannel(siteId));
        },
      };
    },

    /** A user's memberships or super admin flag changed: their streams (on one site, when given). */
    closeUser(userId: string, siteId?: string) {
      return closeWhere((client, clientSite) => client.userId === userId && (!siteId || clientSite === siteId));
    },

    /** A site was soft deleted, restored, or deleted. */
    closeSite(siteId: string) {
      return closeWhere((_client, clientSite) => clientSite === siteId);
    },

    /** A tenant was suspended or reactivated. */
    closeTenant(tenantId: string) {
      return closeWhere((client) => client.tenantId === tenantId);
    },

    /** A session ended (sign out). */
    closeSession(sessionId: string) {
      return closeWhere((client) => client.sessionId === sessionId);
    },

    /** The change listener or the cache reconnected: changes may have been missed. */
    closeAll() {
      return closeWhere(() => true);
    },

    clientCount() {
      let total = 0;
      for (const set of subscribers.values()) total += set.size;
      return total;
    },
  };
}

export type SiteEventHub = ReturnType<typeof createSiteEventHub>;
