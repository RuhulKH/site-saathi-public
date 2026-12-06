import type { AuditContext, Transaction } from "@site-saathi/db";
import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor } from "../../test/access-world";
import { createBookingWorld, publishTestMap, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";
import type { SiteMove, SiteStatus } from "./rules";
import { reopenFreedSites } from "./sweep";

// Spec 0012's races against real Postgres, as the app login (AC-10, AC-12, AC-13). Writes in flight are fixture
// transactions held open between steps by gates, so every interleaving is fixed, never timed: a move waits for a
// booking holding the site row and counts what it booked; a plot freed with no site lock while Mark sold out commits,
// and two plots freed at once, leave the site Sold out without a deadlock, and the minute sweep heals both.
const app = createTestClient({ poolMax: 10 });
const fixtures = createFixtureClient({ poolMax: 6 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

let w: BookingWorld;

beforeEach(async () => {
  w = await createBookingWorld(fixtures, { plotCount: 3 });
});

const SWEEP: AuditContext = { actorType: "system", actorId: "job:maintenance:sweep", action: "job:maintenance:sweep" };

const move = (move: SiteMove, expectedStatus: SiteStatus) =>
  callerFor(resolver, w.admin1, memoryLive().live).caller.sites.changeStatus({
    siteId: w.siteA,
    move,
    expectedStatus,
  });

const statusOfA = async () =>
  (await fixtures.site.findUniqueOrThrow({ where: { id: w.siteA }, select: { status: true } })).status;

async function launchedA() {
  await publishTestMap(fixtures, { tenantId: w.t1, siteId: w.siteA, by: w.admin1 });
  const result = await move("launch", "pre_launch");
  if (result.outcome !== "changed") throw new Error(`launch: ${result.outcome}`);
}

const bookPlots = (ids: string[]) =>
  fixtures.plot.updateMany({ where: { id: { in: ids } }, data: { status: "booked" } });

/** A one way gate: a step in one transaction waits on `opened` until another step calls `open`. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

/** Runs `work` in a fixture transaction, long enough for a test to hold it open between steps. */
const inFlight = (work: (tx: Transaction) => Promise<void>) => fixtures.$transaction(work, { timeout: 20_000 });

const shareSiteA = (tx: Transaction) => tx.$queryRaw`SELECT id FROM site WHERE id = ${w.siteA}::uuid FOR SHARE`;

async function backendOf(tx: Transaction): Promise<number> {
  const [row] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
  return row!.pid;
}

/** Waits until some backend queues behind `pid`'s locks: the call under test reached the site row and waits there. */
async function blockedBy(pid: number) {
  for (let tries = 0; tries < 200; tries += 1) {
    const [row] = await fixtures.$queryRaw<{ waiting: number }[]>`
      SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;
    if (row && row.waiting > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`nothing queued behind backend ${pid}`);
}

describe("a move and a booking in flight (AC-10, AC-12)", () => {
  it("Mark sold out waits for a booking holding the site, then counts the plot it booked", async () => {
    await launchedA();
    const [first, second, last] = w.plots;
    await bookPlots([first!.id, second!.id]);

    // The last plot is being booked: its transaction holds the site FOR SHARE, as bookings.create does, and has
    // written the plot without committing. Read before that commit, the count would still see it Available.
    let pid = 0;
    const booked = gate();
    const commit = gate();
    const booking = inFlight(async (tx) => {
      pid = await backendOf(tx);
      await shareSiteA(tx);
      await tx.plot.update({ where: { id: last!.id }, data: { status: "booked" } });
      booked.open();
      await commit.opened;
    });
    await Promise.race([booked.opened, booking]);

    const marking = move("mark_sold_out", "launched");
    await blockedBy(pid);
    commit.open();
    await booking;
    expect(await marking).toMatchObject({ outcome: "changed", status: "sold_out" });
  });

  it("Mark sold out still refuses when the booking in flight rolls back, counting the plot Available again", async () => {
    await launchedA();
    const [first, second, last] = w.plots;
    await bookPlots([first!.id, second!.id]);

    let pid = 0;
    const booked = gate();
    const fail = gate();
    const booking = inFlight(async (tx) => {
      pid = await backendOf(tx);
      await shareSiteA(tx);
      await tx.plot.update({ where: { id: last!.id }, data: { status: "booked" } });
      booked.open();
      await fail.opened;
      throw new Error("the payment insert failed");
    });
    await Promise.race([booked.opened, booking]);

    const marking = move("mark_sold_out", "launched");
    await blockedBy(pid);
    fail.open();
    await expect(booking).rejects.toThrow("the payment insert failed");
    expect(await marking).toEqual({ outcome: "plots_unsold", available: 1, held: 0 });
    expect(await statusOfA()).toBe("launched");
  });
});

describe("plots freed in a race (AC-13)", () => {
  it("leaves the site Sold out when a plot freed with no site lock commits after Mark sold out, until the sweep", async () => {
    await launchedA();
    await bookPlots(w.plots.map((plot) => plot.id));

    // A freeing path that skips the site lock (none does today; #38's cancellation must not be one). Its plot is
    // Available but not committed, so Mark sold out counts nothing left, and the plot trigger saw a Launched site.
    const freed = gate();
    const commit = gate();
    const freeing = inFlight(async (tx) => {
      await tx.plot.update({ where: { id: w.plots[0]!.id }, data: { status: "available" } });
      freed.open();
      await commit.opened;
    });
    await Promise.race([freed.opened, freeing]);

    expect(await move("mark_sold_out", "launched")).toMatchObject({ outcome: "changed", status: "sold_out" });
    commit.open();
    await freeing;
    expect(await statusOfA()).toBe("sold_out");

    expect(await reopenFreedSites(app, SWEEP)).toContain(w.siteA);
    expect(await statusOfA()).toBe("launched");
  });

  it("never deadlocks when two plots of a Sold out site are freed at once, each holding the site", async () => {
    await launchedA();
    await bookPlots(w.plots.map((plot) => plot.id));
    expect(await move("mark_sold_out", "launched")).toMatchObject({ outcome: "changed" });

    // Two hold releases at once: each takes the site FOR SHARE (holds.ts), frees its plot once both hold it, and
    // commits once both freed theirs. A plain lock in the plot trigger would wait for the other's share lock, both
    // ways round: a deadlock. With SKIP LOCKED both commit and leave the site to the sweep.
    type Steps = { shared: ReturnType<typeof gate>; freed: ReturnType<typeof gate> };
    const freeing = (plotId: string, mine: Steps, theirs: Steps) =>
      inFlight(async (tx) => {
        await shareSiteA(tx);
        mine.shared.open();
        await theirs.shared.opened;
        await tx.plot.update({ where: { id: plotId }, data: { status: "available" } });
        mine.freed.open();
        await theirs.freed.opened;
      });
    const [a, b] = [
      { shared: gate(), freed: gate() },
      { shared: gate(), freed: gate() },
    ];
    await Promise.all([freeing(w.plots[0]!.id, a, b), freeing(w.plots[1]!.id, b, a)]);
    expect(await statusOfA()).toBe("sold_out");

    expect(await reopenFreedSites(app, SWEEP)).toContain(w.siteA);
    expect(await statusOfA()).toBe("launched");
  });
});
