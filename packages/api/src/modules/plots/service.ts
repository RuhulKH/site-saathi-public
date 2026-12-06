import type { Database, Facing, PlotStatus } from "@site-saathi/db";
import { TRPCError } from "@trpc/server";

import type { SiteAccess } from "../../access/resolver";
import type { SiteLive } from "../../lib/live";
import { BOARD_PLOT_CAP } from "../bookings/rules";

type PlotsContext = { db: Database; access: SiteAccess; live: SiteLive };

/** Prisma's Decimal, as far as these reads need it. */
type DecimalLike = { toFixed(digits: number): string };

/**
 * A plot size for display: superjson does not carry Prisma's Decimal, so sizes leave a procedure as
 * plain numbers with 2 decimal places (spec 0005, "Sizes on the wire"). Money never goes this way.
 */
export function sizeOf(value: DecimalLike): number;
export function sizeOf(value: DecimalLike | null): number | null;
export function sizeOf(value: DecimalLike | null): number | null {
  return value === null ? null : Number(value.toFixed(2));
}

export type BoardPlot = {
  id: string;
  number: string;
  sortOrder: number;
  widthFt: number | null;
  depthFt: number | null;
  areaSqft: number;
  facing: Facing | null;
  /** The details the map editor compares on a republish and the map viewer filters by (spec 0007). */
  isCorner: boolean;
  roadWidthM: number | null;
  gardenFacing: boolean;
  mainRoad: boolean;
  tags: string[];
};

/**
 * `plots.list`: every live plot of the site in `sort_order`, with what the board, the plot panel, and
 * the map editor show. No paging: the board shows them all, up to BOARD_PLOT_CAP.
 */
export async function listPlots(ctx: PlotsContext): Promise<{ plots: BoardPlot[] }> {
  const rows = await ctx.db.plot.findMany({
    select: {
      id: true,
      number: true,
      sortOrder: true,
      widthFt: true,
      depthFt: true,
      areaSqft: true,
      facing: true,
      isCorner: true,
      roadWidthM: true,
      gardenFacing: true,
      mainRoad: true,
      tags: true,
    },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    take: BOARD_PLOT_CAP + 1,
  });
  if (rows.length > BOARD_PLOT_CAP) {
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: `The site has more than ${BOARD_PLOT_CAP} plots.` });
  }
  return {
    plots: rows.map((row) => ({
      ...row,
      widthFt: sizeOf(row.widthFt),
      depthFt: sizeOf(row.depthFt),
      areaSqft: sizeOf(row.areaSqft),
      roadWidthM: sizeOf(row.roadWidthM),
    })),
  };
}

export type StatusSnapshot = {
  plots: { id: string; status: PlotStatus; statusVersion: number }[];
  /** Postgres clock_timestamp() of the read. */
  at: Date;
};

type CachedSnapshot = Omit<StatusSnapshot, "at"> & { at: string };

/**
 * `plots.statusSnapshot` (spec 0001): each live plot's status and version, cached 1 second in Valkey
 * so a reconnect wave costs about one query per site per second. Screens merge it with events by
 * `statusVersion`. Ids and statuses only: the same for every viewer of the site.
 */
export async function statusSnapshot(ctx: PlotsContext): Promise<StatusSnapshot> {
  const { siteId } = ctx.access;
  const cached = await ctx.live.readSnapshot(siteId);
  if (cached) {
    const parsed = JSON.parse(cached) as CachedSnapshot;
    return { plots: parsed.plots, at: new Date(parsed.at) };
  }

  // A transaction only to read the Postgres clock: raw SQL runs only inside one (spec 0006).
  const snapshot = await ctx.db.$transaction(async (tx) => {
    const plots = await tx.plot.findMany({
      select: { id: true, status: true, statusVersion: true },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    });
    const [clock] = await tx.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`;
    if (!clock) throw new Error("statusSnapshot: clock_timestamp() returned no row");
    return { plots, at: clock.at };
  });

  await ctx.live.writeSnapshot(siteId, JSON.stringify({ plots: snapshot.plots, at: snapshot.at.toISOString() }));
  return snapshot;
}
