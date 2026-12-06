import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient, markSoftDeleted } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { callerFor as callerWith, createAccessWorld, denied, type AccessWorld } from "../test/access-world";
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

describe("site isolation (AC-1, AC-2, AC-16)", () => {
  it("lets staff read their own site", async () => {
    const site = await callerFor(w.staffA).caller.sites.get({ siteId: w.siteA });
    expect(site).toMatchObject({ id: w.siteA, name: "Site A", tenant: { id: w.t1, status: "active" } });
  });

  it("refuses another site of the same tenant and another tenant's site with no_role_on_site, and logs the denial", async () => {
    const { caller, calls } = callerFor(w.staffA);
    await denied(caller.sites.get({ siteId: w.siteB }), "FORBIDDEN", "no_role_on_site");
    await denied(caller.sites.get({ siteId: w.siteC }), "FORBIDDEN", "no_role_on_site");
    const denials = calls.filter((call) => call.method === "warn").map((call) => call.args);
    // The log line keeps every id; `outside` marks a builder the caller holds nothing in (spec 0006, AC-8).
    const line = (siteId: string, tenantId: string, outside: boolean) => [
      "access denied",
      {
        access: {
          denied: { userId: w.staffA, siteId, tenantId, action: "site.view", outside, reason: "no_role_on_site" },
        },
      },
    ];
    expect(denials).toEqual([line(w.siteB, w.t1, false), line(w.siteC, w.t2, true)]);
  });

  it("answers NOT_FOUND for an unknown or soft deleted site, and BAD_REQUEST for a malformed id", async () => {
    const { caller } = callerFor(w.admin1);
    await denied(caller.sites.get({ siteId: randomUUID() }), "NOT_FOUND");
    await markSoftDeleted(db, "site", w.siteB);
    await denied(caller.sites.get({ siteId: w.siteB }), "NOT_FOUND");
    await denied(caller.sites.get({ siteId: "not-a-uuid" }), "BAD_REQUEST");
  });

  it("answers UNAUTHORIZED without a session", async () => {
    await denied(callerFor(null).caller.sites.get({ siteId: w.siteA }), "UNAUTHORIZED");
    await denied(callerFor(null).caller.access.me(), "UNAUTHORIZED");
  });
});

describe("builder admins (AC-2, AC-4)", () => {
  it("reach every site of their tenant without a site membership", async () => {
    const { caller } = callerFor(w.admin1);
    await expect(caller.sites.get({ siteId: w.siteA })).resolves.toMatchObject({ id: w.siteA });
    await expect(caller.sites.get({ siteId: w.siteB })).resolves.toMatchObject({ id: w.siteB });
  });

  it("are refused another tenant's site", async () => {
    await denied(callerFor(w.admin2).caller.sites.get({ siteId: w.siteA }), "FORBIDDEN", "no_role_on_site");
  });
});

describe("the super admin (AC-12)", () => {
  it("reaches any site and marks the request log with ids only", async () => {
    const { caller, calls } = callerFor(w.superAdmin);
    await expect(caller.sites.get({ siteId: w.siteC })).resolves.toMatchObject({ id: w.siteC });
    expect(calls).toContainEqual({
      method: "set",
      args: [
        { access: { superAdmin: { userId: w.superAdmin, tenantId: w.t2, siteId: w.siteC, action: "site.view" } } },
      ],
    });
  });

  it("lists every live site through sites.listAll, which nobody else may call", async () => {
    const { caller, calls } = callerFor(w.superAdmin);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await caller.sites.listAll({ cursor, limit: 100 });
      seen.push(...page.sites.map((site) => site.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(expect.arrayContaining([w.siteA, w.siteB, w.siteC]));
    expect(calls.some((call) => call.method === "set")).toBe(true);
    await denied(callerFor(w.admin1).caller.sites.listAll({}), "FORBIDDEN", "no_permission");
  });
});

describe("access.me (AC-19)", () => {
  it("lists a builder admin's implicit sites with every action allowed", async () => {
    const me = await callerFor(w.admin1).caller.access.me();
    expect(me.isSuperAdmin).toBe(false);
    expect(me.tenants).toEqual([expect.objectContaining({ id: w.t1, status: "active", roles: ["builder_admin"] })]);
    expect(me.sites.map((site) => site.id).toSorted()).toEqual([w.siteA, w.siteB].toSorted());
    expect(me.sites[0]?.actions["payment.record"]).toBe("all");
    expect(me.sites[0]?.actions["tenant.view_all"]).toBe("none");
  });

  it("lists one person's roles across tenants: broker on one site, customer on another", async () => {
    const me = await callerFor(w.multi).caller.access.me();
    expect(me.tenants.map((tenant) => [tenant.id, tenant.roles])).toEqual(
      expect.arrayContaining([
        [w.t1, []],
        [w.t2, []],
      ]),
    );
    const siteA = me.sites.find((site) => site.id === w.siteA);
    const siteC = me.sites.find((site) => site.id === w.siteC);
    expect(siteA).toMatchObject({ roles: ["broker"], actions: { "booking.view": "own", "payment.record": "none" } });
    expect(siteC).toMatchObject({ roles: ["customer"], actions: { "booking.cancel": "request", "map.view": "all" } });
  });

  it("drops a soft deleted site and a removed membership", async () => {
    await db.$executeRaw`UPDATE site_member SET deleted_at = now() WHERE user_id = ${w.multi} AND site_id = ${w.siteC}::uuid`;
    await markSoftDeleted(db, "site", w.siteB);
    expect((await callerFor(w.multi).caller.access.me()).sites.map((site) => site.id)).toEqual([w.siteA]);
    expect((await callerFor(w.admin1).caller.access.me()).sites.map((site) => site.id)).toEqual([w.siteA]);
  });
});
