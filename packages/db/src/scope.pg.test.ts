import { randomUUID } from "node:crypto";

import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createScopedClient, ScopeError, type Scope } from "./scope";
import { softDelete } from "./soft-delete";
import { createFixtureClient, testSiteCode } from "./test/database";
import { allocateTestPayment, giveTestPlan, publishTestPriceList, testBookingPrice } from "./test/prices";

const db = createFixtureClient({ poolMax: 4 });

afterAll(async () => {
  await db.$disconnect();
});

/**
 * Tenant A with sites A1 and A2, tenant B with site B1. One plot per site; A has a customer with a
 * booking and payment on A1 and another with a booking on A2; B has one customer. The broker on the
 * A1 booking and the A1 customer's login are real users.
 */
async function createWorld() {
  const tenantA = await db.tenant.create({ data: { name: `Scope A ${randomUUID()}` } });
  const tenantB = await db.tenant.create({ data: { name: `Scope B ${randomUUID()}` } });
  const site = (tenantId: string) =>
    db.site.create({ data: { tenantId, name: "Site", slug: `scope-${randomUUID()}`, code: testSiteCode() } });
  const [siteA1, siteA2, siteB1] = [await site(tenantA.id), await site(tenantA.id), await site(tenantB.id)];
  const plot = (tenantId: string, siteId: string) =>
    db.plot.create({ data: { tenantId, siteId, number: "1", sortOrder: 1, areaSqft: 480 } });
  const [plotA1, plotA2, plotB1] = [
    await plot(tenantA.id, siteA1.id),
    await plot(tenantA.id, siteA2.id),
    await plot(tenantB.id, siteB1.id),
  ];
  const user = (name: string) =>
    db.user.create({ data: { id: randomUUID(), name, email: `${name}-${randomUUID()}@example.test` } });
  const [broker, buyer] = [await user("broker"), await user("buyer")];
  const customerA1 = await db.customer.create({
    data: { tenantId: tenantA.id, name: "Asha", mobile: "9876543210", userId: buyer.id },
  });
  const customerA2 = await db.customer.create({ data: { tenantId: tenantA.id, name: "Ravi", mobile: "9876543211" } });
  const customerB1 = await db.customer.create({ data: { tenantId: tenantB.id, name: "Asha", mobile: "9876543210" } });
  const book = async (
    tenantId: string,
    siteId: string,
    plotId: string,
    customerId: string,
    brokerId: string | null,
  ) => {
    const priceList = await publishTestPriceList(db, { tenantId, siteId });
    // Spec 0011: a booking commits with its plan.
    return db.$transaction(async (tx) => {
      const booking = await tx.booking.create({
        data: {
          tenantId,
          siteId,
          plotId,
          customerId,
          number: `B-${randomUUID()}`,
          totalPaise: 100_000n,
          ...testBookingPrice(priceList.id, 100_000n),
          bookedBy: "staff",
          brokerId,
        },
      });
      await giveTestPlan(tx, { tenantId, siteId, bookingId: booking.id, totalPaise: 100_000n });
      return booking;
    });
  };
  const bookingA1 = await book(tenantA.id, siteA1.id, plotA1.id, customerA1.id, broker.id);
  const bookingA2 = await book(tenantA.id, siteA2.id, plotA2.id, customerA2.id, null);
  await book(tenantB.id, siteB1.id, plotB1.id, customerB1.id, null);
  await db.$transaction(async (tx) => {
    const payment = await tx.payment.create({
      data: {
        tenantId: tenantA.id,
        siteId: siteA1.id,
        customerId: customerA1.id,
        bookingId: bookingA1.id,
        direction: "incoming",
        purpose: "booking_amount",
        amountPaise: 50_000n,
        receivedBy: "staff",
        receiptNumber: `R-${randomUUID()}`,
        clientRef: randomUUID(),
      },
    });
    await allocateTestPayment(tx, payment.id);
  });
  return {
    tenantA,
    tenantB,
    siteA1,
    siteA2,
    siteB1,
    plotA1,
    plotA2,
    plotB1,
    broker,
    buyer,
    customerA1,
    customerA2,
    customerB1,
    bookingA1,
    bookingA2,
  };
}

let w: Awaited<ReturnType<typeof createWorld>>;

beforeEach(async () => {
  w = await createWorld();
});

function siteClient(overrides: Partial<Scope> = {}) {
  return createScopedClient(db, {
    tenantId: w.tenantA.id,
    siteId: w.siteA1.id,
    userId: "staff",
    mode: "all",
    ownRules: [],
    siteCustomersOnly: true,
    audit: { actorType: "user", actorId: "staff", action: "site.edit" },
    ...overrides,
  });
}

const tenantClient = () =>
  createScopedClient(db, {
    tenantId: w.tenantA.id,
    userId: "admin",
    mode: "all",
    ownRules: [],
    siteCustomersOnly: false,
    audit: { actorType: "user", actorId: "admin", action: "member.manage" },
  });

/** Ids among `rows` that belong to this test's world, so rows from other tests never interfere. */
const ours = (rows: { id: string }[], ids: string[]) =>
  rows
    .map((row) => row.id)
    .filter((id) => ids.includes(id))
    .toSorted();

describe("an unfiltered findMany stays in scope (AC-2)", () => {
  it("returns only the call's site and tenant rows in a site call", async () => {
    const scoped = siteClient();
    expect(await scoped.plot.findMany()).toEqual([expect.objectContaining({ id: w.plotA1.id })]);
    expect((await scoped.booking.findMany()).map((row) => row.id)).toEqual([w.bookingA1.id]);
    expect((await scoped.site.findMany()).map((row) => row.id)).toEqual([w.siteA1.id]);
    expect((await scoped.tenant.findMany()).map((row) => row.id)).toEqual([w.tenantA.id]);
    expect(await scoped.payment.count()).toBe(1);
  });

  it("returns every site of the tenant, and nothing of another tenant, in a tenant call", async () => {
    const plots = await tenantClient().plot.findMany();
    expect(plots.map((row) => row.id).toSorted()).toEqual([w.plotA1.id, w.plotA2.id].toSorted());
  });

  it("narrows customers to those with a booking or payment on the site, unless the caller is a builder admin (AC-11)", async () => {
    const all = [w.customerA1.id, w.customerA2.id, w.customerB1.id];
    expect(ours(await siteClient().customer.findMany(), all)).toEqual([w.customerA1.id]);
    expect(ours(await siteClient({ siteCustomersOnly: false }).customer.findMany(), all)).toEqual(
      [w.customerA1.id, w.customerA2.id].toSorted(),
    );
  });

  it("keeps the caller's own OR and unique filters while adding the scope", async () => {
    const scoped = siteClient();
    const plots = await scoped.plot.findMany({ where: { OR: [{ id: w.plotA1.id }, { id: w.plotB1.id }] } });
    expect(plots.map((row) => row.id)).toEqual([w.plotA1.id]);
    expect(await scoped.plot.findUnique({ where: { id: w.plotB1.id } })).toBeNull();
    expect(await scoped.plot.findUnique({ where: { id: w.plotA2.id } })).toBeNull();
  });

  it("keeps a transaction inside the scope", async () => {
    const plots = await siteClient().$transaction((tx) => tx.plot.findMany());
    expect(plots.map((row) => row.id)).toEqual([w.plotA1.id]);
  });

  it("updates only rows in scope with an unfiltered updateMany", async () => {
    await siteClient().$transaction((tx) => tx.plot.updateMany({ data: { tags: ["scoped"] } }));
    const tagged = await db.plot.findMany({
      where: { id: { in: [w.plotA1.id, w.plotA2.id, w.plotB1.id] }, tags: { has: "scoped" } },
    });
    expect(tagged.map((row) => row.id)).toEqual([w.plotA1.id]);
  });
});

describe("the scoped client refuses what would leave the scope (AC-2)", () => {
  it("throws ScopeError on a direct operation on a global model", async () => {
    await expect(siteClient().user.findMany()).rejects.toBeInstanceOf(ScopeError);
    await expect(siteClient().session.count()).rejects.toBeInstanceOf(ScopeError);
  });

  it("throws ScopeError on a nested read from Tenant or Customer into a site level relation without the site", async () => {
    const scoped = siteClient();
    await expect(scoped.customer.findMany({ include: { bookings: true } })).rejects.toBeInstanceOf(ScopeError);
    await expect(scoped.tenant.findFirst({ include: { plots: true } })).rejects.toBeInstanceOf(ScopeError);
    await expect(
      scoped.tenant.findFirst({ select: { _count: { select: { payments: true } } } }),
    ).rejects.toBeInstanceOf(ScopeError);
    const pinned = await scoped.customer.findMany({ include: { bookings: { where: { siteId: w.siteA1.id } } } });
    expect(pinned.flatMap((customer) => customer.bookings.map((booking) => booking.id))).toEqual([w.bookingA1.id]);
  });

  it("throws ScopeError on a relation out of User, at any depth", async () => {
    await expect(
      siteClient().booking.findMany({ include: { broker: { include: { accounts: true } } } }),
    ).rejects.toBeInstanceOf(ScopeError);
    const brokers = await siteClient().booking.findMany({ include: { broker: { select: { id: true, name: true } } } });
    expect(brokers[0]?.broker?.id).toBe(w.broker.id);
  });

  it("stamps the scope on a create and refuses another tenant or site", async () => {
    const scoped = siteClient();
    const plot = await scoped.$transaction((tx) =>
      tx.plot.create({
        data: { number: "2", sortOrder: 2, areaSqft: 480 } as Parameters<typeof tx.plot.create>[0]["data"],
      }),
    );
    expect(plot).toMatchObject({ tenantId: w.tenantA.id, siteId: w.siteA1.id });
    await expect(
      scoped.$transaction((tx) =>
        tx.plot.create({
          data: { tenantId: w.tenantB.id, siteId: w.siteA1.id, number: "3", sortOrder: 3, areaSqft: 480 },
        }),
      ),
    ).rejects.toBeInstanceOf(ScopeError);
    await expect(
      scoped.$transaction((tx) =>
        tx.plot.create({
          data: { tenantId: w.tenantA.id, siteId: w.siteA2.id, number: "3", sortOrder: 3, areaSqft: 480 },
        }),
      ),
    ).rejects.toBeInstanceOf(ScopeError);
  });

  it("refuses an update that moves a row to another tenant or site", async () => {
    await expect(
      siteClient().$transaction((tx) => tx.plot.update({ where: { id: w.plotA1.id }, data: { siteId: w.siteA2.id } })),
    ).rejects.toThrow(/another site/);
    await expect(
      tenantClient().$transaction((tx) =>
        tx.customer.update({ where: { id: w.customerA2.id }, data: { tenantId: w.tenantB.id } }),
      ),
    ).rejects.toThrow(/another tenant/);
  });

  it("lets softDelete run through the scoped client", async () => {
    const spare = await db.plot.create({
      data: { tenantId: w.tenantA.id, siteId: w.siteA1.id, number: "2", sortOrder: 2, areaSqft: 480 },
    });
    const deleted = await softDelete(siteClient(), "plot", spare.id, { tenantId: w.tenantA.id, by: "staff" });
    expect(deleted.deletedAt).not.toBeNull();
  });
});

describe("ownership rules (AC-6, AC-9, AC-10)", () => {
  it("shows a broker only their own bookings", async () => {
    const scoped = siteClient({ userId: w.broker.id, mode: "own", ownRules: ["broker_id"] });
    expect((await scoped.booking.findMany()).map((row) => row.id)).toEqual([w.bookingA1.id]);
    const other = siteClient({ userId: "someone-else", mode: "own", ownRules: ["broker_id"] });
    expect(await other.booking.findMany()).toEqual([]);
  });

  it("shows a customer only their own customer row, bookings, and payments", async () => {
    const scoped = siteClient({ userId: w.buyer.id, mode: "own", ownRules: ["customer_user_id"] });
    expect((await scoped.customer.findMany()).map((row) => row.id)).toEqual([w.customerA1.id]);
    expect(await scoped.payment.count()).toBe(1);
    const stranger = siteClient({ userId: "stranger", mode: "own", ownRules: ["customer_user_id"] });
    expect(await stranger.payment.count()).toBe(0);
  });

  it("matches nothing for a rule whose data arrives with a later feature", async () => {
    const scoped = siteClient({ userId: w.broker.id, mode: "own", ownRules: ["document_owner"] });
    expect(await scoped.plot.findMany()).toEqual([]);
  });

  // Spec 0015: allocated_plot is a plot with a live allocation for the caller; ended and expired rows do not count.
  it("matches a broker's live allocated plots only", async () => {
    const scoped = siteClient({ userId: w.broker.id, mode: "own", ownRules: ["allocated_plot"] });
    expect(await scoped.plot.findMany()).toEqual([]);

    const allocate = (data: { expiresAt?: Date; endedAt?: Date; endReason?: "removed" }) =>
      db.$transaction((tx) =>
        tx.brokerAllocation.create({
          data: {
            tenantId: w.tenantA.id,
            siteId: w.siteA1.id,
            plotId: w.plotA1.id,
            brokerId: w.broker.id,
            exclusive: false,
            ...data,
          },
        }),
      );
    await allocate({ endedAt: new Date(), endReason: "removed" });
    await allocate({ expiresAt: new Date(Date.now() - 1000) });
    expect(await scoped.plot.findMany()).toEqual([]);

    const other = await db.user.create({
      data: { id: randomUUID(), name: "other broker", email: `other-${randomUUID()}@example.test` },
    });
    await db.$transaction((tx) =>
      tx.brokerAllocation.updateMany({ where: { plotId: w.plotA1.id, endedAt: null }, data: { brokerId: other.id } }),
    );
    expect(await scoped.plot.findMany()).toEqual([]);

    await allocate({ expiresAt: new Date(Date.now() + 60 * 60 * 1000) });
    expect((await scoped.plot.findMany()).map((row) => row.id)).toEqual([w.plotA1.id]);
    // The broker_id rule shows a broker every row of their own, ended ones included.
    const own = siteClient({ userId: w.broker.id, mode: "own", ownRules: ["broker_id"] });
    expect(await own.brokerAllocation.count()).toBe(2);
  });

  it("combines rules with OR, and leaves a model whole when one rule does not narrow it", async () => {
    const both = siteClient({ userId: w.broker.id, mode: "own", ownRules: ["allocated_plot", "customer_self"] });
    expect((await both.plot.findMany()).map((row) => row.id)).toEqual([w.plotA1.id]);
    const brokerOrCustomer = siteClient({
      userId: w.broker.id,
      mode: "own",
      ownRules: ["broker_id", "customer_user_id"],
    });
    expect((await brokerOrCustomer.booking.findMany()).map((row) => row.id)).toEqual([w.bookingA1.id]);
  });

  it("drops the rules in mode all", async () => {
    const scoped = siteClient({ userId: "admin", mode: "all", ownRules: ["broker_id"] });
    expect((await scoped.booking.findMany()).map((row) => row.id)).toEqual([w.bookingA1.id]);
  });
});

describe("writes need an audited transaction (spec 0006, AC-5)", () => {
  type Scoped = ReturnType<typeof siteClient>;
  const plotData = () => ({ tenantId: w.tenantA.id, siteId: w.siteA1.id, number: "7", sortOrder: 7, areaSqft: 480 });

  it.each<[string, (scoped: Scoped) => Promise<unknown>]>([
    ["create", (scoped) => scoped.plot.create({ data: plotData() })],
    ["createMany", (scoped) => scoped.plot.createMany({ data: [plotData()] })],
    ["update", (scoped) => scoped.plot.update({ where: { id: w.plotA1.id }, data: { tags: ["x"] } })],
    ["updateMany", (scoped) => scoped.plot.updateMany({ data: { tags: ["x"] } })],
    [
      "upsert",
      (scoped) => scoped.plot.upsert({ where: { id: w.plotA1.id }, create: plotData(), update: { tags: ["x"] } }),
    ],
    ["delete", (scoped) => scoped.storedFile.delete({ where: { id: randomUUID() } })],
    ["deleteMany", (scoped) => scoped.storedFile.deleteMany({})],
    ["$executeRaw", (scoped) => scoped.$executeRaw`UPDATE plot SET tags = '{}' WHERE id = ${w.plotA1.id}::uuid`],
    ["$executeRawUnsafe", (scoped) => scoped.$executeRawUnsafe("SELECT 1")],
    ["$queryRaw", (scoped) => scoped.$queryRaw`SELECT 1`],
    ["$queryRawUnsafe", (scoped) => scoped.$queryRawUnsafe("SELECT 1")],
    ["the array form of $transaction", (scoped) => scoped.$transaction([scoped.plot.findMany()])],
  ])("throws ScopeError on %s outside one", async (_name, run) => {
    const attempt = run(siteClient());
    await expect(attempt).rejects.toBeInstanceOf(ScopeError);
    await expect(attempt).rejects.toThrow(/write outside an audited transaction/);
  });

  it("labels the transaction with the call's context, so the entry and the stamp name the user", async () => {
    const scoped = siteClient({
      audit: {
        actorType: "user",
        actorId: "staff",
        superAdmin: true,
        action: "site.edit",
        requestId: "request-9",
        reason: "plan fix",
      },
    });
    const plot = await scoped.$transaction((tx) =>
      tx.plot.update({ where: { id: w.plotA1.id }, data: { tags: ["x"] } }),
    );
    expect(plot.updatedBy).toBe("staff");
    const entry = await db.auditEvent.findFirstOrThrow({ where: { entityId: w.plotA1.id, op: "update" } });
    expect(entry).toMatchObject({
      actorType: "user",
      actorId: "staff",
      actorSuperAdmin: true,
      action: "site.edit",
      requestId: "request-9",
      reason: "plan fix",
      tenantId: w.tenantA.id,
      siteId: w.siteA1.id,
      changedFields: ["tags"],
    });
  });

  it("lets raw SQL run inside the transaction, where the triggers cover it", async () => {
    await siteClient().$transaction(
      (tx) => tx.$executeRaw`UPDATE plot SET tags = ARRAY['raw'] WHERE id = ${w.plotA1.id}::uuid`,
    );
    const entry = await db.auditEvent.findFirstOrThrow({ where: { entityId: w.plotA1.id, op: "update" } });
    expect(entry).toMatchObject({ actorType: "user", actorId: "staff", after: { tags: ["raw"] } });
  });

  it("still reads outside a transaction", async () => {
    expect(await siteClient().plot.count()).toBe(1);
  });
});
