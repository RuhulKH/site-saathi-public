import { randomUUID } from "node:crypto";

import { afterAll, beforeEach, describe, expect, it } from "vitest";

import type { BookingStatus, PlotStatus } from "../prisma/generated/enums";
import { LiveChildrenError, NotFoundError, softDelete } from "./soft-delete";
import { createFixtureClient, markSoftDeleted, testSiteCode } from "./test/database";
import { giveTestPlan, publishTestPriceList, testBookingPrice } from "./test/prices";

const db = createFixtureClient({ poolMax: 4 });
const by = "admin-user";

afterAll(async () => {
  await db.$disconnect();
});

/** The site's one land owner, with the whole share (spec 0012), for an Owner share plot (spec 0014). */
async function ownerOf(world: { tenantId: string; site: { id: string } }): Promise<string> {
  const user = await db.user.create({
    data: { id: randomUUID(), name: "Owner", email: `owner-${randomUUID()}@example.test` },
  });
  const owner = await db.siteOwner.create({
    data: { tenantId: world.tenantId, siteId: world.site.id, userId: user.id, sharePct: 100 },
  });
  return owner.id;
}

async function createWorld() {
  const tenant = await db.tenant.create({ data: { name: `Soft delete ${randomUUID()}` } });
  const tenantId = tenant.id;
  const site = await db.site.create({
    data: { tenantId, name: "Site", slug: `soft-${randomUUID()}`, code: testSiteCode() },
  });
  const plot = await db.plot.create({ data: { tenantId, siteId: site.id, number: "1", sortOrder: 1, areaSqft: 480 } });
  const customer = await db.customer.create({ data: { tenantId, name: "Asha", mobile: "9876543210" } });
  const priceList = await publishTestPriceList(db, { tenantId, siteId: site.id });
  return { tenantId, site, plot, customer, priceList };
}

let w: Awaited<ReturnType<typeof createWorld>>;

beforeEach(async () => {
  w = await createWorld();
});

/** A booking in a status, with its plan (spec 0011); a completed one is paid in full. */
const book = (status: BookingStatus) =>
  db.$transaction(async (tx) => {
    const booking = await tx.booking.create({
      data: {
        tenantId: w.tenantId,
        siteId: w.site.id,
        plotId: w.plot.id,
        customerId: w.customer.id,
        number: `B-${randomUUID()}`,
        totalPaise: 100_000n,
        ...testBookingPrice(w.priceList.id, 100_000n),
        bookedBy: "staff",
        status,
      },
    });
    await giveTestPlan(tx, {
      tenantId: w.tenantId,
      siteId: w.site.id,
      bookingId: booking.id,
      totalPaise: 100_000n,
      paidInFull: status === "completed",
    });
    return booking;
  });

/** Reads a row whether or not it is soft deleted. */
const readPlot = (id: string) =>
  db.plot.findFirst({ where: { id, OR: [{ deletedAt: null }, { deletedAt: { not: null } }] } });

describe("softDelete", () => {
  it("soft deletes an available plot and stamps who and when", async () => {
    const [clock] = await db.$queryRaw<{ now: Date }[]>`SELECT now()`;
    const deleted = await softDelete(db, "plot", w.plot.id, { tenantId: w.tenantId, by });
    expect(deleted).toMatchObject({ id: w.plot.id, deletedBy: by, updatedBy: by });
    expect(deleted.deletedAt).not.toBeNull();
    expect(Math.abs(deleted.deletedAt!.getTime() - clock!.now.getTime())).toBeLessThan(5_000);
  });

  it("hides the row from normal reads afterwards and frees its plot number (AC-3, AC-8)", async () => {
    await softDelete(db, "plot", w.plot.id, { tenantId: w.tenantId, by });
    expect(await db.plot.findUnique({ where: { id: w.plot.id } })).toBeNull();
    const again = await db.plot.create({
      data: { tenantId: w.tenantId, siteId: w.site.id, number: "1", sortOrder: 1, areaSqft: 480 },
    });
    expect(again.number).toBe("1");
  });

  it.each<[PlotStatus, Record<string, unknown>]>([
    ["held", {}],
    ["booked", {}],
    ["reserved", { reservedReason: "vip" }],
    // Spec 0014: an Owner share plot always names its owner (plot_set_aside_fields).
    ["owner_share", { siteOwnerId: "owner" }],
    ["not_for_sale", {}],
    ["blocked", { blockedReason: "court case", statusBeforeBlock: "available" }],
  ])("refuses a plot whose status is %s and changes nothing (AC-8)", async (status, extra) => {
    const fields = extra.siteOwnerId === "owner" ? { siteOwnerId: await ownerOf(w) } : extra;
    await db.plot.update({ where: { id: w.plot.id }, data: { status, ...fields } });
    const attempt = softDelete(db, "plot", w.plot.id, { tenantId: w.tenantId, by });
    await expect(attempt).rejects.toBeInstanceOf(LiveChildrenError);
    await expect(attempt).rejects.toMatchObject({
      model: "plot",
      id: w.plot.id,
      blockers: [`its status is ${status}`],
    });
    expect((await readPlot(w.plot.id))?.deletedAt).toBeNull();
  });

  it.each<BookingStatus>(["pending_approval", "active", "completed"])(
    "refuses a plot with a %s booking even while it shows available",
    async (status) => {
      await book(status);
      await expect(softDelete(db, "plot", w.plot.id, { tenantId: w.tenantId, by })).rejects.toMatchObject({
        blockers: ["it has a live booking"],
      });
    },
  );

  it("allows a plot whose only bookings are cancelled or transferred", async () => {
    await book("cancelled");
    await book("transferred");
    const deleted = await softDelete(db, "plot", w.plot.id, { tenantId: w.tenantId, by });
    expect(deleted.deletedAt).not.toBeNull();
  });

  it("refuses a site that still has plots", async () => {
    await expect(softDelete(db, "site", w.site.id, { tenantId: w.tenantId, by })).rejects.toMatchObject({
      model: "site",
      blockers: ["it still has plots"],
    });
  });

  it("refuses a site with a booking that is not cancelled or transferred, even with its plots deleted", async () => {
    await book("completed");
    await markSoftDeleted(db, "plot", w.plot.id);
    await expect(softDelete(db, "site", w.site.id, { tenantId: w.tenantId, by })).rejects.toMatchObject({
      blockers: ["it has bookings that are not cancelled or transferred"],
    });
  });

  it("allows a site once its plots are deleted and its bookings are closed", async () => {
    await book("cancelled");
    await softDelete(db, "plot", w.plot.id, { tenantId: w.tenantId, by });
    const site = await softDelete(db, "site", w.site.id, { tenantId: w.tenantId, by });
    expect(site.deletedAt).not.toBeNull();
  });

  it.each<BookingStatus>(["pending_approval", "active", "completed"])(
    "refuses a customer with a %s booking",
    async (status) => {
      await book(status);
      await expect(softDelete(db, "customer", w.customer.id, { tenantId: w.tenantId, by })).rejects.toMatchObject({
        model: "customer",
        blockers: ["they have a live booking"],
      });
    },
  );

  it("allows a customer whose bookings are all cancelled", async () => {
    await book("cancelled");
    const customer = await softDelete(db, "customer", w.customer.id, { tenantId: w.tenantId, by });
    expect(customer.deletedBy).toBe(by);
  });

  // Spec 0005: a customer with an active hold is still waited on at the counter.
  it("refuses a customer with an active hold, and allows one whose hold was released", async () => {
    const hold = await db.hold.create({
      data: {
        tenantId: w.tenantId,
        siteId: w.site.id,
        plotId: w.plot.id,
        customerId: w.customer.id,
        heldBy: "staff",
        expiresAt: new Date(Date.now() + 60 * 60_000),
      },
    });
    await expect(softDelete(db, "customer", w.customer.id, { tenantId: w.tenantId, by })).rejects.toMatchObject({
      model: "customer",
      blockers: ["they have an active hold"],
    });

    await db.hold.update({
      where: { id: hold.id },
      data: { status: "released", endedAt: new Date(), endedBy: "staff", releaseReason: "no_cash" },
    });
    const customer = await softDelete(db, "customer", w.customer.id, { tenantId: w.tenantId, by });
    expect(customer.deletedBy).toBe(by);
  });

  it("allows removing tenant and site memberships while another builder admin remains", async () => {
    const user = await db.user.create({
      data: { id: randomUUID(), name: "Staff", email: `staff-${randomUUID()}@example.test` },
    });
    const other = await db.user.create({
      data: { id: randomUUID(), name: "Admin", email: `admin-${randomUUID()}@example.test` },
    });
    // Spec 0004: the tenant_member_keep_last_builder_admin trigger refuses removing the last one.
    await db.tenantMember.create({ data: { tenantId: w.tenantId, userId: other.id, role: "builder_admin" } });
    const tenantMember = await db.tenantMember.create({
      data: { tenantId: w.tenantId, userId: user.id, role: "builder_admin" },
    });
    const siteMember = await db.siteMember.create({
      data: { tenantId: w.tenantId, siteId: w.site.id, userId: user.id, role: "site_staff" },
    });
    expect(
      (await softDelete(db, "tenantMember", tenantMember.id, { tenantId: w.tenantId, by })).deletedAt,
    ).not.toBeNull();
    expect((await softDelete(db, "siteMember", siteMember.id, { tenantId: w.tenantId, by })).deletedAt).not.toBeNull();
  });

  it("throws NotFoundError for an unknown id, another tenant, or a row already deleted", async () => {
    await expect(softDelete(db, "plot", randomUUID(), { tenantId: w.tenantId, by })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(softDelete(db, "plot", w.plot.id, { tenantId: randomUUID(), by })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await softDelete(db, "plot", w.plot.id, { tenantId: w.tenantId, by });
    await expect(softDelete(db, "plot", w.plot.id, { tenantId: w.tenantId, by })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("joins the caller's transaction and rolls back with it", async () => {
    await expect(
      db.$transaction(async (tx) => {
        await softDelete(tx, "plot", w.plot.id, { tenantId: w.tenantId, by });
        throw new Error("the rest of the caller's work failed");
      }),
    ).rejects.toThrow("the rest of the caller's work failed");
    expect((await readPlot(w.plot.id))?.deletedAt).toBeNull();
  });
});
