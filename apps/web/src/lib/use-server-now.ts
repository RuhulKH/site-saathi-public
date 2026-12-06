"use client";

import { useNow } from "next-intl";

/** Postgres's clock as a response reported it (`holds.listActive.now`), and when this browser received it. */
export type ServerClock = { now: Date; receivedAt: number };

/**
 * Postgres's clock in the browser, ticking every second (spec 0016, AC-13): the browser's clock plus the offset the
 * latest response showed, so every countdown ends when the server's deadline does, whatever this device's clock says.
 * With no response yet it is the browser's clock. Pass the query's `dataUpdatedAt` as `receivedAt`, so the offset
 * refreshes on each fetch.
 */
export function useServerNow(clock: ServerClock | null | undefined): Date {
  const local = useNow({ updateInterval: 1000 });
  const offset = clock ? clock.now.getTime() - clock.receivedAt : 0;
  return new Date(local.getTime() + offset);
}
