import { randomUUID } from "node:crypto";

import { createPrismaClient } from "@site-saathi/db";
import { createFixtureClient, createTestClient, markSoftDeleted } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor as callerWith, denied, loggedText } from "../../test/access-world";
import { createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";

// Spec 0012, the Owners card (AC-9, AC-18, AC-19), against real Postgres as the app login. Site A of the booking
// world is Pre launch, with the world's `owner` as its one land owner; site B is Draft.
const app = createTestClient({ poolMax: 10 });
const fixtures = createFixtureClient({ poolMax: 4 });
// The owner login, only to add and drop a test trigger (the app login cannot change tables).
const owner = createPrismaClient({ DATABASE_URL: inject("ownerDatabaseUrl") }, { poolMax: 1 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect(), owner.$disconnect()]);
});

let w: BookingWorld;
let live: ReturnType<typeof memoryLive>;

beforeEach(async () => {
  w = await createBookingWorld(fixtures, { plotCount: 1 });
  live = memoryLive();
});

const as = (userId: string) => callerWith(resolver, userId, live.live).caller;
const admin = () => as(w.admin1);
const profileOf = (siteId = w.siteA) => admin().sites.profile({ siteId });

/** A new person holding the land owner role on a site of the world's builder, with that membership. */
const landOwner = async (name: string, siteId = w.siteA) => {
  const userId = (
    await fixtures.user.create({ data: { id: randomUUID(), name, email: `owner-${randomUUID()}@example.test` } })
  ).id;
  const member = await fixtures.siteMember.create({ data: { tenantId: w.t1, siteId, userId, role: "land_owner" } });
  return { userId, memberId: member.id };
};

type Owners = NonNullable<Awaited<ReturnType<typeof profileOf>>["owners"]>;
const expectedOf = (owners: Owners) =>
  owners.map(({ id, userId, sharePct, canApproveReserved }) => ({ id, userId, sharePct, canApproveReserved }));

type OwnerRow = { userId: string; sharePct: string; canApproveReserved?: boolean };
const set = async (rows: readonly OwnerRow[], siteId = w.siteA) =>
  admin().sites.setOwners({
    siteId,
    expected: expectedOf((await profileOf(siteId)).owners ?? []),
    owners: rows.map((row) => ({ canApproveReserved: false, ...row })),
  });

const ownerEntries = () =>
  fixtures.auditEvent.findMany({
    where: { entityType: "site_owner", siteId: w.siteA, action: "site.set_owners" },
    orderBy: { seq: "asc" },
    select: { op: true, entityId: true, actorId: true },
  });

describe("saving the owners (AC-9)", () => {
  it("lists land owners with shares totalling 100.00, largest first, each insert audited", async () => {
    const partner = (await landOwner("Partner")).userId;
    const result = await set([
      { userId: partner, sharePct: "40" },
      { userId: w.owner, sharePct: "60.00", canApproveReserved: true },
    ]);
    expect(result).toEqual({
      outcome: "saved",
      owners: [
        { id: expect.any(String), userId: w.owner, name: "owner", sharePct: "60.00", canApproveReserved: true },
        { id: expect.any(String), userId: partner, name: "Partner", sharePct: "40.00", canApproveReserved: false },
      ],
    });
    expect((await ownerEntries()).map(({ op, actorId }) => ({ op, actorId }))).toEqual([
      { op: "insert", actorId: w.admin1 },
      { op: "insert", actorId: w.admin1 },
    ]);
    const profile = await profileOf();
    expect(profile.owners?.map((row) => row.sharePct)).toEqual(["60.00", "40.00"]);
    expect(profile.admin?.warnings).not.toContain("no_owners");
    expect(profile.admin?.ownerCandidates.map((candidate) => candidate.userId).toSorted()).toEqual(
      [w.owner, partner].toSorted(),
    );
  });

  it("updates kept owners in place, soft deletes those left out, and adds new ones, in one save", async () => {
    const [partner, third] = [(await landOwner("Partner")).userId, (await landOwner("Third")).userId];
    const first = await set([
      { userId: w.owner, sharePct: "60" },
      { userId: partner, sharePct: "40" },
    ]);
    if (first.outcome !== "saved") throw new Error(first.outcome);
    const ownerRow = first.owners.find((row) => row.userId === w.owner)!;
    const partnerRow = first.owners.find((row) => row.userId === partner)!;

    const second = await set([
      { userId: w.owner, sharePct: "50", canApproveReserved: true },
      { userId: third, sharePct: "50" },
    ]);
    expect(second).toMatchObject({
      outcome: "saved",
      owners: [
        { id: ownerRow.id, userId: w.owner, sharePct: "50.00", canApproveReserved: true },
        { userId: third, sharePct: "50.00" },
      ],
    });
    // Naming deletedAt turns the soft delete read filter off.
    expect(
      await fixtures.siteOwner.findFirst({ where: { id: partnerRow.id, deletedAt: { not: null } } }),
    ).toMatchObject({ deletedBy: w.admin1, sharePct: expect.anything() });

    const ops = (await ownerEntries()).filter((entry) => entry.entityId !== ownerRow.id || entry.op !== "insert");
    expect(ops.map((entry) => entry.op).toSorted()).toEqual(["insert", "insert", "update", "update"]);
  });

  it("saves an empty list, which shows no owners", async () => {
    await set([{ userId: w.owner, sharePct: "100" }]);
    expect(await set([])).toEqual({ outcome: "saved", owners: [] });
    const profile = await profileOf();
    expect(profile.owners).toEqual([]);
    expect(profile.admin?.warnings).toContain("no_owners");
  });

  it("adds shares as whole hundredths: three thirds of 33.33 are refused, 33.34 + 33.33 + 33.33 saves", async () => {
    const [b, c] = [(await landOwner("B")).userId, (await landOwner("C")).userId];
    expect(
      await set([
        { userId: w.owner, sharePct: "33.33" },
        { userId: b, sharePct: "33.33" },
        { userId: c, sharePct: "33.33" },
      ]),
    ).toEqual({ outcome: "shares_not_100", totalPct: "99.99" });
    expect(
      await set([
        { userId: w.owner, sharePct: "100.00" },
        { userId: b, sharePct: "0.01" },
      ]),
    ).toEqual({
      outcome: "shares_not_100",
      totalPct: "100.01",
    });
    expect((await profileOf()).owners).toEqual([]);
    expect(
      await set([
        { userId: w.owner, sharePct: "33.34" },
        { userId: b, sharePct: "33.33" },
        { userId: c, sharePct: "33.33" },
      ]),
    ).toMatchObject({
      outcome: "saved",
      owners: [{ sharePct: "33.34" }, { sharePct: "33.33" }, { sharePct: "33.33" }],
    });
  });

  it("refuses the same person twice with the later row, and writes nothing", async () => {
    expect(
      await set([
        { userId: w.owner, sharePct: "50" },
        { userId: w.owner, sharePct: "50" },
      ]),
    ).toEqual({ outcome: "duplicate_owner", rowIndex: 1 });
    expect((await profileOf()).owners).toEqual([]);
  });

  it("refuses anyone without a live land owner role on this site", async () => {
    const elsewhere = (await landOwner("Elsewhere", w.siteB)).userId;
    const { userId: removed, memberId } = await landOwner("Removed");
    await markSoftDeleted(fixtures, "site_member", memberId, w.admin1);
    expect(
      await set([
        { userId: w.owner, sharePct: "25" },
        { userId: w.staffA, sharePct: "25" },
        { userId: elsewhere, sharePct: "25" },
        { userId: removed, sharePct: "25" },
      ]),
    ).toEqual({ outcome: "not_land_owner", userIds: [w.staffA, elsewhere, removed] });
    expect((await profileOf()).admin?.ownerCandidates).toEqual([{ userId: w.owner, name: "owner" }]);
  });

  it("refuses a share of 0, over 100, or with 3 decimal places", async () => {
    for (const sharePct of ["0", "100.5", "33.333", "-10", "ten"]) {
      await denied(set([{ userId: w.owner, sharePct }]), "BAD_REQUEST");
    }
  });
});

describe("the total at commit (AC-9, AC-22)", () => {
  it("answers a broken total the service missed as a logged internal error, and writes nothing", async () => {
    const trigger = `test_halve_${randomUUID().replaceAll("-", "")}`;
    // As the owner, a trigger that halves every share this site inserts, so the list the service checked no longer
    // totals 100.00 when `site_owner_shares_total` runs at commit.
    await owner.$executeRawUnsafe(
      `CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
         NEW.share_pct := NEW.share_pct / 2;
         RETURN NEW;
       END $$`,
    );
    await owner.$executeRawUnsafe(
      `CREATE TRIGGER ${trigger} BEFORE INSERT ON site_owner FOR EACH ROW
       WHEN (NEW.site_id = '${w.siteA}'::uuid) EXECUTE FUNCTION ${trigger}()`,
    );
    const { caller, calls } = callerWith(resolver, w.admin1, live.live);
    try {
      await denied(
        caller.sites.setOwners({
          siteId: w.siteA,
          expected: [],
          owners: [{ userId: w.owner, sharePct: "100", canApproveReserved: false }],
        }),
        "INTERNAL_SERVER_ERROR",
      );
    } finally {
      await owner.$executeRawUnsafe(`DROP TRIGGER ${trigger} ON site_owner`);
      await owner.$executeRawUnsafe(`DROP FUNCTION ${trigger}()`);
    }
    expect(calls).toContainEqual({
      method: "error",
      args: [
        expect.anything(),
        { sites: { action: "set_owners", siteId: w.siteA, brokenInvariant: "site_owner_shares_total" } },
      ],
    });
    expect(await fixtures.siteOwner.count({ where: { siteId: w.siteA } })).toBe(0);
  });
});

describe("stale saves (AC-19)", () => {
  it("answers a list changed since it was read with the live owners, and writes nothing", async () => {
    const partner = (await landOwner("Partner")).userId;
    const read = expectedOf((await profileOf()).owners ?? []);
    await set([{ userId: w.owner, sharePct: "100" }]);
    const result = await admin().sites.setOwners({
      siteId: w.siteA,
      expected: read,
      owners: [{ userId: partner, sharePct: "100", canApproveReserved: false }],
    });
    expect(result).toMatchObject({
      outcome: "stale",
      current: [{ userId: w.owner, name: "owner", sharePct: "100.00" }],
    });
    expect((await profileOf()).owners?.map((row) => row.userId)).toEqual([w.owner]);

    // A share read as "100" still matches the stored 100.00.
    const [stored] = expectedOf((await profileOf()).owners ?? []);
    expect(
      await admin().sites.setOwners({
        siteId: w.siteA,
        expected: [{ ...stored!, sharePct: "100" }],
        owners: [{ userId: w.owner, sharePct: "100", canApproveReserved: true }],
      }),
    ).toMatchObject({ outcome: "saved", owners: [{ canApproveReserved: true }] });
  });
});

describe("who saves the owners (AC-2, AC-14, AC-18)", () => {
  it("refuses everyone but a builder admin, recording the denial", async () => {
    for (const userId of [w.staffA, w.accountant, w.owner]) {
      await denied(
        as(userId).sites.setOwners({
          siteId: w.siteA,
          expected: [],
          owners: [{ userId: w.owner, sharePct: "100", canApproveReserved: true }],
        }),
        "FORBIDDEN",
        "no_permission",
      );
    }
    expect(await fixtures.siteOwner.count({ where: { siteId: w.siteA } })).toBe(0);
    const denials = await fixtures.auditEvent.count({
      where: { kind: "event", outcome: "denied", action: "site.edit", siteId: w.siteA },
    });
    expect(denials).toBe(3);
  });

  it("refuses a Closed site with site_closed", async () => {
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "closed" } });
    await denied(set([{ userId: w.owner, sharePct: "100" }]), "PRECONDITION_FAILED", "site_closed");
  });

  it("shows the saved owners to land owners and accountants, and leaves them out for staff and customers", async () => {
    await set([{ userId: w.owner, sharePct: "100", canApproveReserved: true }]);
    for (const userId of [w.owner, w.accountant]) {
      expect((await as(userId).sites.profile({ siteId: w.siteA })).owners, userId).toEqual([
        expect.objectContaining({ userId: w.owner, name: "owner", sharePct: "100.00", canApproveReserved: true }),
      ]);
    }
    for (const userId of [w.staffA, w.customer1.userId]) {
      expect("owners" in (await as(userId).sites.profile({ siteId: w.siteA })), userId).toBe(false);
    }
  });
});

describe("observability (spec 0012)", () => {
  it("puts the counts on the wide event, never names or shares", async () => {
    const partner = (await landOwner("Meera Partner")).userId;
    const { caller, calls } = callerWith(resolver, w.admin1, live.live);
    await caller.sites.setOwners({
      siteId: w.siteA,
      expected: [],
      owners: [
        { userId: w.owner, sharePct: "62.5", canApproveReserved: false },
        { userId: partner, sharePct: "37.5", canApproveReserved: false },
      ],
    });
    expect(calls).toContainEqual({
      method: "set",
      args: [{ sites: { action: "set_owners", siteId: w.siteA, kept: 0, added: 2, removed: 0, outcome: "saved" } }],
    });
    const logged = loggedText(calls);
    expect(logged).not.toContain("Meera");
    expect(logged).not.toContain("62.5");
    expect(live.published).toEqual([]);
  });
});
