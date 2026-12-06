import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor } from "../../test/access-world";
import { createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";

// Spec 0018, milestone 5: customers wait for the launch to open selection before they claim (AC-16), against real
// Postgres. Staff, admin, and broker holds are unchanged.
const app = createTestClient({ poolMax: 4 });
const fixtures = createFixtureClient({ poolMax: 2 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

const CONTACT = { name: "Priya Shah", mobile: "9812345678", email: "privacy@builder.example" };

let w: BookingWorld;
let launchId: string;
let startsAt: Date;

const as = (userId: string) => callerFor(resolver, userId, memoryLive().live).caller;

/** Moves the launch's start to `offset` from Postgres's clock, keeping its times in order. */
const startAt = (offset: string) => fixtures.$executeRaw`
  UPDATE launch SET starts_at = now() + ${offset}::interval,
    online_closes_at = now() + ${offset}::interval - interval '1 hour',
    cash_deadline_at = now() + ${offset}::interval + interval '1 hour'
  WHERE id = ${launchId}::uuid`;

beforeEach(async () => {
  w = await createBookingWorld(fixtures);
  const admin = as(w.admin1);
  await admin.builder.setPrivacyContact({ tenantId: w.t1, ...CONTACT });
  const day = new Date();
  day.setUTCDate(day.getUTCDate() + 30);
  const date = day.toISOString().slice(0, 10);
  const saved = await admin.launches.save({
    siteId: w.siteA,
    launchId: null,
    expectedVersion: null,
    values: {
      startsAt: new Date(`${date}T05:30:00.000Z`),
      onlineClosesAt: new Date(`${date}T02:30:00.000Z`),
      cashDeadlineAt: new Date(`${date}T12:30:00.000Z`),
      feePerSelectionPaise: 10_000n,
      maxSelections: 5,
      officeMobile: "9876500000",
    },
  });
  if (saved.outcome !== "saved") throw new Error(saved.outcome);
  const published = await admin.launches.publish({
    siteId: w.siteA,
    launchId: saved.launch.id,
    expectedVersion: saved.launch.version,
  });
  if (published.outcome !== "published") throw new Error(published.outcome);
  launchId = published.launch.id;
  startsAt = published.launch.startsAt!;
});

describe("the claim gate (AC-16)", () => {
  it("refuses a customer's claim with the start until selection opens, and lets staff hold", async () => {
    const plotId = w.plots[0]!.id;
    expect(await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId })).toEqual({
      outcome: "launch_not_open",
      startsAt,
    });
    expect(await fixtures.hold.count({ where: { plotId } })).toBe(0);

    // A walk in hold at the counter is unchanged.
    const staffHold = await as(w.staffA).holds.createForBuyer({
      siteId: w.siteA,
      plotId: w.plots[1]!.id,
      buyer: { mobile: "9123400051", name: "Walk In" },
    });
    expect(staffHold.outcome).toBe("held");

    // During the 10 minute preview the gate still holds; once selection opens, a customer claims as before.
    await startAt("-5 minutes");
    expect((await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId })).outcome).toBe("launch_not_open");
    await startAt("-11 minutes");
    expect((await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId })).outcome).toBe("held");
  });

  it("does not gate a site whose launch is only a draft or was cancelled", async () => {
    const admin = as(w.admin1);
    const launch = await admin.launches.get({ siteId: w.siteA });
    await admin.launches.cancel({
      siteId: w.siteA,
      launchId,
      expectedVersion: launch.launch!.version,
      reason: "Postponed",
    });
    expect((await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: w.plots[0]!.id })).outcome).toBe(
      "held",
    );
    expect((await as(w.customer1.userId).registrations.mine({ siteId: w.siteA })).selectionGate).toBeNull();
  });
});

describe("registrations.mine's selection gate (AC-16)", () => {
  it("names the start the claim refusal names, for every customer, until selection opens", async () => {
    // customer1 is registered on the launch at the counter, customer2 on nothing, and a third member has no buyer row.
    const registered = await as(w.staffA).registrations.registerBuyer({
      siteId: w.siteA,
      buyer: { mobile: "9876543210", name: "Asha Patel" },
    });
    expect(registered.outcome).toBe("registered");
    const noRow = (
      await fixtures.user.create({
        data: { id: randomUUID(), name: "No Row", email: `no-row-${randomUUID()}@example.test` },
      })
    ).id;
    await fixtures.siteMember.create({ data: { tenantId: w.t1, siteId: w.siteA, userId: noRow, role: "customer" } });
    const gates = () =>
      Promise.all(
        [w.customer1.userId, w.customer2.userId, noRow].map(
          async (userId) => (await as(userId).registrations.mine({ siteId: w.siteA })).selectionGate,
        ),
      );

    expect(await as(w.customer2.userId).holds.claim({ siteId: w.siteA, plotId: w.plots[0]!.id })).toEqual({
      outcome: "launch_not_open",
      startsAt,
    });
    expect(await gates()).toEqual([{ startsAt }, { startsAt }, { startsAt }]);

    // During the preview it still names the start; once selection opens it is gone, as the claim's gate is.
    await startAt("-5 minutes");
    const moved = (await fixtures.launch.findUniqueOrThrow({ where: { id: launchId } })).startsAt;
    expect(await gates()).toEqual([{ startsAt: moved }, { startsAt: moved }, { startsAt: moved }]);
    await startAt("-11 minutes");
    expect(await gates()).toEqual([null, null, null]);
  });
});
