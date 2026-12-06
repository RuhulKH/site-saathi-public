import { randomUUID } from "node:crypto";

import type { AuditContext } from "@site-saathi/db";
import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { publishTestPriceList } from "@site-saathi/db/test/prices";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor as callerWith, denied, loggedText } from "../../test/access-world";
import {
  BOOKING_WORLD_PRICE_PAISE,
  createBookingWorld,
  publishTestMap,
  type BookingWorld,
} from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";
import type { SiteMove, SiteStatus } from "./rules";
import { reopenFreedSites } from "./sweep";

// Spec 0012, the status path and the Site profile read (AC-10 to AC-15, AC-17, AC-18), against real Postgres as
// the app login. Site A of the booking world starts Pre launch with a price list in force and a default plan.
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

const move = (move: SiteMove, expectedStatus: SiteStatus, note?: string, userId = w.admin1) =>
  as(userId).sites.changeStatus({ siteId: w.siteA, move, expectedStatus, ...(note === undefined ? {} : { note }) });

const statusOfA = async () =>
  (await fixtures.site.findUniqueOrThrow({ where: { id: w.siteA }, select: { status: true } })).status;

const publishMapOnA = () => publishTestMap(fixtures, { tenantId: w.t1, siteId: w.siteA, by: w.admin1 });

async function launchedA() {
  await publishMapOnA();
  const result = await move("launch", "pre_launch");
  if (result.outcome !== "changed") throw new Error(`launch: ${result.outcome}`);
}

const setPlotsOfA = (status: "booked" | "available" | "held") =>
  fixtures.plot.updateMany({ where: { siteId: w.siteA }, data: { status } });

const moveEntries = () =>
  fixtures.auditEvent.findMany({
    // The row changes only: a super admin's call also leaves an access event with the action.
    where: { entityType: "site", entityId: w.siteA, action: "site.change_status", op: "update" },
    orderBy: { seq: "asc" },
    select: { reason: true, actorId: true, changedFields: true },
  });

describe("Launch site (AC-11)", () => {
  it("is refused until the site has a published map, a price list in force, and a default plan", async () => {
    await fixtures.paymentPlan.updateMany({ where: { siteId: w.siteA }, data: { isDefault: false } });
    expect(await move("launch", "pre_launch")).toEqual({ outcome: "not_ready", missing: ["map", "default_plan"] });
    expect(await statusOfA()).toBe("pre_launch");
    expect(live.published).toEqual([]);

    await publishMapOnA();
    await fixtures.paymentPlan.updateMany({ where: { siteId: w.siteA }, data: { isDefault: true } });
    const result = await move("launch", "pre_launch", "  Bookings open on Sunday  ");
    expect(result).toMatchObject({ outcome: "changed", status: "launched" });
    expect(await statusOfA()).toBe("launched");
    expect(live.published).toEqual([
      expect.objectContaining({ type: "site.status_changed", siteId: w.siteA, status: "launched" }),
    ]);
    expect(await moveEntries()).toEqual([
      {
        reason: "Bookings open on Sunday",
        actorId: w.admin1,
        changedFields: expect.arrayContaining(["status", "status_changed_at"]),
      },
    ]);
  });

  it("reads a price list that only starts later as missing", async () => {
    // Site B has a default plan and no map; its only list starts tomorrow.
    await fixtures.site.update({ where: { id: w.siteB }, data: { status: "pre_launch" } });
    await publishTestPriceList(
      fixtures,
      { tenantId: w.t1, siteId: w.siteB },
      { effectiveFrom: new Date(Date.now() + 86_400_000) },
    );
    expect(
      await as(w.admin1).sites.changeStatus({ siteId: w.siteB, move: "launch", expectedStatus: "pre_launch" }),
    ).toEqual({ outcome: "not_ready", missing: ["map", "price_list"] });
  });
});

describe("the allowed moves (AC-10, AC-15)", () => {
  it("answers status_changed when the site is no longer where the admin saw it, and changes nothing", async () => {
    expect(await move("undo_launch", "launched", "Wrong day")).toEqual({
      outcome: "status_changed",
      status: "pre_launch",
    });
    expect(await move("close", "pre_launch")).toEqual({ outcome: "not_allowed" });
    expect(await statusOfA()).toBe("pre_launch");
  });

  it("lets one of two admins pressing at once move the site; the other sees status_changed", async () => {
    await publishMapOnA();
    const results = await Promise.all([
      move("launch", "pre_launch"),
      move("launch", "pre_launch", undefined, w.superAdmin),
    ]);
    expect(results.map((result) => result.outcome).toSorted()).toEqual(["changed", "status_changed"]);
    expect(await moveEntries()).toHaveLength(1);
  });

  it("asks a reason of 3 or more characters for Undo launch, and records it", async () => {
    await launchedA();
    expect(await move("undo_launch", "launched")).toEqual({ outcome: "reason_required" });
    expect(await move("undo_launch", "launched", " ok ")).toEqual({ outcome: "reason_required" });
    expect(await move("undo_launch", "launched", "Map needs a fix")).toMatchObject({
      outcome: "changed",
      status: "pre_launch",
    });
    expect((await moveEntries()).at(-1)).toMatchObject({ reason: "Map needs a fix" });
  });

  it("refuses everyone but a builder admin, recording the denial", async () => {
    for (const userId of [w.staffA, w.accountant, w.owner]) {
      await denied(move("launch", "pre_launch", undefined, userId), "FORBIDDEN", "no_permission");
    }
    expect(await statusOfA()).toBe("pre_launch");
  });
});

describe("Mark sold out, Close site, and Reopen (AC-12 to AC-14)", () => {
  it("waits for every Available and Held plot, then closes and reopens on Sold out", async () => {
    await launchedA();
    await fixtures.plot.update({ where: { id: w.plots[0]!.id }, data: { status: "held" } });
    expect(await move("mark_sold_out", "launched")).toEqual({ outcome: "plots_unsold", available: 2, held: 1 });

    await setPlotsOfA("booked");
    expect(await move("mark_sold_out", "launched")).toMatchObject({ outcome: "changed", status: "sold_out" });
    expect(await move("close", "sold_out", "Handed over")).toMatchObject({ outcome: "changed", status: "closed" });
    expect(await move("reopen", "closed")).toEqual({ outcome: "reason_required" });
    expect(await move("reopen", "closed", "Paperwork reopened")).toMatchObject({
      outcome: "changed",
      status: "sold_out",
    });
  });

  it("reopens a Closed site on Launched while a plot is Available", async () => {
    await launchedA();
    await setPlotsOfA("booked");
    await move("mark_sold_out", "launched");
    await move("close", "sold_out");
    // A plot freed while Closed leaves the site Closed: the automatic return is only from Sold out.
    await fixtures.plot.update({ where: { id: w.plots[0]!.id }, data: { status: "available" } });
    expect(await statusOfA()).toBe("closed");
    expect(await move("reopen", "closed", "Cancellation came in")).toMatchObject({
      outcome: "changed",
      status: "launched",
    });
  });

  it("returns a Sold out site to Launched by itself when a plot frees up, and refuses bookings while Sold out", async () => {
    await launchedA();
    await setPlotsOfA("booked");
    await move("mark_sold_out", "launched");
    await denied(
      as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: w.plots[0]!.id }),
      "PRECONDITION_FAILED",
      "site_not_open",
    );
    await fixtures.plot.update({ where: { id: w.plots[1]!.id }, data: { status: "available" } });
    expect(await statusOfA()).toBe("launched");
  });
});

describe("a Closed site (AC-14)", () => {
  it("refuses map, price, stage, and Show plan setup writes with site_closed, until it reopens", async () => {
    await launchedA();
    await setPlotsOfA("booked");
    await move("mark_sold_out", "launched");
    await move("close", "sold_out");

    const admin = as(w.admin1);
    const writes = [
      () => admin.maps.startDraft({ siteId: w.siteA, from: { kind: "published" } }),
      () => admin.prices.startDraft({ siteId: w.siteA }),
      () => admin.milestones.create({ siteId: w.siteA, name: "Boundary wall" }),
      () => admin.sites.setShowPlan({ siteId: w.siteA, showPlan: false }),
    ];
    for (const write of writes) await denied(write(), "PRECONDITION_FAILED", "site_closed");
    expect(await fixtures.siteMilestone.count({ where: { siteId: w.siteA, name: "Boundary wall" } })).toBe(0);
    expect(await fixtures.priceList.count({ where: { siteId: w.siteA, status: "draft" } })).toBe(0);

    await move("reopen", "closed", "Paperwork reopened");
    expect(await admin.milestones.create({ siteId: w.siteA, name: "Boundary wall" })).toMatchObject({
      outcome: "saved",
    });
    expect(await admin.sites.setShowPlan({ siteId: w.siteA, showPlan: false })).toEqual({ showPlan: false });
  });
});

describe("the minute sweep (AC-13)", () => {
  const SWEEP: AuditContext = {
    actorType: "system",
    actorId: "job:maintenance:sweep",
    action: "job:maintenance:sweep",
  };

  it("moves a Sold out site with an Available plot back to Launched, audited as site.auto_reopen", async () => {
    await launchedA();
    await setPlotsOfA("booked");
    await move("mark_sold_out", "launched");
    // What a skipped trigger leaves: the site Sold out while a plot is Available. The plot trigger fires only on plot
    // writes, so writing the site row directly makes that state.
    await fixtures.plot.update({ where: { id: w.plots[0]!.id }, data: { status: "available" } });
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "sold_out" } });

    expect(await reopenFreedSites(app, SWEEP)).toContain(w.siteA);
    expect(await statusOfA()).toBe("launched");
    expect(
      await fixtures.auditEvent.findMany({
        where: { entityType: "site", entityId: w.siteA, action: "site.auto_reopen" },
        select: { actorId: true, changedFields: true },
      }),
    ).toEqual([{ actorId: "job:maintenance:sweep", changedFields: expect.arrayContaining(["status"]) }]);
    // Safe to run twice: nothing is left to move.
    expect(await reopenFreedSites(app, SWEEP)).not.toContain(w.siteA);
  });

  it("leaves a Sold out site with nothing to sell, and a Closed site with an Available plot", async () => {
    await launchedA();
    await setPlotsOfA("booked");
    await move("mark_sold_out", "launched");
    expect(await reopenFreedSites(app, SWEEP)).not.toContain(w.siteA);
    expect(await statusOfA()).toBe("sold_out");

    await move("close", "sold_out");
    await fixtures.plot.update({ where: { id: w.plots[0]!.id }, data: { status: "available" } });
    expect(await reopenFreedSites(app, SWEEP)).not.toContain(w.siteA);
    expect(await statusOfA()).toBe("closed");
  });
});

describe("Delete site (AC-16)", () => {
  /** A new Draft site of the world's builder, as New site makes it (spec 0007). */
  async function newDraft() {
    const name = `Delete Check ${randomUUID().slice(0, 8)}`;
    const { siteId, slug } = await as(w.admin1).sites.create({ tenantId: w.t1, name, code: "DEL1" });
    return { siteId, slug, name };
  }

  it("soft deletes a Draft site: gone from every list and URL, its code still taken, its slug free", async () => {
    const draft = await newDraft();
    expect(await as(w.admin1).sites.delete({ siteId: draft.siteId })).toEqual({ outcome: "deleted" });

    expect(
      // Naming deletedAt in the filter lets the fixture client see a soft deleted row.
      await fixtures.site.findFirstOrThrow({
        where: { id: draft.siteId, deletedAt: { not: null } },
        select: { deletedAt: true, deletedBy: true },
      }),
    ).toEqual({ deletedAt: expect.any(Date), deletedBy: w.admin1 });
    expect((await as(w.admin1).access.me()).sites.map((site) => site.id)).not.toContain(draft.siteId);
    await denied(as(w.admin1).sites.profile({ siteId: draft.siteId }), "NOT_FOUND");
    await denied(as(w.admin1).sites.delete({ siteId: draft.siteId }), "NOT_FOUND");

    await denied(
      as(w.admin1).sites.create({ tenantId: w.t1, name: `${draft.name} again`, code: "DEL1" }),
      "CONFLICT",
      "site_code_taken",
    );
    expect((await as(w.admin1).sites.create({ tenantId: w.t1, name: draft.name, code: "DEL2" })).slug).toBe(draft.slug);

    expect(
      await fixtures.auditEvent.findMany({
        where: { entityType: "site", entityId: draft.siteId, action: "site.delete" },
        select: { op: true, actorId: true, changedFields: true },
      }),
    ).toEqual([{ op: "update", actorId: w.admin1, changedFields: expect.arrayContaining(["deleted_at"]) }]);
  });

  it("answers not_draft once the site has left Draft, and refuses anyone but a builder admin", async () => {
    expect(await as(w.admin1).sites.delete({ siteId: w.siteA })).toEqual({
      outcome: "not_draft",
      status: "pre_launch",
    });
    for (const userId of [w.staffA, w.accountant, w.owner]) {
      await denied(as(userId).sites.delete({ siteId: w.siteA }), "FORBIDDEN", "no_permission");
    }
    expect(await fixtures.site.findUniqueOrThrow({ where: { id: w.siteA }, select: { deletedAt: true } })).toEqual({
      deletedAt: null,
    });
  });
});

describe("sites.profile (AC-1, AC-11, AC-18)", () => {
  it("gives a builder admin the record, the launch check, the counts, and who may be an owner", async () => {
    const profile = await as(w.admin1).sites.profile({ siteId: w.siteA });
    expect(profile.site).toMatchObject({
      status: "pre_launch",
      code: "AP",
      address: { line: null, locality: null, taluka: null, district: null, state: null, pin: null },
      location: null,
      totalAreaSqft: null,
      surveyNumbers: [],
    });
    expect(profile.approvals).toEqual([]);
    expect(profile.owners).toEqual([]);
    expect(profile.admin).toEqual({
      codeFrozen: false,
      slugFrozen: true,
      ownerCandidates: [{ userId: w.owner, name: "owner" }],
      missing: ["map"],
      warnings: ["no_rera", "no_na_order", "no_layout", "address_incomplete", "no_owners"],
      plots: { available: 3, held: 0 },
    });
    expect(profile.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("orders approvals, words their expiry from today, and warns about an expired RERA", async () => {
    const approval = (kind: "rera" | "na_order" | "other", extra: Record<string, unknown> = {}) =>
      fixtures.siteApproval.create({ data: { tenantId: w.t1, siteId: w.siteA, kind, number: `${kind}-1`, ...extra } });
    await approval("other", { label: "Fire NOC" });
    await approval("na_order");
    await approval("rera", { expiresOn: new Date("2020-01-31T00:00:00Z") });

    const profile = await as(w.admin1).sites.profile({ siteId: w.siteA });
    expect(profile.approvals.map((row) => row.kind)).toEqual(["rera", "na_order", "other"]);
    expect(profile.approvals[0]).toMatchObject({
      expiresOn: "2020-01-31",
      expiry: { state: "expired", expiresOn: "2020-01-31" },
    });
    expect(profile.admin?.warnings).toEqual(["rera_expired", "no_layout", "address_incomplete", "no_owners"]);
  });

  it("shows owners to admins, land owners, and accountants only, and leaves them out for everyone else", async () => {
    await fixtures.siteOwner.create({
      data: { tenantId: w.t1, siteId: w.siteA, userId: w.owner, sharePct: 100, canApproveReserved: true },
    });
    for (const userId of [w.admin1, w.owner, w.accountant]) {
      const profile = await as(userId).sites.profile({ siteId: w.siteA });
      expect(profile.owners, userId).toEqual([
        expect.objectContaining({ userId: w.owner, name: "owner", sharePct: "100.00", canApproveReserved: true }),
      ]);
    }
    for (const userId of [w.staffA, w.multi, w.customer1.userId]) {
      const profile = await as(userId).sites.profile({ siteId: w.siteA });
      expect("owners" in profile, userId).toBe(false);
      expect("admin" in profile, userId).toBe(false);
    }
    expect("admin" in (await as(w.accountant).sites.profile({ siteId: w.siteA }))).toBe(false);
  });
});

describe("observability (spec 0012)", () => {
  it("puts ids and codes on the wide event, never the move's note", async () => {
    await publishMapOnA();
    const { caller, calls } = callerWith(resolver, w.admin1, live.live);
    await caller.sites.changeStatus({
      siteId: w.siteA,
      move: "launch",
      expectedStatus: "pre_launch",
      note: "Call Meera",
    });
    expect(calls).toContainEqual({
      method: "set",
      args: [
        {
          sites: {
            action: "change_status",
            siteId: w.siteA,
            move: "launch",
            from: "pre_launch",
            to: "launched",
            outcome: "changed",
          },
        },
      ],
    });
    expect(loggedText(calls)).not.toContain("Meera");
  });
});

describe("receipts on the site profile (AC-4, AC-7)", () => {
  it("print the address parts and the live RERA number", async () => {
    await fixtures.site.update({
      where: { id: w.siteA },
      data: { addressLine: "Survey 214", addressDistrict: "Ahmedabad", addressState: "GJ", addressPin: "382330" },
    });
    const old = await fixtures.siteApproval.create({
      data: { tenantId: w.t1, siteId: w.siteA, kind: "rera", number: "PR/OLD" },
    });
    await fixtures.$executeRaw`UPDATE site_approval SET deleted_at = now() WHERE id = ${old.id}::uuid`;
    await fixtures.siteApproval.create({
      data: { tenantId: w.t1, siteId: w.siteA, kind: "rera", number: "PR/GJ/2026/1" },
    });

    const result = await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "direct", plotId: w.plots[0]!.id, buyer: { mobile: "9876500001", name: "Meera Shah" } },
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise: 1_00_000_00n,
    });
    expect(result).toMatchObject({
      outcome: "booked",
      receipt: {
        site: {
          address: { line: "Survey 214", locality: null, district: "Ahmedabad", state: "GJ", pin: "382330" },
          rera: "PR/GJ/2026/1",
        },
      },
    });
  });
});
