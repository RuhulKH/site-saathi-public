import { randomUUID } from "node:crypto";

import { createBookingWorld, type BookingWorld } from "@site-saathi/api/test/booking-world";
import { auditedTransaction } from "@site-saathi/db";
import { createFixtureClient } from "@site-saathi/db/test/database";
import { afterAll, describe, expect, it } from "vitest";

import { seedSampleAllocations } from "./sample-allocations";

const fixtures = createFixtureClient({ poolMax: 2 });

afterAll(async () => {
  await fixtures.$disconnect();
});

const SEED = { actorType: "system", actorId: "script:seed", action: "script:seed" } as const;
const DAY = 24 * 60 * 60 * 1000;

/** Site A of the booking world with 36 plots and two brokers: `multi`, and a second one. */
async function worldWithBrokers(): Promise<BookingWorld & { broker2: string }> {
  const w = await createBookingWorld(fixtures, { plotCount: 36 });
  const broker2 = (
    await fixtures.user.create({
      data: { id: randomUUID(), name: "broker2", email: `broker2-${randomUUID()}@example.test` },
    })
  ).id;
  await fixtures.siteMember.create({ data: { tenantId: w.t1, siteId: w.siteA, userId: broker2, role: "broker" } });
  return { ...w, broker2 };
}

const seed = (w: BookingWorld & { broker2: string }) =>
  auditedTransaction(fixtures, SEED, (tx) =>
    seedSampleAllocations(tx, { tenantId: w.t1, siteId: w.siteA, brokers: { broker: w.multi, broker2: w.broker2 } }),
  );

/** Each plot number's live brokers and modes, in plot order. */
async function liveByNumber(siteId: string) {
  const rows = await fixtures.brokerAllocation.findMany({
    where: { siteId, endedAt: null },
    select: { brokerId: true, exclusive: true, expiresAt: true, plot: { select: { number: true } } },
  });
  return rows;
}

describe("the seed's broker allocations (spec 0015, AC-18)", () => {
  it("allocates 1 to 27 to broker, shares 28 to 31, gives 32 to 35 to broker2 for 30 days, and skips a Booked plot", async () => {
    const w = await worldWithBrokers();
    await fixtures.plot.update({ where: { id: w.plots[2]!.id }, data: { status: "booked" } });
    const before = Date.now();

    expect(await seed(w)).toEqual({ allocationRows: 26 + 8 + 4 });

    const rows = await liveByNumber(w.siteA);
    const of = (number: string) => rows.filter((row) => row.plot.number === number);
    expect(of("1")).toEqual([expect.objectContaining({ brokerId: w.multi, exclusive: true, expiresAt: null })]);
    expect(of("3")).toEqual([]);
    expect(
      of("29")
        .map((row) => [row.brokerId, row.exclusive])
        .toSorted(),
    ).toEqual(
      [
        [w.multi, false],
        [w.broker2, false],
      ].toSorted(),
    );
    const [last] = of("35");
    expect(last).toMatchObject({ brokerId: w.broker2, exclusive: true });
    expect(last!.expiresAt!.getTime()).toBeGreaterThan(before + 30 * DAY - 60_000);
    expect(last!.expiresAt!.getTime()).toBeLessThan(Date.now() + 30 * DAY + 60_000);
    expect(of("36")).toEqual([]);

    const entries = await fixtures.auditEvent.findMany({ where: { entityType: "broker_allocation", siteId: w.siteA } });
    expect(entries).toHaveLength(38);
    expect(entries.every((entry) => entry.actorId === "script:seed" && entry.action === "script:seed")).toBe(true);
  });

  it("adds nothing on a rerun, even after an allocation ended, and never clashes with an admin's change", async () => {
    const w = await worldWithBrokers();
    await seed(w);
    // The 30 day allocations ended, and an admin moved plot 1 to broker2 alone.
    await fixtures.$transaction(async (tx) => {
      await tx.brokerAllocation.updateMany({
        where: { siteId: w.siteA, brokerId: w.broker2, exclusive: true },
        data: { endedAt: new Date(), endReason: "expired" },
      });
      await tx.brokerAllocation.updateMany({
        where: { siteId: w.siteA, brokerId: w.multi, plot: { is: { number: "1" } } },
        data: { endedAt: new Date(), endReason: "replaced" },
      });
      await tx.brokerAllocation.create({
        data: { tenantId: w.t1, siteId: w.siteA, plotId: w.plots[0]!.id, brokerId: w.broker2, exclusive: true },
      });
    });

    expect(await seed(w)).toEqual({ allocationRows: 0 });
  });

  it("skips a plot another broker already has exclusive, so the seed never trips the one mode check", async () => {
    const w = await worldWithBrokers();
    await fixtures.$transaction((tx) =>
      tx.brokerAllocation.create({
        data: { tenantId: w.t1, siteId: w.siteA, plotId: w.plots[1]!.id, brokerId: w.broker2, exclusive: true },
      }),
    );

    expect(await seed(w)).toEqual({ allocationRows: 27 - 1 + 8 + 4 });
    expect((await liveByNumber(w.siteA)).filter((row) => row.plot.number === "2")).toEqual([
      expect.objectContaining({ brokerId: w.broker2, exclusive: true }),
    ]);
  });
});
