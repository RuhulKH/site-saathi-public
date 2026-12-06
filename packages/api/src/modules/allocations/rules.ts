// Broker allocation (spec 0015). No server dependencies: the web app imports this file too, so the Allocate and
// Remove dialogs plan and count the same changes `allocations.allocate` and `allocations.remove` write; only the
// server's plan is written.

import { naturalCompare, normalizeNumber } from "../maps/numbering";

/** Must match the `AllocationEndReason` enum in packages/db (rules.test.ts compares them). */
export const ALLOCATION_END_REASONS = ["removed", "replaced", "expired", "broker_left", "plot_removed"] as const;

export type AllocationEndReason = (typeof ALLOCATION_END_REASONS)[number];

/** The plot statuses an allocation is given on (AC-1); any other picked plot is skipped as `not_eligible`. */
export const ALLOCATABLE_STATUSES = ["available", "held"] as const;

/** Most plots one Allocate or Remove save takes (AC-1): the board's plot cap. */
export const MAX_PLOTS_PER_SAVE = 2000;

/** An expiry is at least this many minutes after saving (AC-6). */
export const MIN_EXPIRY_MINUTES = 15;

const MINUTE_MS = 60_000;

/** India time is UTC+05:30 all year (no daylight saving). */
const INDIA_OFFSET_MINUTES = 330;

export function isAllocatable(status: string): boolean {
  return (ALLOCATABLE_STATUSES as readonly string[]).includes(status);
}

/** Live: not ended, and with no expiry or one still ahead of `now` (spec 0015, "Live"). */
export function isLive(row: { endedAt?: Date | null; expiresAt: Date | null }, now: Date): boolean {
  return !row.endedAt && (row.expiresAt === null || row.expiresAt.getTime() > now.getTime());
}

/** True when an expiry is less than `MIN_EXPIRY_MINUTES` after `now` (`expiry_too_soon`, AC-6). */
export function isExpiryTooSoon(expiresAt: Date, now: Date): boolean {
  return expiresAt.getTime() < now.getTime() + MIN_EXPIRY_MINUTES * MINUTE_MS;
}

/**
 * The instant a date (`YYYY-MM-DD`) and time (`HH:mm`) name in India time, whatever the browser's zone, or null when
 * either is not a real date or time. The Allocate dialog sends this, and the server's tests share it.
 */
export function fromIndiaDateTime(date: string, time: string): Date | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const clock = /^(\d{2}):(\d{2})$/.exec(time);
  if (!day || !clock) return null;
  const [year, month, dayOfMonth, hours, minutes] = [day[1], day[2], day[3], clock[1], clock[2]].map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  if (hours > 23 || minutes > 59) return null;
  const utc = Date.UTC(year, month - 1, dayOfMonth, hours, minutes);
  const check = new Date(utc);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== dayOfMonth)
    return null;
  return new Date(utc - INDIA_OFFSET_MINUTES * MINUTE_MS);
}

/** A live allocation as the planners read it: the server's locked rows, or the browser's `allocations.list`. */
export type LiveAllocation = {
  id: string;
  plotId: string;
  brokerId: string;
  exclusive: boolean;
  expiresAt: Date | null;
};

/** A live plot of the site, as the save locked it (or the board shows it). */
export type AllocationPlot = { id: string; number: string; status: string };

/** What an Allocate save asks for. No expiry clears an old one (AC-3). */
export type AllocationTarget = { brokerId: string; exclusive: boolean; expiresAt: Date | null };

type PlotRef = { plotId: string; number: string };

/** A row another broker holds on a picked plot, which the save ends or turns shared. */
export type OtherRow = PlotRef & { rowId: string; brokerId: string };

/** Why a picked plot was left as it is (AC-1, AC-4). */
export type AllocationSkip = {
  plotId: string;
  number: string | null;
  reason: "not_eligible" | "not_found";
  status: string | null;
};

export type AllocationPlan = {
  /** Plots the broker gets a new row on. Every list keeps the order the plots were given. */
  added: PlotRef[];
  /** The broker's own rows whose mode or expiry changes in place. */
  updated: (PlotRef & { rowId: string })[];
  unchanged: PlotRef[];
  /** Updated plots whose old expiry the save clears (AC-3). */
  expiryCleared: PlotRef[];
  skipped: AllocationSkip[];
  /** Other brokers' rows an Exclusive save ends as `replaced` (AC-3). */
  replaced: OtherRow[];
  /** Another broker's exclusive row a Shared save turns shared (AC-2). */
  madeShared: OtherRow[];
};

function sameInstant(a: Date | null, b: Date | null): boolean {
  return a === null || b === null ? a === b : a.getTime() === b.getTime();
}

function rowsByPlot(live: readonly LiveAllocation[]): Map<string, LiveAllocation[]> {
  const byPlot = new Map<string, LiveAllocation[]>();
  for (const row of live) byPlot.set(row.plotId, [...(byPlot.get(row.plotId) ?? []), row]);
  return byPlot;
}

/**
 * Splits the picked plots of an Allocate save (AC-1 to AC-3): an id with no live plot is `not_found`; a plot that is
 * not Available or Held is `not_eligible`; the broker's existing row is `unchanged` when its mode and expiry match,
 * else `updated`; otherwise the broker is `added`. Exclusive ends every other broker's row (`replaced`); Shared turns
 * another broker's exclusive row shared (`madeShared`). Pure: the server runs it over the rows it locked, after
 * ending expired ones, and the dialog over `allocations.list` for its confirm.
 */
export function planAllocation(
  plotIds: readonly string[],
  plots: readonly AllocationPlot[],
  live: readonly LiveAllocation[],
  target: AllocationTarget,
): AllocationPlan {
  const byId = new Map(plots.map((plot) => [plot.id, plot]));
  const byPlot = rowsByPlot(live);
  const plan: AllocationPlan = {
    added: [],
    updated: [],
    unchanged: [],
    expiryCleared: [],
    skipped: [],
    replaced: [],
    madeShared: [],
  };
  for (const plotId of plotIds) {
    const plot = byId.get(plotId);
    if (!plot) {
      plan.skipped.push({ plotId, number: null, reason: "not_found", status: null });
      continue;
    }
    if (!isAllocatable(plot.status)) {
      plan.skipped.push({ plotId, number: plot.number, reason: "not_eligible", status: plot.status });
      continue;
    }
    const at = { plotId, number: plot.number };
    const rows = byPlot.get(plotId) ?? [];
    for (const row of rows) {
      if (row.brokerId === target.brokerId) continue;
      const other = { ...at, rowId: row.id, brokerId: row.brokerId };
      if (target.exclusive) plan.replaced.push(other);
      else if (row.exclusive) plan.madeShared.push(other);
    }
    const mine = rows.find((row) => row.brokerId === target.brokerId);
    if (!mine) plan.added.push(at);
    else if (mine.exclusive === target.exclusive && sameInstant(mine.expiresAt, target.expiresAt))
      plan.unchanged.push(at);
    else {
      plan.updated.push({ ...at, rowId: mine.id });
      if (mine.expiresAt !== null && target.expiresAt === null) plan.expiryCleared.push(at);
    }
  }
  return plan;
}

export type RemovalPlan = {
  /** The live rows that end as `removed`, in the order the plots were given. */
  ending: OtherRow[];
  skipped: { plotId: string; number: string | null; reason: "not_allocated" | "not_found" }[];
};

/**
 * Splits the picked plots of a Remove save (AC-4): the live rows of `brokerId` (every broker when null) end; a picked
 * plot with no such row is `not_allocated`, and an id with no live plot `not_found`. Any status counts: a Booked
 * plot's allocation can be removed too. Pure, like `planAllocation`.
 */
export function planRemoval(
  plotIds: readonly string[],
  plots: readonly Omit<AllocationPlot, "status">[],
  live: readonly LiveAllocation[],
  brokerId: string | null,
): RemovalPlan {
  const byId = new Map(plots.map((plot) => [plot.id, plot]));
  const byPlot = rowsByPlot(live);
  const plan: RemovalPlan = { ending: [], skipped: [] };
  for (const plotId of plotIds) {
    const plot = byId.get(plotId);
    if (!plot) {
      plan.skipped.push({ plotId, number: null, reason: "not_found" });
      continue;
    }
    const rows = (byPlot.get(plotId) ?? []).filter((row) => brokerId === null || row.brokerId === brokerId);
    if (rows.length === 0) {
      plan.skipped.push({ plotId, number: plot.number, reason: "not_allocated" });
      continue;
    }
    for (const row of rows) plan.ending.push({ plotId, number: plot.number, rowId: row.id, brokerId: row.brokerId });
  }
  return plan;
}

/** One broker's plots in a summary ("{Broker A} loses plots 12, 14."): brokers in first seen order. */
export type BrokerPlots = { brokerId: string; plotNumbers: string[] };

export function byBroker(rows: readonly { brokerId: string; number: string }[]): BrokerPlots[] {
  const groups = new Map<string, string[]>();
  for (const row of rows) groups.set(row.brokerId, [...(groups.get(row.brokerId) ?? []), row.number]);
  return [...groups].map(([brokerId, plotNumbers]) => ({ brokerId, plotNumbers }));
}

/** What Pick by number read (AC-5): the plots it names, or the numbers no plot has, which add nothing. */
export type PlotRangeResult =
  { outcome: "picked"; plotIds: string[] } | { outcome: "unknown"; numbers: string[] } | { outcome: "empty" };

/**
 * Pick by number (AC-5): exact plot numbers and `from-to` spans, separated by commas or spaces, matched the way the
 * map editor links numbers (`a-12` is `A-12`, `001` is `1`). A span takes every plot between its ends in the map's
 * natural plot number order, so "10-12" includes 10A. A number that is itself a plot (`A-12`) is never read as a
 * span. One unknown number names itself and the whole entry adds nothing.
 */
export function parsePlotRanges(text: string, plots: readonly { id: string; number: string }[]): PlotRangeResult {
  const ordered = plots.toSorted((a, b) => naturalCompare(a.number, b.number));
  const indexOf = new Map(ordered.map((plot, index) => [normalizeNumber(plot.number), index]));
  const lookup = (part: string) => (part.trim() === "" ? undefined : indexOf.get(normalizeNumber(part)));
  const picked = new Set<string>();
  const unknown: string[] = [];

  const span = (entry: string): readonly [number, number] | null => {
    for (let at = entry.indexOf("-"); at !== -1; at = entry.indexOf("-", at + 1)) {
      const from = lookup(entry.slice(0, at));
      const to = lookup(entry.slice(at + 1));
      if (from !== undefined && to !== undefined) return [Math.min(from, to), Math.max(from, to)];
    }
    return null;
  };
  const read = (entry: string): boolean => {
    const exact = lookup(entry);
    if (exact !== undefined) {
      picked.add(ordered[exact]!.id);
      return true;
    }
    const ends = span(entry);
    if (!ends) return false;
    for (let index = ends[0]; index <= ends[1]; index += 1) picked.add(ordered[index]!.id);
    return true;
  };

  // "10 - 12" is one span; "1 2 3" three numbers. Each comma separated entry is tried whole, then word by word.
  const entries = text
    .split(/[,;\n]/)
    .map((entry) => entry.trim().replace(/\s*-\s*/g, "-"))
    .filter((entry) => entry !== "");
  if (entries.length === 0) return { outcome: "empty" };
  for (const entry of entries) {
    if (read(entry)) continue;
    for (const word of entry.split(/\s+/)) if (!read(word)) unknown.push(word);
  }
  return unknown.length > 0 ? { outcome: "unknown", numbers: unknown } : { outcome: "picked", plotIds: [...picked] };
}
