"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useTRPC } from "@/utils/trpc";

import { useSiteEvents } from "./site-events";

/**
 * The open requests the caller may decide on the site, for the Requests nav badge (spec 0014, AC-9), live: it reads
 * again on `requests.changed` and on every stream sync. Only for callers with `reserved_booking.decide`; for anyone
 * else it asks nothing and opens no stream.
 */
export function useDecidableCount(siteId: string, enabled: boolean): number {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const count = useQuery({ ...trpc.requests.decidableCount.queryOptions({ siteId }), enabled });
  const refetch = () => void queryClient.invalidateQueries({ queryKey: trpc.requests.decidableCount.pathKey() });
  useSiteEvents(enabled ? siteId : null, {
    onEvent: (event) => {
      if (event.type === "requests.changed") refetch();
    },
    onSync: refetch,
  });
  return enabled ? (count.data?.open ?? 0) : 0;
}
