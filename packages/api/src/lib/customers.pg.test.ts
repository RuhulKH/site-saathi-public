import { randomUUID } from "node:crypto";

import { auditedTransaction, createScopedClient } from "@site-saathi/db";
import { createFixtureClient, markSoftDeleted, testSiteCode } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { CustomerLinkRefused, findOrCreateCustomer, linkCustomerAccount } from "./customers";

const db = createFixtureClient({ poolMax: 6 });

afterAll(async () => {
  await db.$disconnect();
});

let tenantId: string;

beforeEach(async () => {
  tenantId = (await db.tenant.create({ data: { name: `Customers ${randomUUID()}` } })).id;
});

const find = (mobile: string, name: string, tenant = tenantId) =>
  db.$transaction((tx) => findOrCreateCustomer(tx, { tenantId: tenant, mobile, name, by: "staff-1" }));

describe("findOrCreateCustomer", () => {
  it("creates a customer for a new mobile and stamps who created it", async () => {
    const { customer, created } = await find("9876543210", "Asha Patel");
    expect(created).toBe(true);
    expect(customer).toMatchObject({
      tenantId,
      name: "Asha Patel",
      mobile: "9876543210",
      createdBy: "staff-1",
      updatedBy: "staff-1",
    });
  });

  it("returns the existing customer for a known mobile and keeps its name (AC-14)", async () => {
    const first = await find("9876543210", "Asha Patel");
    const again = await find("9876543210", "Someone Else");
    expect(again.created).toBe(false);
    expect(again.customer).toMatchObject({ id: first.customer.id, name: "Asha Patel" });
    expect(again.customer.updatedAt).toEqual(first.customer.updatedAt);
  });

  it("writes no audit entry for a known mobile (spec 0006, AC-3)", async () => {
    const first = await find("9876543210", "Asha Patel");
    await find("9876543210", "Someone Else");
    const entries = await db.auditEvent.findMany({ where: { entityType: "customer", entityId: first.customer.id } });
    expect(entries.map((entry) => entry.op)).toEqual(["insert"]);
  });

  it("creates exactly one row when two counters enter the same new mobile at once (AC-14)", async () => {
    const [a, b] = await Promise.all([find("9876543210", "Asha"), find("9876543210", "Asha P")]);
    expect(a.customer.id).toBe(b.customer.id);
    expect([a.created, b.created].toSorted()).toEqual([false, true]);
    expect(await db.customer.count({ where: { tenantId, mobile: "9876543210" } })).toBe(1);
  });

  it("keeps customers apart across tenants", async () => {
    const otherTenant = (await db.tenant.create({ data: { name: `Customers ${randomUUID()}` } })).id;
    const here = await find("9876543210", "Asha");
    const there = await find("9876543210", "Asha", otherTenant);
    expect(there.created).toBe(true);
    expect(there.customer.id).not.toBe(here.customer.id);
  });

  it("creates a new customer when the only match is soft deleted", async () => {
    const old = await find("9876543210", "Old record");
    await markSoftDeleted(db, "customer", old.customer.id, "admin");
    const fresh = await find("9876543210", "New record");
    expect(fresh).toMatchObject({ created: true, customer: { name: "New record" } });
    expect(fresh.customer.id).not.toBe(old.customer.id);
  });

  it("accepts a null actor for system jobs", async () => {
    const { customer } = await db.$transaction((tx) =>
      findOrCreateCustomer(tx, { tenantId, mobile: "9876543210", name: "Asha", by: null }),
    );
    expect(customer.createdBy).toBeNull();
  });

  it("returns the same row as a plain read, and works through a site scoped client (spec 0004)", async () => {
    const site = await db.site.create({
      data: { tenantId, name: "Site", slug: `customers-${randomUUID()}`, code: testSiteCode() },
    });
    const scoped = createScopedClient(db, {
      tenantId,
      siteId: site.id,
      userId: "staff-1",
      mode: "all",
      ownRules: [],
      siteCustomersOnly: true,
      audit: { actorType: "user", actorId: "staff-1", action: "booking.create" },
    });
    const { customer, created } = await scoped.$transaction((tx) =>
      findOrCreateCustomer(tx, { tenantId, mobile: "9876543210", name: "Asha", by: "staff-1" }),
    );
    expect(created).toBe(true);
    expect(customer).toEqual(await db.customer.findUniqueOrThrow({ where: { id: customer.id } }));
  });

  it.each(["+919876543210", "5876543210", "98765"])("rejects the mobile %s through the CHECK", async (mobile) => {
    await expect(find(mobile, "Asha")).rejects.toThrow(/customer_mobile_india/);
    expect(await db.customer.count({ where: { tenantId } })).toBe(0);
  });
});

// Spec 0005, AC-20: `bun run add:customer`, recorded as the script's system actor.
describe("linkCustomerAccount", () => {
  const SCRIPT = { actorType: "system", actorId: "script:add-customer", action: "script:add-customer" } as const;
  let siteId: string;
  const user = async () =>
    (await db.user.create({ data: { id: randomUUID(), name: "Buyer", email: `buyer-${randomUUID()}@example.test` } }))
      .id;
  const link = (userId: string, mobile: string, name: string) =>
    auditedTransaction(db, SCRIPT, (tx) => linkCustomerAccount(tx, { tenantId, siteId, userId, mobile, name }));

  beforeEach(async () => {
    siteId = (
      await db.site.create({ data: { tenantId, name: "Site", slug: `link-${randomUUID()}`, code: testSiteCode() } })
    ).id;
  });

  it("makes the account a customer on the site with a linked row, and changes nothing the second time", async () => {
    const userId = await user();

    expect(await link(userId, "9876543210", "Asha Patel")).toEqual({
      created: true,
      linked: true,
      memberAdded: true,
      savedName: "Asha Patel",
    });
    expect(await link(userId, "9876543210", "Asha Patel")).toEqual({
      created: false,
      linked: false,
      memberAdded: false,
      savedName: "Asha Patel",
    });

    expect(await db.customer.findFirstOrThrow({ where: { tenantId, mobile: "9876543210" } })).toMatchObject({
      userId,
      name: "Asha Patel",
    });
    expect(await db.siteMember.count({ where: { siteId, userId, role: "customer" } })).toBe(1);
    const entries = await db.auditEvent.findMany({
      where: { tenantId, actorId: "script:add-customer" },
      orderBy: { seq: "asc" },
    });
    expect(entries.map((entry) => [entry.entityType, entry.op])).toEqual([
      ["customer", "insert"],
      ["customer", "update"],
      ["site_member", "insert"],
    ]);
  });

  it("links a walk in buyer already on file and keeps their saved name", async () => {
    await find("9876543211", "Walk In Name");
    const userId = await user();

    expect(await link(userId, "9876543211", "Typed Name")).toMatchObject({
      created: false,
      linked: true,
      savedName: "Walk In Name",
    });
    expect(await db.customer.findFirstOrThrow({ where: { tenantId, mobile: "9876543211" } })).toMatchObject({
      userId,
      name: "Walk In Name",
    });
  });

  it("refuses a mobile linked to another account, or an account linked to another customer, writing nothing", async () => {
    const first = await user();
    const second = await user();
    await link(first, "9876543210", "Asha Patel");

    await expect(link(second, "9876543210", "Asha Patel")).rejects.toMatchObject({ reason: "mobile_linked_elsewhere" });
    await expect(link(first, "9876543299", "New Mobile")).rejects.toBeInstanceOf(CustomerLinkRefused);
    expect(await db.customer.count({ where: { tenantId, mobile: "9876543299" } })).toBe(0);
    expect(await db.siteMember.count({ where: { siteId, userId: second } })).toBe(0);
  });
});
