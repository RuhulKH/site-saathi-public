import { randomUUID } from "node:crypto";

import { createAccessResolver } from "@site-saathi/api/access/resolver";
import { postgresAccessSource } from "@site-saathi/api/access/source";
import { callerFor } from "@site-saathi/api/test/access-world";
import { createBookingWorld, publishTestMap, type BookingWorld } from "@site-saathi/api/test/booking-world";
import { auditedTransaction } from "@site-saathi/db";
import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, describe, expect, it } from "vitest";

import { SAMPLE_APPROVALS, SAMPLE_PROFILE, seedSampleProfile } from "./sample-profile";

const app = createTestClient({ poolMax: 4 });
const fixtures = createFixtureClient({ poolMax: 2 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

const SEED = { actorType: "system", actorId: "script:seed", action: "script:seed" } as const;

/** Site A of the booking world with a second land owner, the partner the seed lists beside the world's owner. */
async function worldWithPartner(): Promise<BookingWorld & { partner: string }> {
  const w = await createBookingWorld(fixtures);
  const partner = (
    await fixtures.user.create({
      data: { id: randomUUID(), name: "partner", email: `partner-${randomUUID()}@example.test` },
    })
  ).id;
  await fixtures.siteMember.create({ data: { tenantId: w.t1, siteId: w.siteA, userId: partner, role: "land_owner" } });
  return { ...w, partner };
}

const seed = (w: BookingWorld & { partner: string }) =>
  auditedTransaction(fixtures, SEED, (tx) =>
    seedSampleProfile(tx, { tenantId: w.t1, siteId: w.siteA, owners: { landOwner: w.owner, partner: w.partner } }),
  );

describe("the seed's site profile (spec 0012, AC-20)", () => {
  it("fills the profile and lists two owners once, then passes the launch check with a published map", async () => {
    const w = await worldWithPartner();
    const admin = callerFor(resolver, w.admin1).caller;

    expect(await seed(w)).toEqual({ cardRows: 2, approvalRows: 3, ownerRows: 2 });
    const profile = await admin.sites.profile({ siteId: w.siteA });
    expect(profile.site).toMatchObject({
      address: SAMPLE_PROFILE.address,
      location: SAMPLE_PROFILE.location,
      totalAreaSqft: SAMPLE_PROFILE.totalAreaSqft,
      surveyNumbers: [...SAMPLE_PROFILE.surveyNumbers],
    });
    expect(profile.approvals.map(({ kind, number, issuedOn, expiry }) => ({ kind, number, issuedOn, expiry }))).toEqual(
      SAMPLE_APPROVALS.map(({ kind, number, issuedOn, validYears }) => ({
        kind,
        number,
        issuedOn,
        expiry: validYears === null ? null : expect.objectContaining({ state: "valid" }),
      })),
    );
    expect(profile.owners).toEqual([
      expect.objectContaining({ userId: w.owner, sharePct: "60.00", canApproveReserved: true }),
      expect.objectContaining({ userId: w.partner, sharePct: "40.00", canApproveReserved: false }),
    ]);
    expect(profile.admin).toMatchObject({ missing: ["map"], warnings: [] });
    // Written as the seed, like every other sample row.
    expect(
      await fixtures.auditEvent.count({ where: { tenantId: w.t1, entityType: "site_owner", actorId: "script:seed" } }),
    ).toBe(2);

    const before = await admin.sites.profile({ siteId: w.siteA });
    expect(await seed(w)).toEqual({ cardRows: 0, approvalRows: 0, ownerRows: 0 });
    expect(await admin.sites.profile({ siteId: w.siteA })).toEqual(before);

    await publishTestMap(fixtures, { tenantId: w.t1, siteId: w.siteA, by: w.admin1 });
    expect((await admin.sites.profile({ siteId: w.siteA })).admin).toMatchObject({ missing: [], warnings: [] });
    expect(
      await admin.sites.changeStatus({ siteId: w.siteA, move: "launch", expectedStatus: "pre_launch" }),
    ).toMatchObject({ outcome: "changed", status: "launched" });
  });

  it("keeps whatever an admin already filled in: a card, an approval of its kind, and the owners", async () => {
    const w = await worldWithPartner();
    await fixtures.site.update({ where: { id: w.siteA }, data: { addressDistrict: "Gandhinagar" } });
    await fixtures.siteApproval.create({
      data: { tenantId: w.t1, siteId: w.siteA, kind: "rera", number: "PR/GJ/OWN/1" },
    });
    await fixtures.siteOwner.create({
      data: { tenantId: w.t1, siteId: w.siteA, userId: w.partner, sharePct: 100, canApproveReserved: false },
    });

    expect(await seed(w)).toEqual({ cardRows: 1, approvalRows: 2, ownerRows: 0 });
    const profile = await callerFor(resolver, w.admin1).caller.sites.profile({ siteId: w.siteA });
    expect(profile.site.address).toEqual({
      line: null,
      locality: null,
      taluka: null,
      district: "Gandhinagar",
      state: null,
      pin: null,
    });
    expect(profile.site.location).toBeNull();
    expect(profile.site.totalAreaSqft).toBe(SAMPLE_PROFILE.totalAreaSqft);
    expect(profile.approvals.map((row) => [row.kind, row.number])).toEqual([
      ["rera", "PR/GJ/OWN/1"],
      ["na_order", SAMPLE_APPROVALS[1].number],
      ["layout_approval", SAMPLE_APPROVALS[2].number],
    ]);
    expect(profile.owners).toEqual([expect.objectContaining({ userId: w.partner, sharePct: "100.00" })]);
  });
});
