import { randomUUID } from "node:crypto";

import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { DataGuardError } from "./guards";
import { createFixtureClient, markSoftDeleted, testSiteCode } from "./test/database";
import { allocateTestPayment, giveTestPlan, publishTestPriceList, testBookingPrice } from "./test/prices";

const db = createFixtureClient({ poolMax: 4 });

/**
 * The Postgres error behind a Prisma one. The pg adapter files a trigger's `restrict_violation`
 * (23001) under P2003, "Foreign key constraint violated", so the trigger's own words live only here.
 * Prisma's message also quotes the calling test's source, so never match on `String(error)`.
 */
function postgresCause(error: unknown): { originalCode?: string; originalMessage?: string } | undefined {
  return (error as { meta?: { driverAdapterError?: { cause?: { originalCode?: string; originalMessage?: string } } } })
    .meta?.driverAdapterError?.cause;
}

afterAll(async () => {
  await db.$disconnect();
});

/** A tenant with one site, two plots (the second soft deleted), a customer, a booking, and a payment. */
async function createWorld() {
  const tenant = await db.tenant.create({ data: { name: `Guards ${randomUUID()}` } });
  const tenantId = tenant.id;
  const site = await db.site.create({
    data: { tenantId, name: "Site", slug: `guards-${randomUUID()}`, code: testSiteCode() },
  });
  const livePlot = await db.plot.create({
    data: { tenantId, siteId: site.id, number: "1", sortOrder: 1, areaSqft: 480 },
  });
  const deletedPlot = await db.plot.create({
    data: {
      tenantId,
      siteId: site.id,
      number: "2",
      sortOrder: 2,
      areaSqft: 480,
      deletedAt: new Date(),
      deletedBy: "admin",
    },
  });
  const customer = await db.customer.create({ data: { tenantId, name: "Asha", mobile: "9876543210" } });
  const priceList = await publishTestPriceList(db, { tenantId, siteId: site.id });
  // Spec 0011: the booking commits with its plan, and its payment with its allocation.
  const { booking, payment } = await db.$transaction(async (tx) => {
    const booked = await tx.booking.create({
      data: {
        tenantId,
        siteId: site.id,
        plotId: livePlot.id,
        customerId: customer.id,
        number: "B-1",
        totalPaise: 100_000n,
        ...testBookingPrice(priceList.id, 100_000n),
        bookedBy: "staff",
      },
    });
    await giveTestPlan(tx, { tenantId, siteId: site.id, bookingId: booked.id, totalPaise: 100_000n });
    const paid = await tx.payment.create({
      data: {
        tenantId,
        siteId: site.id,
        customerId: customer.id,
        bookingId: booked.id,
        direction: "incoming",
        purpose: "booking_amount",
        amountPaise: 50_000n,
        receivedBy: "staff",
        receiptNumber: "R-1",
        clientRef: randomUUID(),
      },
    });
    await allocateTestPayment(tx, paid.id);
    return { booking: booked, payment: paid };
  });
  return { tenantId, site, livePlot, deletedPlot, customer, booking, payment };
}

let w: Awaited<ReturnType<typeof createWorld>>;

beforeEach(async () => {
  w = await createWorld();
});

describe("soft delete read filter (AC-8)", () => {
  it("hides soft deleted rows from findMany", async () => {
    const plots = await db.plot.findMany({ where: { siteId: w.site.id } });
    expect(plots.map((plot) => plot.id)).toEqual([w.livePlot.id]);
  });

  it("hides soft deleted rows from findFirst and findFirstOrThrow", async () => {
    expect(await db.plot.findFirst({ where: { id: w.deletedPlot.id } })).toBeNull();
    await expect(db.plot.findFirstOrThrow({ where: { id: w.deletedPlot.id } })).rejects.toThrow();
  });

  it("hides soft deleted rows from findUnique and findUniqueOrThrow", async () => {
    expect(await db.plot.findUnique({ where: { id: w.deletedPlot.id } })).toBeNull();
    await expect(db.plot.findUniqueOrThrow({ where: { id: w.deletedPlot.id } })).rejects.toThrow();
  });

  it("leaves soft deleted rows out of count, aggregate, and groupBy", async () => {
    expect(await db.plot.count({ where: { siteId: w.site.id } })).toBe(1);
    const sum = await db.plot.aggregate({ where: { siteId: w.site.id }, _count: { _all: true } });
    expect(sum._count._all).toBe(1);
    const groups = await db.plot.groupBy({ by: ["status"], where: { siteId: w.site.id }, _count: { _all: true } });
    expect(groups).toEqual([{ status: "available", _count: { _all: 1 } }]);
  });

  it("returns soft deleted rows when the caller filters on deletedAt", async () => {
    const deleted = await db.plot.findMany({ where: { siteId: w.site.id, deletedAt: { not: null } } });
    expect(deleted.map((plot) => plot.id)).toEqual([w.deletedPlot.id]);
  });

  it("returns soft deleted rows when deletedAt is named inside OR, AND, or NOT", async () => {
    const either = { OR: [{ deletedAt: null }, { deletedAt: { not: null } }] };
    expect(await db.plot.count({ where: { siteId: w.site.id, ...either } })).toBe(2);
    expect(await db.plot.count({ where: { siteId: w.site.id, AND: [{ deletedAt: { not: null } }] } })).toBe(1);
    expect(await db.plot.count({ where: { siteId: w.site.id, NOT: { deletedAt: null } } })).toBe(1);
  });

  it("keeps hiding soft deleted rows when deletedAt is present but undefined", async () => {
    const unset: { deletedAt?: Date } = {};
    const where = { siteId: w.site.id, deletedAt: unset.deletedAt };
    expect((await db.plot.findMany({ where })).map((plot) => plot.id)).toEqual([w.livePlot.id]);
    expect(await db.plot.count({ where: { OR: [where] } })).toBe(1);
  });

  it("applies to every master data model", async () => {
    await markSoftDeleted(db, "customer", w.customer.id);
    await markSoftDeleted(db, "site", w.site.id);
    expect(await db.customer.findUnique({ where: { id: w.customer.id } })).toBeNull();
    expect(await db.site.findUnique({ where: { id: w.site.id } })).toBeNull();
  });
});

describe("soft delete write guard (AC-8)", () => {
  it.each([
    ["update sets deletedAt", () => db.plot.update({ where: { id: w.livePlot.id }, data: { deletedAt: new Date() } })],
    [
      "updateMany sets deletedBy",
      () => db.plot.updateMany({ where: { siteId: w.site.id }, data: { deletedBy: "admin" } }),
    ],
    [
      "update clears deletedAt",
      () =>
        db.plot.update({
          where: { id: w.deletedPlot.id, deletedAt: { not: null } },
          data: { deletedAt: null, deletedBy: null },
        }),
    ],
    [
      "upsert sets deletedAt",
      () =>
        db.customer.upsert({
          where: { id: w.customer.id },
          create: { tenantId: w.tenantId, name: "Asha", mobile: "9876543219" },
          update: { deletedAt: new Date() },
        }),
    ],
  ])("refuses when %s, and points to softDelete", async (_label, run) => {
    const error = await run().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DataGuardError);
    expect((error as Error).message).toMatch(/only through softDelete/);
    expect(await db.plot.count({ where: { siteId: w.site.id, deletedAt: { not: null } } })).toBe(1);
    expect(await db.customer.findUnique({ where: { id: w.customer.id } })).not.toBeNull();
  });

  it.each([
    [
      "TenantMember",
      () => db.tenantMember.updateMany({ where: { tenantId: w.tenantId }, data: { deletedAt: new Date() } }),
    ],
    [
      "SiteMember",
      () => db.siteMember.updateMany({ where: { tenantId: w.tenantId }, data: { deletedAt: new Date() } }),
    ],
    ["Site", () => db.site.update({ where: { id: w.site.id }, data: { deletedAt: new Date() } })],
    ["Plot", () => db.plot.updateManyAndReturn({ where: { siteId: w.site.id }, data: { deletedAt: new Date() } })],
    ["Customer", () => db.customer.update({ where: { id: w.customer.id }, data: { deletedBy: "admin" } })],
  ])("guards %s, refusing before any row is read", async (model, run) => {
    const error = await run().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DataGuardError);
    expect((error as Error).message).toMatch(new RegExp(`^${model} rows are soft deleted only through softDelete`));
    expect(await db.site.findUnique({ where: { id: w.site.id } })).not.toBeNull();
  });

  it("names both soft delete fields when an update sets them together", async () => {
    await expect(
      db.plot.update({ where: { id: w.livePlot.id }, data: { deletedAt: new Date(), deletedBy: "admin" } }),
    ).rejects.toThrow("(tried: deletedAt, deletedBy)");
  });

  it("allows other updates, and ignores a deletedAt that is undefined", async () => {
    const unset: { deletedAt?: Date } = {};
    const updated = await db.plot.update({
      where: { id: w.livePlot.id },
      data: { tags: ["corner"], deletedAt: unset.deletedAt },
    });
    expect(updated).toMatchObject({ tags: ["corner"], deletedAt: null });
  });
});

describe("booking sale terms through the client (spec 0003 key invariants)", () => {
  it("passes a total change to Postgres, which refuses it, and leaves the booking as it was", async () => {
    const error = await db.booking
      .update({ where: { id: w.booking.id }, data: { totalPaise: 90_000n } })
      .catch((caught: unknown) => caught);
    expect(error).not.toBeInstanceOf(DataGuardError);
    expect(postgresCause(error)).toEqual({
      originalCode: "23001",
      originalMessage: expect.stringContaining(
        "booking_immutable: the sale terms of a booking never change (tried: total_paise)",
      ),
      kind: "RestrictViolation",
    });
    expect(await db.booking.findUniqueOrThrow({ where: { id: w.booking.id } })).toMatchObject({
      totalPaise: 100_000n,
      number: "B-1",
      status: "active",
    });
  });

  it("moves a booking's status through the client", async () => {
    const updated = await db.booking.update({
      where: { id: w.booking.id },
      data: { status: "cancelled", cancelledAt: new Date() },
    });
    expect(updated).toMatchObject({ status: "cancelled", totalPaise: 100_000n });
  });
});

describe("delete guards (AC-5)", () => {
  it("refuses to delete a payment and points to a reversal", async () => {
    await expect(db.payment.delete({ where: { id: w.payment.id } })).rejects.toThrow(
      new DataGuardError("Payments are never deleted. Record a reversal instead."),
    );
    await expect(db.payment.deleteMany({ where: { tenantId: w.tenantId } })).rejects.toBeInstanceOf(DataGuardError);
    expect(await db.payment.count({ where: { tenantId: w.tenantId } })).toBe(1);
  });

  it.each([
    ["tenant", (tenantId: string) => db.tenant.deleteMany({ where: { id: tenantId } })],
    ["tenantMember", (tenantId: string) => db.tenantMember.deleteMany({ where: { tenantId } })],
    ["site", (tenantId: string) => db.site.deleteMany({ where: { tenantId } })],
    ["siteMember", (tenantId: string) => db.siteMember.deleteMany({ where: { tenantId } })],
    ["plot", (tenantId: string) => db.plot.deleteMany({ where: { tenantId } })],
    ["customer", (tenantId: string) => db.customer.deleteMany({ where: { tenantId } })],
    ["booking", (tenantId: string) => db.booking.deleteMany({ where: { tenantId } })],
    ["numberSequence", (tenantId: string) => db.numberSequence.deleteMany({ where: { tenantId } })],
  ])("refuses deleteMany on %s", async (_model, run) => {
    await expect(run(w.tenantId)).rejects.toBeInstanceOf(DataGuardError);
  });

  it("refuses delete of a single plot and says to soft delete instead", async () => {
    await expect(db.plot.delete({ where: { id: w.livePlot.id } })).rejects.toThrow(/Use softDelete or a status change/);
    expect(await db.plot.findUnique({ where: { id: w.livePlot.id } })).not.toBeNull();
  });

  it("still allows hard deletes of stored files and Better Auth rows", async () => {
    const file = await db.storedFile.create({
      data: {
        id: randomUUID(),
        key: `test/${randomUUID()}`,
        kind: "document",
        size: 1,
        mime: "application/pdf",
        sha256: "0".repeat(64),
      },
    });
    await db.storedFile.delete({ where: { id: file.id } });
    const verification = await db.verification.create({
      data: { id: randomUUID(), identifier: "x", value: "y", expiresAt: new Date(Date.now() + 60_000) },
    });
    await db.verification.delete({ where: { id: verification.id } });
    expect(await db.storedFile.findUnique({ where: { id: file.id } })).toBeNull();
    expect(await db.verification.findUnique({ where: { id: verification.id } })).toBeNull();
  });
});

describe("the audit trail guard (spec 0006)", () => {
  it("refuses every write to audit entries through the client", async () => {
    const entry = await db.auditEvent.findFirstOrThrow({ where: { entityType: "tenant", entityId: w.tenantId } });
    const where = { id: entry.id };
    const attempts = [
      db.auditEvent.create({
        data: { ...entry, id: randomUUID(), seq: undefined, before: undefined, after: undefined },
      }),
      db.auditEvent.update({ where, data: { reason: "edited" } }),
      db.auditEvent.updateMany({ where, data: { reason: "edited" } }),
      db.auditEvent.upsert({
        where,
        create: { ...entry, seq: undefined, before: undefined, after: undefined },
        update: {},
      }),
      db.auditEvent.delete({ where }),
      db.auditEvent.deleteMany({ where }),
    ];
    for (const attempt of attempts) await expect(attempt).rejects.toBeInstanceOf(DataGuardError);
    expect(await db.auditEvent.findUniqueOrThrow({ where })).toEqual(entry);
  });
});

describe("ledger write guards (AC-5)", () => {
  it.each([
    ["amountPaise", { amountPaise: 1n }],
    ["note", { note: "edited" }],
    ["bookingId", { bookingId: null }],
    ["receiptNumber", { receiptNumber: "R-2" }],
  ])("refuses to update a payment's %s", async (_field, data) => {
    await expect(db.payment.update({ where: { id: w.payment.id }, data })).rejects.toBeInstanceOf(DataGuardError);
  });

  it("names the locked fields in the error", async () => {
    await expect(
      db.payment.updateMany({ where: { id: w.payment.id }, data: { status: "pending", amountPaise: 1n } }),
    ).rejects.toThrow(/tried: amountPaise/);
  });

  it("lets status and updatedBy through, and leaves the status rules to Postgres", async () => {
    const updated = await db.payment.update({ where: { id: w.payment.id }, data: { updatedBy: "accountant" } });
    expect(updated).toMatchObject({ status: "cleared", updatedBy: "accountant", amountPaise: 50_000n });
    const many = await db.payment.updateMany({ where: { id: w.payment.id }, data: { status: "cleared" } });
    expect(many.count).toBe(1);
    // Cash stays cleared: the client guard passes the field, and Postgres refuses the move.
    const error = await db.payment
      .update({ where: { id: w.payment.id }, data: { status: "pending" } })
      .catch((caught: unknown) => caught);
    expect(error).not.toBeInstanceOf(DataGuardError);
    expect(postgresCause(error)).toMatchObject({
      originalCode: "23001",
      originalMessage: expect.stringContaining("(cleared to pending refused)"),
    });
    expect(await db.payment.findUniqueOrThrow({ where: { id: w.payment.id } })).toMatchObject({ status: "cleared" });
  });

  it("refuses upsert on payments and number sequences", async () => {
    await expect(
      db.payment.upsert({
        where: { id: w.payment.id },
        create: { ...w.payment, id: randomUUID(), receiptSummary: undefined },
        update: {},
      }),
    ).rejects.toThrow(/upsert is not allowed on Payment/);
    await expect(
      db.numberSequence.upsert({
        where: { tenantId_scope: { tenantId: w.tenantId, scope: "receipt" } },
        create: { tenantId: w.tenantId, scope: "receipt" },
        update: {},
      }),
    ).rejects.toThrow(/upsert is not allowed on NumberSequence/);
  });
});
