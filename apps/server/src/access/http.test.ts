import { forbidden, notFound, unauthorized, withIds } from "@site-saathi/api/access/errors";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";

import { fakeEventDatabase, mount } from "../test/fakes";
import type { AppEnv } from "../types";
import { checkAccess, noteSuperAdmin, UUID_PATTERN } from "./http";

/** A route whose only work is one access check. */
function routeChecking(
  check: () => Promise<unknown>,
  options: { failing?: boolean; context?: Record<string, unknown> } = {},
) {
  const { db, events, denials } = fakeEventDatabase(options);
  const routes = new Hono<AppEnv>();
  routes.get("/", async (c) => {
    const checked = await checkAccess(c, { unscopedDb: db }, check);
    return checked.ok ? c.json({ access: checked.access }) : checked.response;
  });
  return { ...mount("/check", routes, options.context), events, denials };
}

describe("checkAccess (AC-16)", () => {
  it("hands the access to the route when the check passes", async () => {
    const { app } = routeChecking(async () => "granted");

    const response = await app.request("/check");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ access: "granted" });
  });

  it("answers 403 with the reason code, and logs the denial with ids and the reason only", async () => {
    const { app, log } = routeChecking(async () => {
      throw withIds(forbidden("no_role_on_site"), { userId: "u1", siteId: "s2", tenantId: "t1", action: "map.view" });
    });

    const response = await app.request("/check");

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "forbidden", reason: "no_role_on_site" });
    expect(log.warn).toHaveBeenCalledWith("access denied", {
      access: { denied: { userId: "u1", siteId: "s2", tenantId: "t1", action: "map.view", reason: "no_role_on_site" } },
    });
  });

  it("records the denial as an access.denied entry and on the wide event, with ids and the reason only (spec 0006)", async () => {
    const { app, log, events, denials } = routeChecking(async () => {
      throw withIds(forbidden("no_role_on_site"), { userId: "u1", siteId: "s2", tenantId: "t1", action: "map.view" });
    });

    expect((await app.request("/check")).status).toBe(403);
    // audit_record_denial(tenant, site, entity type, entity id, action, reason, actor id, request id)
    expect(denials).toEqual([["t1", "s2", "site", "s2", "map.view", "no_role_on_site", "u1", "request-test"]]);
    expect(events).toEqual([]);
    expect(log.audit.deny).toHaveBeenCalledWith("no_role_on_site", {
      action: "map.view",
      actor: { type: "user", id: "u1" },
      target: { type: "site", id: "s2" },
    });
    expect(log.set).toHaveBeenCalledWith({ access: { denialRecord: "recorded" } });
  });

  it("files the denial under a fresh request id, the one on the wide event, when the client sent an unsafe one (AC-13)", async () => {
    const { app, log, denials } = routeChecking(
      async () => {
        throw withIds(forbidden("no_role_on_site"), { userId: "u1", siteId: "s2", tenantId: "t1", action: "map.view" });
      },
      { context: { requestId: "Ravi Kumar 9876543210" } },
    );

    expect((await app.request("/check")).status).toBe(403);
    const requestId = denials[0]?.[7];
    expect(requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(log.set).toHaveBeenCalledWith({ requestId });
  });

  it("still answers 403 when the denial cannot be recorded, and logs the failure (AC-8)", async () => {
    const { app, log } = routeChecking(
      async () => {
        throw withIds(forbidden("no_permission"), { userId: "u1", siteId: "s1", tenantId: "t1", action: "site.edit" });
      },
      { failing: true },
    );

    const response = await app.request("/check");

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "forbidden", reason: "no_permission" });
    expect(log.set).toHaveBeenCalledWith({ access: { denialRecord: "error" } });
    expect(log.error).toHaveBeenCalledWith(expect.objectContaining({ message: "audit_record_denial failed" }), {
      audit: { notRecorded: "access.denied", userId: "u1", tenantId: "t1", siteId: "s1" },
    });
  });

  it("answers 404 for an unknown scope and 401 for no session, without a denial log", async () => {
    const missing = routeChecking(async () => {
      throw notFound();
    });
    const anonymous = routeChecking(async () => {
      throw unauthorized();
    });

    const [notFoundResponse, unauthorizedResponse] = await Promise.all([
      missing.app.request("/check"),
      anonymous.app.request("/check"),
    ]);

    expect([notFoundResponse.status, await notFoundResponse.json()]).toEqual([404, { error: "not_found" }]);
    expect([unauthorizedResponse.status, await unauthorizedResponse.json()]).toEqual([401, { error: "unauthorized" }]);
    expect(missing.log.warn).not.toHaveBeenCalled();
    expect(anonymous.log.warn).not.toHaveBeenCalled();
    expect([...missing.events, ...anonymous.events, ...missing.denials, ...anonymous.denials]).toEqual([]);
  });

  it("lets any other error through, so a code bug stays a 500 instead of a quiet denial", async () => {
    const { app, log } = routeChecking(async () => {
      throw new Error("Model User is global.");
    });

    const response = await app.request("/check");

    expect(response.status).toBe(500);
    expect(log.warn).not.toHaveBeenCalled();
  });
});

describe("noteSuperAdmin (spec 0006, AC-8)", () => {
  type SiteAccess = { userId: string; action: string; tenantId?: string; siteId?: string; superAdminOutside: boolean };

  /** A route that notes the access it was given, then answers 200. */
  function routeNoting(access: SiteAccess, options: { failing?: boolean } = {}) {
    const { db, events } = fakeEventDatabase(options);
    const routes = new Hono<AppEnv>();
    routes.get("/", async (c) => {
      await noteSuperAdmin(c, { unscopedDb: db }, access);
      return c.json({ ok: true });
    });
    return { ...mount("/note", routes), events };
  }

  it("records an access.super_admin entry, ids and the action only, when the super admin acts outside their builders", async () => {
    const { app, events, log } = routeNoting({
      userId: "sa",
      action: "map.view",
      tenantId: "t2",
      siteId: "s3",
      superAdminOutside: true,
    });

    expect((await app.request("/note")).status).toBe(200);
    expect(events).toEqual([
      ["t2", "s3", "site", "s3", "map.view", "success", null, "user", "sa", true, "request-test"],
    ]);
    expect(log.set).toHaveBeenCalledWith({
      access: { superAdmin: { userId: "sa", tenantId: "t2", siteId: "s3", action: "map.view" } },
    });
  });

  it("records nothing for a super admin inside their own builders, or anyone else", async () => {
    const { app, events, log } = routeNoting({
      userId: "u1",
      action: "map.view",
      tenantId: "t1",
      siteId: "s1",
      superAdminOutside: false,
    });

    expect((await app.request("/note")).status).toBe(200);
    expect(events).toEqual([]);
    expect(log.set).not.toHaveBeenCalled();
  });

  it("still answers when the entry cannot be written, and logs that at error level", async () => {
    const { app, log } = routeNoting(
      { userId: "sa", action: "file.view", tenantId: "t2", siteId: "s3", superAdminOutside: true },
      { failing: true },
    );

    expect((await app.request("/note")).status).toBe(200);
    expect(log.error).toHaveBeenCalledWith(expect.objectContaining({ message: "audit_record_event failed" }), {
      audit: { notRecorded: "access.super_admin", userId: "sa", tenantId: "t2" },
    });
  });
});

describe("UUID_PATTERN", () => {
  it("accepts a uuid in either case", () => {
    expect(UUID_PATTERN.test("01a17293-46c8-7292-99f1-495712c09227")).toBe(true);
    expect(UUID_PATTERN.test("01A17293-46C8-7292-99F1-495712C09227")).toBe(true);
  });

  it.each([
    "not-a-site",
    "",
    "01a17293-46c8-7292-99f1-495712c0922",
    "01a17293-46c8-7292-99f1-495712c09227x",
    "../01a17293-46c8-7292-99f1-495712c09227",
  ])("refuses %j", (value) => {
    expect(UUID_PATTERN.test(value)).toBe(false);
  });
});
