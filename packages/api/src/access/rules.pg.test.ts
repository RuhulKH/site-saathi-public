import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient, markSoftDeleted } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { callerFor as callerWith, createAccessWorld, denied, sessionFor, type AccessWorld } from "../test/access-world";
import { checkFileAccess, type StoredFileAccessRow } from "./files";
import { createAccessResolver } from "./resolver";
import { postgresAccessSource } from "./source";

// The app's client behind the resolver; the test's own setup and changes go through `fixtures`.
const app = createTestClient({ poolMax: 4 });
const db = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });
const callerFor = (userId: string | null) => callerWith(resolver, userId);

afterAll(async () => {
  await Promise.all([app.$disconnect(), db.$disconnect()]);
});

let w: AccessWorld;

beforeEach(async () => {
  w = await createAccessWorld(db);
});

function file(overrides: Partial<StoredFileAccessRow>): StoredFileAccessRow {
  return { id: randomUUID(), kind: "layout_plan", tenantId: w.t1, siteId: w.siteA, createdBy: "someone", ...overrides };
}

const readFile = (userId: string, row: StoredFileAccessRow) => checkFileAccess(resolver, sessionFor(userId), row);

describe("file downloads (AC-21)", () => {
  it("needs the kind's view action on the file's site", async () => {
    // Spec 0007, AC-21: the uploaded plan is admin only, so it needs site.edit.
    await expect(readFile(w.admin1, file({}))).resolves.toMatchObject({ siteId: w.siteA, action: "site.edit" });
    await denied(readFile(w.staffA, file({})), "FORBIDDEN", "no_permission");
    await denied(readFile(w.staffB, file({})), "FORBIDDEN", "no_role_on_site");
    await denied(readFile(w.admin2, file({})), "FORBIDDEN", "no_role_on_site");
  });

  it("applies the ownership rules: a broker's document needs #33's link, so none is theirs yet", async () => {
    const document = await db.storedFile.create({
      data: {
        id: randomUUID(),
        key: `document/${randomUUID()}.pdf`,
        kind: "document",
        size: 1,
        mime: "application/pdf",
        sha256: "0".repeat(64),
        tenantId: w.t1,
        siteId: w.siteA,
      },
    });
    await expect(readFile(w.staffA, document)).resolves.toMatchObject({ action: "document.view" });
    await denied(readFile(w.multi, document), "FORBIDDEN", "not_owner");
  });

  it("answers NOT_FOUND for a file on a soft deleted site", async () => {
    await markSoftDeleted(db, "site", w.siteB);
    await denied(readFile(w.admin1, file({ siteId: w.siteB })), "NOT_FOUND");
  });

  it("lets only the uploader or the super admin read a file with no tenant or an unknown kind", async () => {
    const legacy = file({ tenantId: null, siteId: null, createdBy: w.staffA });
    await expect(readFile(w.staffA, legacy)).resolves.toMatchObject({ superAdminOutside: false });
    await expect(readFile(w.superAdmin, legacy)).resolves.toMatchObject({ superAdminOutside: true });
    await denied(readFile(w.admin1, legacy), "FORBIDDEN", "no_permission");
    await denied(readFile(w.admin1, file({ kind: "mystery", createdBy: w.staffA })), "FORBIDDEN", "no_permission");
  });

  it("lets only the tenant's builder admins read a tenant file with no site", async () => {
    const tenantFile = file({ siteId: null });
    await expect(readFile(w.admin1, tenantFile)).resolves.toMatchObject({ tenantId: w.t1 });
    await denied(readFile(w.staffA, tenantFile), "FORBIDDEN", "no_role_on_tenant");
    await denied(readFile(w.admin2, tenantFile), "FORBIDDEN", "no_role_on_tenant");
  });
});

describe("the counter's mobile lookup (AC-11)", () => {
  it("returns only the id and name of a buyer who bought on another site of the tenant", async () => {
    const buyer = await db.customer.create({
      data: { tenantId: w.t1, name: "Asha", mobile: "9876543210", email: "asha@example.test" },
    });
    const found = await callerFor(w.staffA).caller.customers.lookupByMobile({ siteId: w.siteA, mobile: "9876543210" });
    expect(found).toEqual({ id: buyer.id, name: "Asha" });
  });

  it("never reaches another tenant's buyers, and answers null for an unknown mobile", async () => {
    await db.customer.create({ data: { tenantId: w.t2, name: "Ravi", mobile: "9876543211" } });
    const { caller } = callerFor(w.staffA);
    expect(await caller.customers.lookupByMobile({ siteId: w.siteA, mobile: "9876543211" })).toBeNull();
  });

  it("is open to staff and brokers, and refused to land owners and accountants", async () => {
    await expect(
      callerFor(w.multi).caller.customers.lookupByMobile({ siteId: w.siteA, mobile: "9876543212" }),
    ).resolves.toBeNull();
    await denied(
      callerFor(w.owner).caller.customers.lookupByMobile({ siteId: w.siteA, mobile: "9876543212" }),
      "FORBIDDEN",
      "no_permission",
    );
    await denied(
      callerFor(w.accountant).caller.customers.lookupByMobile({ siteId: w.siteA, mobile: "9876543212" }),
      "FORBIDDEN",
      "no_permission",
    );
  });

  it("refuses a malformed mobile before any lookup", async () => {
    await denied(
      callerFor(w.staffA).caller.customers.lookupByMobile({ siteId: w.siteA, mobile: "+919876543210" }),
      "BAD_REQUEST",
    );
  });
});

describe("requests instead of direct actions (AC-9)", () => {
  it("refuses a customer the direct action and lets a request procedure through with their own rules", async () => {
    await denied(resolver.site(sessionFor(w.multi), w.siteC, "booking.cancel"), "FORBIDDEN", "no_permission");
    const request = await resolver.site(sessionFor(w.multi), w.siteC, "booking.cancel", { allowRequest: true });
    expect(request).toMatchObject({ mode: "request", ownRules: ["customer_user_id"] });
  });
});

describe("a suspended tenant (AC-13)", () => {
  beforeEach(async () => {
    await db.tenant.update({ where: { id: w.t2 }, data: { status: "suspended" } });
    await db.tenant.update({ where: { id: w.t1 }, data: { status: "suspended" } });
  });

  it("refuses staff and builder admins with tenant_suspended", async () => {
    await denied(callerFor(w.staffA).caller.sites.get({ siteId: w.siteA }), "FORBIDDEN", "tenant_suspended");
    await denied(callerFor(w.admin1).caller.sites.get({ siteId: w.siteB }), "FORBIDDEN", "tenant_suspended");
  });

  it("tells someone with no role nothing about the suspension", async () => {
    await denied(callerFor(w.staffA).caller.sites.get({ siteId: w.siteC }), "FORBIDDEN", "no_role_on_site");
  });

  it("still lets a customer read their own records, in mode own, and nothing else", async () => {
    await expect(resolver.site(sessionFor(w.multi), w.siteC, "booking.view")).resolves.toMatchObject({
      mode: "own",
      roles: ["customer"],
      ownRules: ["customer_user_id"],
    });
    await denied(resolver.site(sessionFor(w.multi), w.siteC, "map.view"), "FORBIDDEN", "tenant_suspended");
    // A broker on the same suspended tenant gets nothing.
    await denied(resolver.site(sessionFor(w.multi), w.siteA, "booking.view"), "FORBIDDEN", "tenant_suspended");
  });

  it("lets the super admin act, marking the request log", async () => {
    const { caller, calls } = callerFor(w.superAdmin);
    await expect(caller.sites.get({ siteId: w.siteA })).resolves.toMatchObject({ tenant: { status: "suspended" } });
    expect(calls.some((call) => call.method === "set")).toBe(true);
  });

  it("shows the suspension in access.me, with only the customer's own reads left", async () => {
    const me = await callerFor(w.multi).caller.access.me();
    expect(me.tenants.find((tenant) => tenant.id === w.t2)?.status).toBe("suspended");
    const siteC = me.sites.find((site) => site.id === w.siteC);
    expect(siteC?.actions).toMatchObject({
      "booking.view": "own",
      "payment.view": "own",
      "map.view": "none",
      "site.view": "none",
    });
  });
});
