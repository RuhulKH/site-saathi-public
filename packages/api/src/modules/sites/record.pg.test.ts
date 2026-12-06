import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor as callerWith, denied, loggedText } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";
import { addressReadOf, detailsReadOf, landReadOf } from "./rules";

// Spec 0012, the record cards (AC-2 to AC-8, AC-19), against real Postgres as the app login. Site A of the booking
// world is Pre launch with code AP; site B is Draft; site C belongs to another builder.
const app = createTestClient({ poolMax: 10 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

let w: BookingWorld;
let live: ReturnType<typeof memoryLive>;

beforeEach(async () => {
  w = await createBookingWorld(fixtures, { plotCount: 3 });
  live = memoryLive();
});

const as = (userId: string) => callerWith(resolver, userId, live.live).caller;
const admin = () => as(w.admin1);
const siteOf = async (siteId: string) => (await admin().sites.profile({ siteId })).site;

const siteEntries = (siteId: string) =>
  fixtures.auditEvent.findMany({
    where: { entityType: "site", entityId: siteId, op: "update", action: "site.update_profile" },
    orderBy: { seq: "asc" },
    select: { actorId: true, changedFields: true },
  });

const todayInIndia = async (days = 0) => {
  const [row] = await fixtures.$queryRaw<{ day: string }[]>`
    SELECT ((now() AT TIME ZONE 'Asia/Kolkata')::date + ${days}::int)::text AS day`;
  return row!.day;
};

describe("the Details card (AC-3)", () => {
  it("saves a Draft site's name, code, and slug in one audited write", async () => {
    const site = await siteOf(w.siteB);
    const result = await admin().sites.updateProfile({
      siteId: w.siteB,
      card: "details",
      expected: detailsReadOf(site),
      values: { name: "  Shree Ganesh Nagar ", code: "sgn1", slug: `Ganesh-${w.t1.slice(0, 8)}` },
    });
    expect(result).toMatchObject({
      outcome: "saved",
      site: { name: "Shree Ganesh Nagar", code: "SGN1", slug: `ganesh-${w.t1.slice(0, 8)}` },
    });
    expect(await siteEntries(w.siteB)).toEqual([
      { actorId: w.admin1, changedFields: expect.arrayContaining(["name", "code", "slug"]) },
    ]);
  });

  it("freezes the slug once the site leaves Draft, in the service and in the database", async () => {
    const site = await siteOf(w.siteA);
    expect(
      await admin().sites.updateProfile({
        siteId: w.siteA,
        card: "details",
        expected: detailsReadOf(site),
        values: { ...detailsReadOf(site), slug: "another-slug" },
      }),
    ).toEqual({ outcome: "slug_frozen" });
    await expect(fixtures.$executeRaw`UPDATE site SET slug = 'raw-slug' WHERE id = ${w.siteA}::uuid`).rejects.toThrow(
      /site_slug_frozen/,
    );
    // The name still changes.
    expect(
      await admin().sites.updateProfile({
        siteId: w.siteA,
        card: "details",
        expected: detailsReadOf(site),
        values: { ...detailsReadOf(site), name: "Aladdin Park Phase 1" },
      }),
    ).toMatchObject({ outcome: "saved", site: { name: "Aladdin Park Phase 1", slug: site.slug } });
  });

  it("refuses a slug a live site of another builder has, and a code this builder used", async () => {
    const taken = `taken-${randomUUID().slice(0, 8)}`;
    await fixtures.site.update({ where: { id: w.siteC }, data: { slug: taken } });
    const site = await siteOf(w.siteB);
    const save = (values: Partial<ReturnType<typeof detailsReadOf>>) =>
      admin().sites.updateProfile({
        siteId: w.siteB,
        card: "details",
        expected: detailsReadOf(site),
        values: { ...detailsReadOf(site), ...values },
      });
    expect(await save({ slug: taken })).toEqual({ outcome: "slug_taken" });
    expect(await save({ code: "AP" })).toEqual({ outcome: "code_taken" });
    expect(await siteOf(w.siteB)).toMatchObject({ slug: site.slug, code: site.code });
  });

  it("freezes the code from the site's first booking", async () => {
    await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "direct", plotId: w.plots[0]!.id, buyer: { mobile: "9876500001", name: "Meera Shah" } },
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise: 1_00_000_00n,
    });
    const profile = await admin().sites.profile({ siteId: w.siteA });
    expect(profile.admin?.codeFrozen).toBe(true);
    expect(
      await admin().sites.updateProfile({
        siteId: w.siteA,
        card: "details",
        expected: detailsReadOf(profile.site),
        values: { ...detailsReadOf(profile.site), code: "APX" },
      }),
    ).toEqual({ outcome: "code_frozen" });
  });
});

describe("the Address and Land cards (AC-4 to AC-6)", () => {
  it("saves the address parts and coordinates, empty parts as not added", async () => {
    const site = await siteOf(w.siteA);
    const result = await admin().sites.updateProfile({
      siteId: w.siteA,
      card: "address",
      expected: addressReadOf(site),
      values: {
        line: " Survey 214, Nana Chiloda ",
        locality: "",
        taluka: "Dehgam",
        district: "Ahmedabad",
        state: "GJ",
        pin: "382330",
        lat: "23.0225",
        lng: "72.571400",
      },
    });
    expect(result).toMatchObject({
      outcome: "saved",
      site: {
        address: {
          line: "Survey 214, Nana Chiloda",
          locality: null,
          taluka: "Dehgam",
          district: "Ahmedabad",
          state: "GJ",
          pin: "382330",
        },
        location: { lat: "23.022500", lng: "72.571400" },
      },
    });
    const profile = await admin().sites.profile({ siteId: w.siteA });
    expect(profile.admin?.warnings).not.toContain("address_incomplete");
  });

  it("refuses half a location, a state outside the list, a PIN starting with 0, and a repeated survey number", async () => {
    const site = await siteOf(w.siteA);
    const address = { ...addressReadOf(site), state: "GJ" as const, pin: null, lat: null, lng: null };
    const saveAddress = (values: Record<string, unknown>) =>
      admin().sites.updateProfile({
        siteId: w.siteA,
        card: "address",
        expected: addressReadOf(site),
        values: { ...address, ...values } as typeof address,
      });
    await denied(saveAddress({ lat: "23.02" }), "BAD_REQUEST");
    await denied(saveAddress({ state: "ZZ" }), "BAD_REQUEST");
    await denied(saveAddress({ pin: "012345" }), "BAD_REQUEST");
    await denied(saveAddress({ lat: "91", lng: "72" }), "BAD_REQUEST");
    await denied(
      admin().sites.updateProfile({
        siteId: w.siteA,
        card: "land",
        expected: landReadOf(site),
        values: { totalAreaSqft: "52000", surveyNumbers: ["214", "214 "] },
      }),
      "BAD_REQUEST",
    );
  });

  it("saves the total area and survey numbers in the order entered", async () => {
    const site = await siteOf(w.siteA);
    expect(
      await admin().sites.updateProfile({
        siteId: w.siteA,
        card: "land",
        expected: landReadOf(site),
        values: { totalAreaSqft: "52000.5", surveyNumbers: ["215/A", " 214 "] },
      }),
    ).toMatchObject({ outcome: "saved", site: { totalAreaSqft: "52000.50", surveyNumbers: ["215/A", "214"] } });
  });
});

describe("stale saves (AC-19)", () => {
  it("answers a card changed since it was read with the stored values, and writes nothing", async () => {
    const read = await siteOf(w.siteA);
    const first = await admin().sites.updateProfile({
      siteId: w.siteA,
      card: "address",
      expected: addressReadOf(read),
      values: { ...addressReadOf(read), district: "Ahmedabad", state: "GJ" },
    });
    expect(first.outcome).toBe("saved");

    const second = await admin().sites.updateProfile({
      siteId: w.siteA,
      card: "address",
      expected: addressReadOf(read),
      values: { ...addressReadOf(read), district: "Gandhinagar", state: "GJ" },
    });
    expect(second).toEqual({
      outcome: "stale",
      current: { card: "address", values: expect.objectContaining({ district: "Ahmedabad", state: "GJ" }) },
    });
    expect((await siteOf(w.siteA)).address.district).toBe("Ahmedabad");
    expect(await siteEntries(w.siteA)).toHaveLength(1);

    // Another card read at the same time still saves.
    expect(
      await admin().sites.updateProfile({
        siteId: w.siteA,
        card: "land",
        expected: landReadOf(read),
        values: { totalAreaSqft: "1000", surveyNumbers: [] },
      }),
    ).toMatchObject({ outcome: "saved" });
  });
});

describe("the Approvals card (AC-7, AC-8)", () => {
  const approvals = async (siteId = w.siteA) => (await admin().sites.profile({ siteId })).approvals;
  const expectedOf = (rows: Awaited<ReturnType<typeof approvals>>) =>
    rows.map(({ id, kind, label, number, issuedOn, expiresOn }) => ({ id, kind, label, number, issuedOn, expiresOn }));
  const set = async (rows: Parameters<ReturnType<typeof admin>["sites"]["setApprovals"]>[0]["approvals"]) =>
    admin().sites.setApprovals({ siteId: w.siteA, expected: expectedOf(await approvals()), approvals: rows });

  it("writes the list: changed rows in place, new rows inserted, missing rows soft deleted, all audited", async () => {
    const today = await todayInIndia();
    const first = await set([
      { kind: "rera", label: null, number: "PR/GJ/1", issuedOn: today, expiresOn: null },
      { kind: "other", label: "Fire NOC", number: "F-1", issuedOn: null, expiresOn: null },
    ]);
    expect(first).toMatchObject({
      outcome: "saved",
      approvals: [
        { kind: "rera", number: "PR/GJ/1", issuedOn: today, expiry: null },
        { kind: "other", label: "Fire NOC" },
      ],
    });
    if (first.outcome !== "saved") throw new Error(first.outcome);
    const [rera, fire] = first.approvals;

    const second = await set([
      {
        id: rera!.id,
        kind: "rera",
        label: null,
        number: "PR/GJ/2",
        issuedOn: today,
        expiresOn: await todayInIndia(30),
      },
      { kind: "na_order", label: null, number: "NA-7", issuedOn: null, expiresOn: null },
    ]);
    expect(second).toMatchObject({
      outcome: "saved",
      approvals: [
        { id: rera!.id, number: "PR/GJ/2", expiry: { state: "expiring", daysLeft: 30 } },
        { kind: "na_order", number: "NA-7" },
      ],
    });
    // Naming deletedAt turns the soft delete read filter off.
    const removed = await fixtures.siteApproval.findFirst({ where: { id: fire!.id, deletedAt: { not: null } } });
    expect(removed).toMatchObject({ deletedBy: w.admin1, deletedAt: expect.any(Date) });

    const entries = await fixtures.auditEvent.findMany({
      where: { entityType: "site_approval", action: "site.set_approvals" },
      orderBy: { seq: "asc" },
      select: { op: true, entityId: true },
    });
    expect(entries.filter((entry) => entry.entityId === rera!.id).map((entry) => entry.op)).toEqual([
      "insert",
      "update",
    ]);
    expect(entries.some((entry) => entry.entityId === fire!.id && entry.op === "update")).toBe(true);
  });

  it("replaces a removed RERA row with a new one, and lets own approvals trade labels, in one save", async () => {
    const first = await set([
      { kind: "rera", label: null, number: "PR/OLD", issuedOn: null, expiresOn: null },
      { kind: "other", label: "Fire NOC", number: "F-1", issuedOn: null, expiresOn: null },
      { kind: "other", label: "Water", number: "W-1", issuedOn: null, expiresOn: null },
    ]);
    if (first.outcome !== "saved") throw new Error(first.outcome);
    const [, fire, water] = first.approvals;
    const second = await set([
      { kind: "rera", label: null, number: "PR/NEW", issuedOn: null, expiresOn: null },
      { id: fire!.id, kind: "other", label: "Water", number: "F-1", issuedOn: null, expiresOn: null },
      { id: water!.id, kind: "other", label: "Fire NOC", number: "W-1", issuedOn: null, expiresOn: null },
    ]);
    expect(second).toMatchObject({ outcome: "saved" });
    if (second.outcome !== "saved") throw new Error(second.outcome);
    const rows = second.approvals.map((row) => [row.kind, row.label, row.number]);
    expect(rows).toHaveLength(3);
    expect(rows).toEqual(
      expect.arrayContaining([
        ["rera", null, "PR/NEW"],
        ["other", "Water", "F-1"],
        ["other", "Fire NOC", "W-1"],
      ]),
    );
  });

  it("names the row it refuses, and writes nothing", async () => {
    const tomorrow = await todayInIndia(1);
    const row = (label: string, extra: Record<string, unknown> = {}) => ({
      kind: "other" as const,
      label,
      number: "X-1",
      issuedOn: null,
      expiresOn: null,
      ...extra,
    });
    expect(await set([row("Fire NOC"), row("fire noc")])).toEqual({ outcome: "duplicate_label", rowIndex: 1 });
    expect(
      await set([
        { kind: "rera", label: null, number: "1", issuedOn: null, expiresOn: null },
        { kind: "rera", label: null, number: "2", issuedOn: null, expiresOn: null },
      ]),
    ).toEqual({ outcome: "duplicate_kind", rowIndex: 1 });
    expect(await set([row("A"), row("B", { issuedOn: tomorrow })])).toEqual({
      outcome: "issued_in_future",
      rowIndex: 1,
    });
    expect(await set([row("A", { issuedOn: "2026-01-10", expiresOn: "2026-01-09" })])).toEqual({
      outcome: "expiry_before_issue",
      rowIndex: 0,
    });
    expect(await approvals()).toEqual([]);
  });

  it("answers stale when the list changed since it was read", async () => {
    const read = expectedOf(await approvals());
    await set([{ kind: "na_order", label: null, number: "NA-1", issuedOn: null, expiresOn: null }]);
    const result = await admin().sites.setApprovals({
      siteId: w.siteA,
      expected: read,
      approvals: [{ kind: "layout_approval", label: null, number: "L-1", issuedOn: null, expiresOn: null }],
    });
    expect(result).toMatchObject({ outcome: "stale", current: [{ kind: "na_order", number: "NA-1" }] });
    expect((await approvals()).map((row) => row.kind)).toEqual(["na_order"]);
  });

  it("refuses an id from another site, and an existing row given another kind", async () => {
    const other = await fixtures.siteApproval.create({
      data: { tenantId: w.t1, siteId: w.siteB, kind: "rera", number: "B-1" },
    });
    await denied(
      set([{ id: other.id, kind: "rera", label: null, number: "B-2", issuedOn: null, expiresOn: null }]),
      "NOT_FOUND",
    );
    const first = await set([{ kind: "na_order", label: null, number: "NA-1", issuedOn: null, expiresOn: null }]);
    if (first.outcome !== "saved") throw new Error(first.outcome);
    await denied(
      set([{ id: first.approvals[0]!.id, kind: "rera", label: null, number: "NA-1", issuedOn: null, expiresOn: null }]),
      "BAD_REQUEST",
      "approval_kind_changed",
    );
  });
});

describe("who saves the record (AC-2, AC-14)", () => {
  it("refuses everyone but a builder admin, recording the denial", async () => {
    const site = await siteOf(w.siteA);
    for (const userId of [w.staffA, w.accountant, w.owner]) {
      await denied(
        as(userId).sites.updateProfile({
          siteId: w.siteA,
          card: "land",
          expected: landReadOf(site),
          values: { totalAreaSqft: "1", surveyNumbers: [] },
        }),
        "FORBIDDEN",
        "no_permission",
      );
      await denied(
        as(userId).sites.setApprovals({ siteId: w.siteA, expected: [], approvals: [] }),
        "FORBIDDEN",
        "no_permission",
      );
    }
    const denials = await fixtures.auditEvent.count({
      where: { kind: "event", outcome: "denied", action: "site.edit", siteId: w.siteA },
    });
    expect(denials).toBeGreaterThan(0);
  });

  it("refuses every card on a Closed site with site_closed", async () => {
    const site = await siteOf(w.siteA);
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "closed" } });
    await denied(
      admin().sites.updateProfile({
        siteId: w.siteA,
        card: "details",
        expected: detailsReadOf(site),
        values: { ...detailsReadOf(site), name: "Renamed" },
      }),
      "PRECONDITION_FAILED",
      "site_closed",
    );
    await denied(
      admin().sites.setApprovals({ siteId: w.siteA, expected: [], approvals: [] }),
      "PRECONDITION_FAILED",
      "site_closed",
    );
  });
});

describe("observability (spec 0012)", () => {
  it("puts the card and counts on the wide event, never the values", async () => {
    const site = await siteOf(w.siteA);
    const { caller, calls } = callerWith(resolver, w.admin1, live.live);
    await caller.sites.updateProfile({
      siteId: w.siteA,
      card: "address",
      expected: addressReadOf(site),
      values: { ...addressReadOf(site), line: "Near Meera's farm", state: null },
    });
    await caller.sites.setApprovals({
      siteId: w.siteA,
      expected: [],
      approvals: [{ kind: "other", label: "Meera NOC", number: "M-1", issuedOn: null, expiresOn: null }],
    });
    expect(calls).toContainEqual({
      method: "set",
      args: [{ sites: { action: "update_profile", siteId: w.siteA, card: "address", outcome: "saved" } }],
    });
    expect(calls).toContainEqual({
      method: "set",
      args: [{ sites: { action: "set_approvals", siteId: w.siteA, kept: 0, added: 1, removed: 0, outcome: "saved" } }],
    });
    expect(loggedText(calls)).not.toContain("Meera");
  });
});
