import { randomUUID } from "node:crypto";

import type { AuditContext, Transaction } from "@site-saathi/db";
import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor, denied } from "../../test/access-world";
import { createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";
import { expireAllocations } from "./sweep";

// Spec 0015's races against real Postgres, as the app login (AC-6, AC-16). The write in flight is a fixture
// transaction held open between steps by gates, taking the locks the service it stands in for takes, so every
// interleaving is fixed, never timed: a Remove holding the plot refuses the broker's hold that waited for it; a hold
// holding the plot keeps its hold when the Remove that waited ends the row; two saves at once never leave a mix; and
// the sweep skips the rows a save holds instead of waiting or deadlocking.
const app = createTestClient({ poolMax: 10 });
const fixtures = createFixtureClient({ poolMax: 6 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

let w: BookingWorld;
let broker2: string;

beforeEach(async () => {
  w = await createBookingWorld(fixtures, { plotCount: 3 });
  broker2 = (
    await fixtures.user.create({
      data: { id: randomUUID(), name: "Broker Two", email: `b2-${randomUUID()}@example.test` },
    })
  ).id;
  await fixtures.siteMember.create({ data: { tenantId: w.t1, siteId: w.siteA, userId: broker2, role: "broker" } });
});

const SWEEP: AuditContext = { actorType: "system", actorId: "job:maintenance:sweep", action: "job:maintenance:sweep" };

const as = (userId: string) => callerFor(resolver, userId, memoryLive().live).caller;
const plotId = (n: number) => w.plots[n - 1]!.id;

const allocate = (plotIds: string[], brokerId: string, exclusive = true) =>
  as(w.admin1).allocations.allocate({ siteId: w.siteA, plotIds, brokerId, exclusive });

const brokerHold = (plot: string) =>
  as(w.multi).holds.createForBuyer({
    siteId: w.siteA,
    plotId: plot,
    buyer: { mobile: "9000000701", name: "Field Buyer" },
  });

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

async function backendOf(tx: Transaction): Promise<number> {
  const [row] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
  return row!.pid;
}

/** Waits until some backend queues behind `pid`'s locks: the call under test reached the plot row and waits there. */
async function blockedBy(pid: number) {
  for (let tries = 0; tries < 200; tries += 1) {
    const [row] = await fixtures.$queryRaw<{ waiting: number }[]>`
      SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;
    if (row && row.waiting > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`nothing queued behind backend ${pid}`);
}

const lockPlot = (tx: Transaction, plot: string) =>
  tx.$queryRaw`SELECT id FROM plot WHERE id = ${plot}::uuid FOR UPDATE`;

describe("a broker's hold and an allocation change at once (AC-16)", () => {
  it("refuses the hold that waited for a Remove holding the plot, and writes nothing", async () => {
    await allocate([plotId(1)], w.multi);

    // A Remove in flight: the plot row locked, the broker's row ended, not yet committed.
    let pid = 0;
    const ended = gate();
    const commit = gate();
    const removal = inFlight(async (tx) => {
      pid = await backendOf(tx);
      await lockPlot(tx, plotId(1));
      await tx.$executeRaw`
        UPDATE broker_allocation SET ended_at = now(), end_reason = 'removed', ended_by = ${w.admin1}
        WHERE plot_id = ${plotId(1)}::uuid AND ended_at IS NULL`;
      ended.open();
      await commit.opened;
    });
    await Promise.race([ended.opened, removal]);

    // The scoped read still sees the committed live row, so the hold reaches the plot lock and waits there.
    const holding = denied(brokerHold(plotId(1)), "FORBIDDEN", "not_owner");
    await blockedBy(pid);
    commit.open();
    await removal;
    await holding;

    expect(await fixtures.hold.count({ where: { plotId: plotId(1) } })).toBe(0);
    expect(await fixtures.plot.findUniqueOrThrow({ where: { id: plotId(1) } })).toMatchObject({ status: "available" });
  });

  it("keeps the hold that held the plot first; the Remove that waited ends the row and the hold stays", async () => {
    await allocate([plotId(1)], w.multi);

    // The broker's hold in flight: the plot row locked, the live row read FOR SHARE, the plot held, not committed.
    let pid = 0;
    const held = gate();
    const commit = gate();
    const holding = inFlight(async (tx) => {
      pid = await backendOf(tx);
      await lockPlot(tx, plotId(1));
      await tx.$queryRaw`
        SELECT id FROM broker_allocation WHERE plot_id = ${plotId(1)}::uuid AND ended_at IS NULL FOR SHARE`;
      await tx.$executeRaw`
        UPDATE plot SET status = 'held', status_version = status_version + 1 WHERE id = ${plotId(1)}::uuid`;
      await tx.$executeRaw`
        INSERT INTO hold (tenant_id, site_id, plot_id, customer_id, kind, held_by, broker_id, expires_at)
        VALUES (${w.t1}::uuid, ${w.siteA}::uuid, ${plotId(1)}::uuid, ${w.customer1.customerId}::uuid, 'manual',
          ${w.multi}, ${w.multi}, now() + interval '2 hours')`;
      held.open();
      await commit.opened;
    });
    await Promise.race([held.opened, holding]);

    const removing = as(w.admin1).allocations.remove({ siteId: w.siteA, plotIds: [plotId(1)], brokerId: null });
    await blockedBy(pid);
    commit.open();
    await holding;

    expect(await removing).toMatchObject({ outcome: "removed", removed: [{ brokerId: w.multi, plotNumbers: ["1"] }] });
    expect(await fixtures.hold.findFirstOrThrow({ where: { plotId: plotId(1) } })).toMatchObject({
      status: "active",
      brokerId: w.multi,
    });
  });
});

describe("two allocation saves at once (AC-16)", () => {
  it("runs one after the other and never leaves a plot with an exclusive row beside a shared one", async () => {
    const plots = [plotId(1), plotId(2), plotId(3)];
    for (let round = 0; round < 5; round += 1) {
      const results = await Promise.all([allocate(plots, w.multi, true), allocate(plots, broker2, false)]);
      expect(results.map((result) => result.outcome)).toEqual(["saved", "saved"]);
      for (const plot of plots) {
        const live = await fixtures.brokerAllocation.findMany({ where: { plotId: plot, endedAt: null } });
        const exclusive = live.filter((row) => row.exclusive);
        expect(exclusive.length === 0 || live.length === 1).toBe(true);
      }
    }
  });
});

describe("the expiry sweep against a save (AC-6, AC-16)", () => {
  it("skips the rows a save holds without waiting, and the next run ends them", async () => {
    const row = await fixtures.brokerAllocation.create({
      data: {
        tenantId: w.t1,
        siteId: w.siteA,
        plotId: plotId(1),
        brokerId: w.multi,
        exclusive: true,
        expiresAt: new Date(Date.now() - 1000),
      },
    });

    // A save in flight holding the plot and its rows, as Allocate's steps 4 to 6 do.
    const locked = gate();
    const commit = gate();
    const saving = inFlight(async (tx) => {
      await lockPlot(tx, plotId(1));
      await tx.$queryRaw`SELECT id FROM broker_allocation WHERE plot_id = ${plotId(1)}::uuid ORDER BY id FOR UPDATE`;
      locked.open();
      await commit.opened;
    });
    await Promise.race([locked.opened, saving]);

    await expireAllocations(app, SWEEP);
    expect(await fixtures.brokerAllocation.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
      endedAt: null,
    });

    commit.open();
    await saving;
    await expireAllocations(app, SWEEP);
    expect(await fixtures.brokerAllocation.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
      endReason: "expired",
    });
  });
});
