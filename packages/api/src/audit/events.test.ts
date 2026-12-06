import type { Database } from "@site-saathi/db";
import { describe, expect, it, vi } from "vitest";

import { AccessError, forbidden, notFound, unauthorized, withIds } from "../access/errors";
import { recordAuditEvent, recordDenial, recordDenialEntry, recordSuperAdminAccess, type EventSink } from "./events";

// What the event writers send to Postgres, and how they fail (spec 0006, AC-8, AC-13, AC-14).
// events.pg.test.ts and denial-cap.pg.test.ts run the same calls against Postgres. Each recorded row
// is the function's arguments in order. audit_record_event: tenant, site, entity type, entity id,
// action, outcome, reason, actor type, actor id, super admin, request id. audit_record_denial:
// tenant, site, entity type, entity id, action, reason, actor id, request id.

/** The unscoped client as far as events reach it, and the request's wide event. */
function fakeSink({
  failing = false,
  withLog = true,
  denialRows = [{ result: "recorded", cap: null }],
}: { failing?: boolean; withLog?: boolean; denialRows?: unknown[] } = {}) {
  const events: unknown[][] = [];
  const denials: unknown[][] = [];
  const $queryRaw = vi.fn(async (sql: TemplateStringsArray, ...values: unknown[]) => {
    const denial = sql.join("?").includes("audit_record_denial");
    if (failing)
      throw new Error(`permission denied for function ${denial ? "audit_record_denial" : "audit_record_event"}`);
    if (denial) {
      denials.push(values);
      return denialRows;
    }
    events.push(values);
    return [{ id: `event-${events.length}` }];
  });
  const log = { set: vi.fn(), warn: vi.fn(), error: vi.fn(), audit: { deny: vi.fn() } };
  const sink: EventSink = {
    db: { $queryRaw } as unknown as Database,
    log: withLog ? log : null,
    requestId: "request-1",
  };
  return { sink, events, denials, log, $queryRaw };
}

describe("recordAuditEvent (AC-8)", () => {
  it("passes the event in audit_record_event's argument order, absent values as SQL nulls, and returns its id", async () => {
    const { sink, events } = fakeSink();

    const id = await recordAuditEvent(sink.db, {
      entityType: "payment",
      entityId: "payment-1",
      action: "receipt.reprinted",
      outcome: "success",
      actor: { type: "user", id: "user-1" },
    });

    expect(id).toBe("event-1");
    expect(events).toEqual([
      [null, null, "payment", "payment-1", "receipt.reprinted", "success", null, "user", "user-1", false, null],
    ]);
  });

  it("throws when audit_record_event returns no id", async () => {
    const db = { $queryRaw: vi.fn(async () => []) } as unknown as Database;

    await expect(
      recordAuditEvent(db, {
        entityType: "plot",
        action: "audit.viewed",
        outcome: "success",
        actor: { type: "user", id: "user-1" },
      }),
    ).rejects.toThrow("audit_record_event returned no id");
  });
});

describe("recordDenialEntry (AC-14)", () => {
  const denial = {
    tenantId: "t1",
    siteId: null,
    entityType: "tenant",
    entityId: "t1",
    action: "member.manage",
    reason: "no_role_on_tenant",
    actorId: "user-1",
    requestId: null,
  } as const;

  it("passes the refusal in audit_record_denial's argument order and returns its result and cap", async () => {
    const { sink, denials } = fakeSink({ denialRows: [{ result: "cap_row", cap: "denial_cap_action" }] });

    expect(await recordDenialEntry(sink.db, denial)).toEqual({ result: "cap_row", cap: "denial_cap_action" });
    expect(denials).toEqual([["t1", null, "tenant", "t1", "member.manage", "no_role_on_tenant", "user-1", null]]);
  });

  it.each([
    ["no row", []],
    ["an unknown result", [{ result: "written", cap: null }]],
    ["a cap_row with no cap", [{ result: "cap_row", cap: null }]],
    ["a cap_row with an unknown cap", [{ result: "cap_row", cap: "denial_cap_week" }]],
    ["a recorded result with a cap", [{ result: "recorded", cap: "denial_cap_user" }]],
    ["a skipped result with a cap", [{ result: "skipped", cap: "denial_cap_day" }]],
  ])("throws on %s", async (_name, denialRows) => {
    const { sink } = fakeSink({ denialRows });

    await expect(recordDenialEntry(sink.db, denial)).rejects.toThrow("audit_record_denial returned an unexpected row");
  });
});

describe("recordDenial (AC-8, AC-13, AC-14)", () => {
  it.each([
    ["UNAUTHORIZED", unauthorized()],
    ["NOT_FOUND", notFound()],
  ])("records nothing and logs nothing for %s", async (_code, error) => {
    const { sink, events, denials, log } = fakeSink();

    await recordDenial(sink, withIds(error, { userId: "user-1", siteId: "site-1" }));

    expect([...events, ...denials]).toEqual([]);
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.set).not.toHaveBeenCalled();
    expect(log.audit.deny).not.toHaveBeenCalled();
  });

  it("records the refusal through the denial cap, against the site, else the tenant, else the platform", async () => {
    const { sink, events, denials } = fakeSink();

    await recordDenial(
      sink,
      withIds(forbidden("no_role_on_site"), { userId: "user-1", tenantId: "t1", siteId: "s1", action: "site.view" }),
    );
    await recordDenial(
      sink,
      withIds(forbidden("no_role_on_tenant"), { userId: "user-1", tenantId: "t1", action: "member.manage" }),
    );
    await recordDenial(sink, withIds(forbidden("no_permission"), { userId: "user-1", action: "tenant.view_all" }));

    expect(events).toEqual([]);
    expect(denials).toEqual([
      ["t1", "s1", "site", "s1", "site.view", "no_role_on_site", "user-1", "request-1"],
      ["t1", null, "tenant", "t1", "member.manage", "no_role_on_tenant", "user-1", "request-1"],
      [null, null, "platform", null, "tenant.view_all", "no_permission", "user-1", "request-1"],
    ]);
  });

  it("records an outsider's refusal with no tenant or site, the probed scope staying the entity, and logs every id", async () => {
    const { sink, denials, log } = fakeSink();

    await recordDenial(
      sink,
      withIds(forbidden("no_role_on_site"), {
        userId: "user-1",
        tenantId: "t2",
        siteId: "s3",
        action: "site.view",
        outside: true,
      }),
    );
    await recordDenial(
      sink,
      withIds(forbidden("no_role_on_tenant"), { userId: "user-1", tenantId: "t2", action: "file.view", outside: true }),
    );
    await recordDenial(
      sink,
      withIds(forbidden("no_role_on_site"), {
        userId: "user-1",
        tenantId: "t1",
        siteId: "s2",
        action: "site.view",
        outside: false,
      }),
    );

    expect(denials).toEqual([
      [null, null, "site", "s3", "site.view", "no_role_on_site", "user-1", "request-1"],
      [null, null, "tenant", "t2", "file.view", "no_role_on_tenant", "user-1", "request-1"],
      ["t1", "s2", "site", "s2", "site.view", "no_role_on_site", "user-1", "request-1"],
    ]);
    expect(log.warn).toHaveBeenCalledWith("access denied", {
      access: {
        denied: {
          userId: "user-1",
          tenantId: "t2",
          siteId: "s3",
          action: "site.view",
          outside: true,
          reason: "no_role_on_site",
        },
      },
    });
    expect(log.audit.deny).toHaveBeenCalledWith("no_role_on_site", {
      action: "site.view",
      actor: { type: "user", id: "user-1" },
      target: { type: "site", id: "s3" },
    });
  });

  it.each(["recorded", "skipped"] as const)(
    "sets access.denialRecord to %s on the wide event, with no cap warning",
    async (result) => {
      const { sink, log } = fakeSink({ denialRows: [{ result, cap: null }] });

      await recordDenial(
        sink,
        withIds(forbidden("no_permission"), { userId: "user-1", tenantId: "t1", siteId: "s1", action: "plot.hold" }),
      );

      expect(log.set).toHaveBeenCalledWith({ access: { denialRecord: result } });
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(log.warn).toHaveBeenCalledWith("access denied", expect.anything());
      expect(log.error).not.toHaveBeenCalled();
    },
  );

  it("warns that a cap was reached, with the user, the action, and the cap the database named", async () => {
    const { sink, log } = fakeSink({ denialRows: [{ result: "cap_row", cap: "denial_cap_user" }] });

    await recordDenial(
      sink,
      withIds(forbidden("no_permission"), { userId: "user-1", tenantId: "t1", siteId: "s1", action: "plot.hold" }),
    );

    expect(log.set).toHaveBeenCalledWith({ access: { denialRecord: "cap_row" } });
    expect(log.warn).toHaveBeenCalledWith("denial cap reached", {
      access: { cap: "denial_cap_user", userId: "user-1", action: "plot.hold" },
    });
  });

  it("sets access.denialRecord to error and logs it as not recorded when the database answers an unexpected row", async () => {
    const { sink, log } = fakeSink({ denialRows: [{ result: "cap_row", cap: null }] });

    await recordDenial(
      sink,
      withIds(forbidden("no_permission"), { userId: "user-1", tenantId: "t1", siteId: "s1", action: "plot.hold" }),
    );

    expect(log.set).toHaveBeenCalledWith({ access: { denialRecord: "error" } });
    expect(log.warn).not.toHaveBeenCalledWith("denial cap reached", expect.anything());
    expect(log.error).toHaveBeenCalledWith(expect.any(Error), {
      audit: { notRecorded: "access.denied", userId: "user-1", tenantId: "t1", siteId: "s1" },
    });
  });

  it("calls log.audit.deny on the wide event with ids, the action, and the reason, and no target for the platform", async () => {
    const { sink, log } = fakeSink();

    await recordDenial(
      sink,
      withIds(forbidden("no_role_on_site"), { userId: "user-1", tenantId: "t1", siteId: "s1", action: "map.view" }),
    );
    await recordDenial(sink, withIds(forbidden("no_permission"), { userId: "user-1", action: "tenant.view_all" }));

    expect(log.audit.deny.mock.calls).toEqual([
      [
        "no_role_on_site",
        { action: "map.view", actor: { type: "user", id: "user-1" }, target: { type: "site", id: "s1" } },
      ],
      ["no_permission", { action: "tenant.view_all", actor: { type: "user", id: "user-1" }, target: undefined }],
    ]);
  });

  it("records a refusal with no reason code or action as forbidden on an unknown action", async () => {
    const { sink, denials } = fakeSink();

    await recordDenial(sink, withIds(new AccessError("FORBIDDEN"), { userId: "user-1" }));

    expect(denials).toEqual([[null, null, "platform", null, "unknown", "forbidden", "user-1", "request-1"]]);
  });

  it("writes the denial log line but no entry when the error names no user", async () => {
    const { sink, denials, log } = fakeSink();

    await recordDenial(sink, withIds(forbidden("no_permission"), { siteId: "s1", action: "site.view" }));

    expect(log.warn).toHaveBeenCalledWith("access denied", {
      access: { denied: { siteId: "s1", action: "site.view", reason: "no_permission" } },
    });
    expect(denials).toEqual([]);
    expect(log.set).not.toHaveBeenCalled();
  });

  it("still records the entry when there is no request log, as in a job or a script", async () => {
    const { sink, denials } = fakeSink({ withLog: false });

    await recordDenial(
      sink,
      withIds(forbidden("no_role_on_site"), { userId: "user-1", siteId: "s1", action: "site.view" }),
    );

    expect(denials).toHaveLength(1);
  });

  it("logs a failure to record at error level, with ids only, sets access.denialRecord to error, and resolves so the response is unchanged", async () => {
    const { sink, log } = fakeSink({ failing: true });

    await expect(
      recordDenial(
        sink,
        withIds(forbidden("no_role_on_site"), { userId: "user-1", tenantId: "t1", siteId: "s1", action: "site.view" }),
      ),
    ).resolves.toBeUndefined();

    expect(log.set).toHaveBeenCalledWith({ access: { denialRecord: "error" } });
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: "permission denied for function audit_record_denial" }),
      {
        audit: { notRecorded: "access.denied", userId: "user-1", tenantId: "t1", siteId: "s1" },
      },
    );
  });
});

describe("recordSuperAdminAccess (AC-8)", () => {
  it("records the action taken in a foreign builder as a successful super admin event, and marks the wide event", async () => {
    const { sink, events, log } = fakeSink();

    await recordSuperAdminAccess(sink, { userId: "admin-0", action: "site.view", tenantId: "t2", siteId: "s3" });

    expect(events).toEqual([
      ["t2", "s3", "site", "s3", "site.view", "success", null, "user", "admin-0", true, "request-1"],
    ]);
    expect(log.set).toHaveBeenCalledWith({
      access: { superAdmin: { userId: "admin-0", tenantId: "t2", siteId: "s3", action: "site.view" } },
    });
  });

  it("records a tenant call against the tenant", async () => {
    const { sink, events } = fakeSink();

    await recordSuperAdminAccess(sink, { userId: "admin-0", action: "member.manage", tenantId: "t2" });

    expect(events).toEqual([
      ["t2", null, "tenant", "t2", "member.manage", "success", null, "user", "admin-0", true, "request-1"],
    ]);
  });

  it("marks the wide event but records no entry when no builder is involved", async () => {
    const { sink, events, log } = fakeSink();

    await recordSuperAdminAccess(sink, { userId: "admin-0", action: "file.view" });

    expect(events).toEqual([]);
    expect(log.set).toHaveBeenCalledTimes(1);
  });

  it("logs a failure to record at error level and resolves, so the call goes on", async () => {
    const { sink, log } = fakeSink({ failing: true });

    await expect(
      recordSuperAdminAccess(sink, { userId: "admin-0", action: "site.view", tenantId: "t2", siteId: "s3" }),
    ).resolves.toBeUndefined();

    expect(log.error).toHaveBeenCalledWith(expect.any(Error), {
      audit: { notRecorded: "access.super_admin", userId: "admin-0", tenantId: "t2" },
    });
  });
});
