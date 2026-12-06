import type { Valkey } from "./valkey";

/** One plot status change (spec 0005). */
export type PlotStatusEvent = {
  type: "plot.status";
  siteId: string;
  plotId: string;
  status: string;
  statusVersion: number;
  at: string;
};

/** A map version was published: screens refetch the plot list, the snapshot, and the map (spec 0007). */
export type MapPublishedEvent = {
  type: "map.published";
  siteId: string;
  layoutMapId: string;
  version: number;
  at: string;
};

/**
 * The draft's background is saved and detection started (spec 0008), its preparation finished or failed,
 * its lock moved, or it was discarded (spec 0007).
 */
export type MapDraftChangedEvent = {
  type: "map.draft_changed";
  siteId: string;
  layoutMapId: string;
  change: "detecting" | "prepared" | "prep_failed" | "lock" | "discarded";
  at: string;
};

/**
 * A builder admin turned the plan drawing on or off for customers and brokers (spec 0009, AC-15): open
 * maps refetch the published map, which says again whether each caller may see the drawing.
 */
export type SiteShowPlanChangedEvent = {
  type: "site.show_plan_changed";
  siteId: string;
  at: string;
};

/**
 * The site's prices changed (spec 0010, AC-7). `in_force`: a version was published now or a scheduled one
 * took effect, so Plots, the counter, and the Prices page refetch. `versions`: a draft, a scheduled
 * version, or a withdrawal changed, so only Prices pages refetch. A refresh hint only: every booking
 * prices again on the server.
 */
export type PricesChangedEvent = {
  type: "prices.changed";
  siteId: string;
  priceListId: string;
  scope: "in_force" | "versions";
  at: string;
};

/**
 * The site's status moved (spec 0012, AC-17): an admin's move, or the first map publish. Open profiles,
 * dashboards, and shells read the site again. The automatic return to Launched publishes nothing itself: it
 * rides on the freed plot's `plot.status`.
 */
export type SiteStatusChangedEvent = {
  type: "site.status_changed";
  siteId: string;
  status: string;
  at: string;
};

/**
 * A reserved plot request was sent, decided, withdrawn, or closed (spec 0014, AC-21). The site id only, so it reaches
 * every viewer of the site, buyers included, like `plot.status`: Requests, the nav count, and the plot panel refetch,
 * and each refetch shows only what that caller may see.
 */
export type RequestsChangedEvent = {
  type: "requests.changed";
  siteId: string;
  at: string;
};

/**
 * A broker allocation was added, changed, or ended (spec 0015, AC-17): Allocate, Remove, or the minute sweep. The site
 * id only: every open screen refetches its allocations (Yours marks, panels, the Broker filter, the counter's Broker
 * field), and each refetch shows only what that caller may see.
 */
export type AllocationsChangedEvent = {
  type: "allocations.changed";
  siteId: string;
  at: string;
};

/**
 * A hold's deadline, token, or refund changed, or it ended without a booking (spec 0016, AC-15): a token, an
 * extension, a refund, a release, or an expiry. The site id only, like `requests.changed`: the counter queue, the hold
 * view, Refunds due, the buyer's banner, and Held by me refetch, and each refetch shows only what that caller may see.
 * Deadlines and tokens never ride on an event (AC-13).
 */
export type HoldsChangedEvent = {
  type: "holds.changed";
  siteId: string;
  at: string;
};

/** A site's launch was saved, published, or cancelled (spec 0018): the Launch screen and My registration refetch. */
export type LaunchChangedEvent = {
  type: "launch.changed";
  siteId: string;
  launchId: string;
  at: string;
};

/**
 * A registration was made, a fee taken on it, or its pass reissued (spec 0018, AC-9, AC-15): the registrations list
 * refetches, and the customer whose registration it is refetches theirs. Ids only, never the pass code.
 */
export type RegistrationsChangedEvent = {
  type: "registrations.changed";
  siteId: string;
  launchId: string;
  registrationId: string;
  at: string;
};

/** One change on a site, fanned out to every open screen through Valkey pub/sub. Ids only, never names. */
export type SiteEvent =
  | PlotStatusEvent
  | MapPublishedEvent
  | MapDraftChangedEvent
  | SiteShowPlanChangedEvent
  | PricesChangedEvent
  | SiteStatusChangedEvent
  | RequestsChangedEvent
  | AllocationsChangedEvent
  | HoldsChangedEvent
  | LaunchChangedEvent
  | RegistrationsChangedEvent;

export function isPlotStatusEvent(event: SiteEvent): event is PlotStatusEvent {
  return event.type === "plot.status";
}

export const SITE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function siteChannel(siteId: string) {
  return `site:${siteId}:events`;
}

const SITE_CHANNEL_PATTERN = /^site:([A-Za-z0-9_-]{1,64}):events$/;

export function siteIdFromChannel(channel: string) {
  return SITE_CHANNEL_PATTERN.exec(channel)?.[1] ?? null;
}

/**
 * Publish after the transaction commits, and only for rows the conditional
 * statement actually returned, so a lost race or a duplicate run sends nothing.
 */
export async function publishSiteEvent(publisher: Valkey, event: SiteEvent) {
  await publisher.publish(siteChannel(event.siteId), JSON.stringify(event));
}
