import type { SiteEvent } from "../lib/events";
import { liveKeys, type SiteLive } from "../lib/live";

/**
 * A SiteLive held in memory: what was published, the cached snapshots, and the rate limit counts.
 * Tests read `published` to check the events a call sent after commit.
 */
export function memoryLive() {
  const published: SiteEvent[] = [];
  const snapshots = new Map<string, string>();
  const counts = new Map<string, number>();
  const maps = new Map<string, string>();
  /** Spec 0017: the KYC views marked as recorded (the dedupe keys), as `user:record:type`. */
  const viewed = new Set<string>();

  const live: SiteLive = {
    async readSnapshot(siteId) {
      return snapshots.get(siteId) ?? null;
    },
    async writeSnapshot(siteId, value) {
      snapshots.set(siteId, value);
    },
    async publishAfterCommit(siteId, events) {
      snapshots.delete(siteId);
      published.push(...events);
    },
    async countHoldAction(userId, limit) {
      const count = (counts.get(userId) ?? 0) + 1;
      counts.set(userId, count);
      return count <= limit;
    },
    async countKycAction(userId, limit) {
      const key = `kyc:${userId}`;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return count <= limit;
    },
    async countLaunchPageRead(ip, limit) {
      const key = `launchpage:${ip}`;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return count <= limit;
    },
    async countRegisterAction(userId, limit) {
      const key = `register:${userId}`;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return count <= limit;
    },
    async kycViewedRecently(view) {
      return viewed.has(liveKeys.kycViewed(view));
    },
    async markKycViewed(view) {
      viewed.add(liveKeys.kycViewed(view));
    },
    async countKycView(userId) {
      const key = `kycviews:${userId}`;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return count;
    },
    async readPublishedMap(layoutMapId) {
      return maps.get(layoutMapId) ?? null;
    },
    async writePublishedMap(layoutMapId, value) {
      maps.set(layoutMapId, value);
    },
  };

  return { live, published, snapshots, counts, maps, viewed };
}
