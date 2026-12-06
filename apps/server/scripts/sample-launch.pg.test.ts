import { createAccessResolver } from "@site-saathi/api/access/resolver";
import { postgresAccessSource } from "@site-saathi/api/access/source";
import { addDays, indiaDateOf } from "@site-saathi/api/modules/payments/dates";
import { callerFor } from "@site-saathi/api/test/access-world";
import { createBookingWorld } from "@site-saathi/api/test/booking-world";
import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, describe, expect, it } from "vitest";

import { SAMPLE_PRIVACY_CONTACT, seedSampleLaunch } from "./sample-launch";

const app = createTestClient({ poolMax: 4 });
const fixtures = createFixtureClient({ poolMax: 2 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

describe("the seed's launch (spec 0018)", () => {
  it("publishes a launch 30 days ahead through the real procedures, with a privacy contact, once", async () => {
    const w = await createBookingWorld(fixtures);
    const admin = callerFor(resolver, w.admin1).caller;

    expect(await seedSampleLaunch(admin, { tenantId: w.t1, siteId: w.siteA })).toEqual({ launchRows: 1 });
    expect(await admin.builder.privacyContact({ tenantId: w.t1 })).toEqual(SAMPLE_PRIVACY_CONTACT);

    const { launch, now } = await admin.launches.get({ siteId: w.siteA });
    const day = addDays(indiaDateOf(now), 30);
    expect(launch).toMatchObject({
      status: "published",
      startsAt: new Date(`${day}T11:00:00+05:30`),
      onlineClosesAt: new Date(`${addDays(day, -1)}T20:00:00+05:30`),
      cashDeadlineAt: new Date(`${day}T18:00:00+05:30`),
      feePerSelectionPaise: 10_000n,
      maxSelections: 5,
      officeMobile: "9876500000",
    });

    // A second run adds nothing, and an admin's own privacy contact is kept.
    const own = { name: "Builder Privacy", mobile: "9812345670", email: "dpo@builder.example" };
    await admin.builder.setPrivacyContact({ tenantId: w.t1, ...own });
    expect(await seedSampleLaunch(admin, { tenantId: w.t1, siteId: w.siteA })).toEqual({ launchRows: 0 });
    expect(await admin.builder.privacyContact({ tenantId: w.t1 })).toEqual(own);

    const entries = await fixtures.auditEvent.findMany({
      where: { entityType: "launch", entityId: launch!.id },
      orderBy: { seq: "asc" },
    });
    expect(entries.map((entry) => [entry.op, entry.action, entry.actorId])).toEqual([
      ["insert", "launch.save", w.admin1],
      ["update", "launch.publish", w.admin1],
    ]);
  });
});
