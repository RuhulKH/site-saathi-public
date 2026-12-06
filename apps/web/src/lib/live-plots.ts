"use client";

import type { SiteEvent } from "@site-saathi/api/lib/events";
import type { AppRouter } from "@site-saathi/api/routers/index";
import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

import { useTRPC } from "@/utils/trpc";

import { useSiteEvents } from "./site-events";

/** The counter queue and the dashboard list refetch at most this often per screen (spec 0005, AC-10). */
export const LIST_REFETCH_THROTTLE_MS = 500;

export type StatusSnapshot = inferRouterOutputs<AppRouter>["plots"]["statusSnapshot"];

type PlotState = StatusSnapshot["plots"][number];

/**
 * A fresh snapshot merged into what the screen already has: the snapshot decides which plots exist,
 * and for each plot the higher `statusVersion` wins, so a snapshot read just before an event never
 * undoes it.
 */
export function mergeSnapshot(previous: StatusSnapshot | undefined, next: StatusSnapshot): StatusSnapshot {
  if (!previous) return next;
  const known = new Map(previous.plots.map((plot) => [plot.id, plot]));
  let changed = previous.plots.length !== next.plots.length;
  const plots = next.plots.map((plot) => {
    const current = known.get(plot.id);
    const kept = current && current.statusVersion >= plot.statusVersion ? current : plot;
    if (kept !== current) changed = true;
    return kept;
  });
  return changed ? { plots, at: next.at } : previous;
}

/** One `plot.status` event applied to the snapshot, only when it is newer than what the screen has. */
export function applyPlotEvent(snapshot: StatusSnapshot | undefined, event: SiteEvent): StatusSnapshot | undefined {
  if (!snapshot || event.type !== "plot.status") return snapshot;
  const index = snapshot.plots.findIndex((plot) => plot.id === event.plotId);
  const current = index === -1 ? undefined : snapshot.plots[index];
  if (!current || current.statusVersion >= event.statusVersion) return snapshot;
  const plots = snapshot.plots.slice();
  plots[index] = { id: current.id, status: event.status as PlotStatus, statusVersion: event.statusVersion };
  return { plots, at: snapshot.at };
}

/**
 * Calls `run` once at the end of every `ms` window in which `schedule` was called (a trailing
 * throttle). While `busy()` is true at the end of a window, the call moves to the next one.
 */
export function useTrailingThrottle(run: () => void, ms: number, busy: () => boolean) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The timer calls the latest `run` and `busy`; effect events may only be called from effects.
  const latest = useRef({ run, busy });
  useEffect(() => {
    latest.current = { run, busy };
  });
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const schedule = () => {
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      if (latest.current.busy()) schedule();
      else latest.current.run();
    }, ms);
  };
  return schedule;
}

type LivePlotsOptions = {
  /**
   * Which plots' events refetch the screen's lists; every plot's when left out. A customer's board
   * lists only their own hold, so it follows that one plot: on launch day a crowd of boards must not
   * refetch on every claim. Connects, `resync`, and the safety refetch still refetch every screen.
   */
  listsFollow?: (plotId: string) => boolean;
};

/**
 * The site's live plot statuses (spec 0005, "Live state"): one TanStack Query cache entry per site
 * holds the snapshot, and events and snapshots merge per plot by `statusVersion`. The board, the
 * plot panel, the counter, and the dashboard counts all read it. Events, connects, and `resync` also
 * refetch the hold and booking lists the screen shows, at most once every 500 ms.
 */
export function useLivePlots(siteId: string, { listsFollow }: LivePlotsOptions = {}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const router = useRouter();
  const options = trpc.plots.statusSnapshot.queryOptions(
    { siteId },
    {
      structuralSharing: (previous, next) =>
        mergeSnapshot(previous as StatusSnapshot | undefined, next as StatusSnapshot),
    },
  );
  const snapshot = useQuery(options);

  // Spec 0012, AC-17: the site's status too, since a freed plot can move a Sold out site back to Launched
  // without an event of its own; only a screen showing it (the dashboard) refetches.
  // Spec 0014: an open set aside panel's details too, since a Change moves only the reason or note.
  const listKeys = [
    trpc.holds.listActive.pathKey(),
    trpc.bookings.list.pathKey(),
    trpc.sites.get.pathKey(),
    trpc.plots.setAsideDetails.pathKey(),
  ];
  const refetchLists = useTrailingThrottle(
    () => {
      for (const queryKey of listKeys) void queryClient.invalidateQueries({ queryKey });
    },
    LIST_REFETCH_THROTTLE_MS,
    // A list still loading (a Load more, or the last refetch) finishes first instead of being
    // cancelled and started over; the refetch follows in the next window.
    () => listKeys.some((queryKey) => queryClient.isFetching({ queryKey }) > 0),
  );

  useSiteEvents(siteId, {
    onEvent: (event) => {
      // Spec 0007: a published map adds, renumbers, or removes plots, so the list and snapshot reload;
      // spec 0009: the plan table too, where it is showing (an unused query is only marked stale).
      if (event.type === "map.published") {
        for (const queryKey of [
          trpc.plots.list.pathKey(),
          options.queryKey,
          trpc.maps.published.pathKey(),
          trpc.maps.planTable.pathKey(),
        ]) {
          void queryClient.invalidateQueries({ queryKey });
        }
        return;
      }
      // Spec 0012, AC-17: an admin moved the site's status. The server rendered site switcher shows it too (Closed
      // last), so the page's server parts load again.
      if (event.type === "site.status_changed") {
        for (const queryKey of [trpc.sites.get.pathKey(), trpc.sites.profile.pathKey()]) {
          void queryClient.invalidateQueries({ queryKey });
        }
        router.refresh();
        return;
      }
      // Spec 0009, AC-14: the plan switch changed, so the map says again whether this viewer sees the drawing.
      if (event.type === "site.show_plan_changed") {
        void queryClient.invalidateQueries({ queryKey: trpc.maps.published.pathKey() });
        return;
      }
      // Spec 0010, AC-7: a version took effect, so plot prices and the counter's quote load again. A draft or
      // a scheduled change (`versions`) is for the Prices page alone.
      if (event.type === "prices.changed") {
        if (event.scope !== "in_force") return;
        for (const queryKey of [trpc.prices.current.pathKey(), trpc.prices.quote.pathKey()]) {
          void queryClient.invalidateQueries({ queryKey });
        }
        return;
      }
      // Spec 0014, AC-21: a request was sent, decided, withdrawn, or closed, so the plot panel's request block and
      // the set aside details (their open request count) read again. The hold list too: an approval is a hold placed
      // for a buyer on a plot that `listsFollow` does not follow yet, and their panel reads the approval from it.
      if (event.type === "requests.changed") {
        for (const queryKey of [
          trpc.requests.list.pathKey(),
          trpc.plots.setAsideDetails.pathKey(),
          trpc.holds.listActive.pathKey(),
        ]) {
          void queryClient.invalidateQueries({ queryKey });
        }
        return;
      }
      // Spec 0015, AC-17: an allocation was added, changed, or ended, so the Yours marks, the panels' broker lines,
      // the Broker filter, and the counter's Broker field read again (each shows only what this caller may see).
      if (event.type === "allocations.changed") {
        void queryClient.invalidateQueries({ queryKey: trpc.allocations.pathKey() });
        return;
      }
      // Spec 0016, AC-15: a hold's deadline or token changed, or it ended without a booking, so the counter queue, the
      // hold view, the buyer's banner, Held by me, and Refunds due read again (each shows only what this caller may see).
      if (event.type === "holds.changed") {
        for (const queryKey of [trpc.holds.listActive.pathKey(), trpc.refunds.listDue.pathKey()]) {
          void queryClient.invalidateQueries({ queryKey });
        }
        return;
      }
      // Spec 0018, AC-16: a launch was published, postponed, or cancelled, so a customer's selection gate reads again
      // (only a customer's board reads `registrations.mine`; for anyone else this marks nothing).
      if (event.type === "launch.changed") {
        void queryClient.invalidateQueries({ queryKey: trpc.registrations.mine.pathKey() });
        return;
      }
      if (event.type !== "plot.status") return;
      queryClient.setQueryData(options.queryKey, (current) => applyPlotEvent(current, event));
      if (!listsFollow || (event.plotId && listsFollow(event.plotId))) refetchLists();
    },
    onSync: () => {
      void queryClient.invalidateQueries({ queryKey: options.queryKey });
      // Allocations change without a plot event (Allocate, Remove, the expiry sweep): a reconnect reads them again.
      void queryClient.invalidateQueries({ queryKey: trpc.allocations.pathKey() });
      // Spec 0018, AC-16: a missed `launch.changed` reaches the customer's selection gate within 30 seconds.
      void queryClient.invalidateQueries({ queryKey: trpc.registrations.mine.pathKey() });
      refetchLists();
    },
  });

  return snapshot;
}

/** Each plot's live status by id, for lookups while rendering. */
export function statusById(snapshot: StatusSnapshot | undefined): ReadonlyMap<string, PlotState> {
  return new Map((snapshot?.plots ?? []).map((plot) => [plot.id, plot]));
}
