import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import type { Session } from "@site-saathi/auth";
import { createPrismaClient, ScopeError, type Database } from "@site-saathi/db";
import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { z } from "zod";

import { AccessError, forbidden, withIds } from "../access/errors";
import { checkFileAccess } from "../access/files";
import { createAccessResolver } from "../access/resolver";
import { postgresAccessSource } from "../access/source";
import type { Context } from "../context";
import { router, superAdminProcedure } from "../index";
import { LocalDiskFileStore } from "../lib/storage";
import { createFilesService } from "../modules/files/service";
import { callerFor as callerWith, createAccessWorld, denied, sessionFor, type AccessWorld } from "../test/access-world";
import { memoryLive } from "../test/memory-live";
import { memoryJobs } from "../test/memory-jobs";
import { recordDenial } from "./events";
import { TEST_KYC_KEYS } from "../test/kyc-keys";
import { memoryFileStore } from "../test/memory-file-store";

const app = createTestClient({ poolMax: 4 });
const fixtures = createFixtureClient({ poolMax: 2 });
// The owner login, only to backdate denials inside a transaction that always rolls back (the app
// login cannot insert into audit_event, and only old rows reach the day and outsider caps).
const owner = createPrismaClient({ DATABASE_URL: inject("ownerDatabaseUrl") }, { poolMax: 1 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });
const callerFor = (userId: string | null) => callerWith(resolver, userId);

let filesDir: string;

beforeAll(async () => {
  filesDir = await mkdtemp(join(tmpdir(), "audit-events-"));
});

afterAll(async () => {
  await Promise.all([
    app.$disconnect(),
    fixtures.$disconnect(),
    owner.$disconnect(),
    rm(filesDir, { recursive: true, force: true }),
  ]);
});

let w: AccessWorld;

beforeEach(async () => {
  w = await createAccessWorld(fixtures);
});

/** Event entries a user caused, oldest first. */
function eventsBy(userId: string) {
  return fixtures.auditEvent.findMany({ where: { kind: "event", actorId: userId }, orderBy: { seq: "asc" } });
}

describe("access.denied (AC-8)", () => {
  it("records a refused site call with ids, the attempted action, and the reason code only", async () => {
    const { caller } = callerFor(w.staffA);
    await denied(caller.sites.get({ siteId: w.siteB }), "FORBIDDEN", "no_role_on_site");

    expect(await eventsBy(w.staffA)).toEqual([
      expect.objectContaining({
        kind: "event",
        outcome: "denied",
        tenantId: w.t1,
        siteId: w.siteB,
        entityType: "site",
        entityId: w.siteB,
        action: "site.view",
        reason: "no_role_on_site",
        actorType: "user",
        actorSuperAdmin: false,
        before: null,
        after: null,
        changedFields: [],
      }),
    ]);
  });

  it("records a refused permission on the user's own site, and nothing for a call with no session", async () => {
    await denied(
      callerFor(w.staffA).caller.audit.history({ siteId: w.siteA, entityType: "plot", entityId: randomUUID() }),
      "FORBIDDEN",
      "no_permission",
    );
    await denied(callerFor(null).caller.sites.get({ siteId: w.siteA }), "UNAUTHORIZED");

    const [entry] = await eventsBy(w.staffA);
    expect(entry).toMatchObject({ action: "audit.view", reason: "no_permission", siteId: w.siteA });
    expect(await fixtures.auditEvent.count({ where: { kind: "event", actorType: "unknown" } })).toBe(0);
  });

  it("caps a looping caller in the database: 5 refusals of one action, one cap row, then none, each on the wide event (AC-14)", async () => {
    const { caller, calls } = callerFor(w.staffA);
    for (let call = 0; call < 7; call++) {
      await denied(
        caller.audit.history({ siteId: w.siteA, entityType: "plot", entityId: randomUUID() }),
        "FORBIDDEN",
        "no_permission",
      );
    }

    expect((await eventsBy(w.staffA)).map((entry) => entry.reason)).toEqual([
      ...Array(5).fill("no_permission"),
      "denial_cap_action",
    ]);
    const records = calls.flatMap((call) =>
      call.method === "set" ? [(call.args[0] as { access?: { denialRecord?: string } }).access?.denialRecord] : [],
    );
    expect(records.filter(Boolean)).toEqual([...Array(5).fill("recorded"), "cap_row", "skipped"]);
    expect(calls.filter((call) => call.method === "warn" && call.args[0] === "denial cap reached")).toEqual([
      {
        method: "warn",
        args: ["denial cap reached", { access: { cap: "denial_cap_action", userId: w.staffA, action: "audit.view" } }],
      },
    ]);
    // Every refusal still answered FORBIDDEN and wrote its denial log line.
    expect(calls.filter((call) => call.method === "warn" && call.args[0] === "access denied")).toHaveLength(7);
  });
});

describe("who an access.denied entry is filed under (AC-8)", () => {
  it("files a stranger's probe of another builder's site under no tenant, the probed site staying the entity", async () => {
    // staffA works only for T1; site C belongs to T2.
    await denied(callerFor(w.staffA).caller.sites.get({ siteId: w.siteC }), "FORBIDDEN", "no_role_on_site");

    expect(await eventsBy(w.staffA)).toEqual([
      expect.objectContaining({
        tenantId: null,
        siteId: null,
        entityType: "site",
        entityId: w.siteC,
        action: "site.view",
        reason: "no_role_on_site",
      }),
    ]);
    expect(await fixtures.auditEvent.count({ where: { tenantId: w.t2, actorId: w.staffA } })).toBe(0);
  });

  it("keeps the builder for a member refused on a sibling site", async () => {
    // staffB is staff on site B of T1, so site A is not foreign to them.
    await denied(callerFor(w.staffB).caller.sites.get({ siteId: w.siteA }), "FORBIDDEN", "no_role_on_site");

    expect(await eventsBy(w.staffB)).toEqual([
      expect.objectContaining({ tenantId: w.t1, siteId: w.siteA, entityType: "site", entityId: w.siteA }),
    ]);
  });

  it("files a stranger's read of another builder's file with no site under no tenant, the probed tenant staying the entity", async () => {
    const tenantFile = { id: randomUUID(), kind: "layout_plan", tenantId: w.t2, siteId: null, createdBy: null };
    const refusal = await checkFileAccess(resolver, sessionFor(w.staffA), tenantFile).then(
      () => null,
      (cause: unknown) => cause,
    );
    expect(refusal).toBeInstanceOf(AccessError);
    // What the files route does with it (apps/server accessDenied).
    await recordDenial({ db: resolver.unscopedDb, log: null, requestId: "request-file" }, refusal as AccessError);

    expect(await eventsBy(w.staffA)).toEqual([
      expect.objectContaining({
        tenantId: null,
        siteId: null,
        entityType: "tenant",
        entityId: w.t2,
        action: "file.view",
        reason: "no_role_on_tenant",
        requestId: "request-file",
      }),
    ]);
  });

  it("keeps the builder for that builder's staff refused a file with no site", async () => {
    const tenantFile = { id: randomUUID(), kind: "layout_plan", tenantId: w.t1, siteId: null, createdBy: null };
    const refusal = await checkFileAccess(resolver, sessionFor(w.staffA), tenantFile).then(
      () => null,
      (cause: unknown) => cause,
    );
    await recordDenial({ db: resolver.unscopedDb, log: null, requestId: null }, refusal as AccessError);

    expect(await eventsBy(w.staffA)).toEqual([
      expect.objectContaining({ tenantId: w.t1, siteId: null, entityType: "tenant", entityId: w.t1 }),
    ]);
  });
});

/** Ends an owner transaction once its checks ran, so its backdated rows never reach other test files. */
class RollBack extends Error {}

/**
 * Runs the work in an owner transaction that always rolls back. The 1,000 outsider rows the
 * outsider cap needs would otherwise cap every other file's outsider denials for a day.
 */
async function inRolledBackOwnerTransaction(work: (tx: Database) => Promise<void>) {
  await owner
    .$transaction(
      async (tx) => {
        // recordDenial reaches the database only through $queryRaw, which the transaction client has.
        await work(tx as unknown as Database);
        throw new RollBack();
      },
      { timeout: 20_000 },
    )
    .catch((error: unknown) => {
      if (!(error instanceof RollBack)) throw error;
    });
}

/** Well formed `denied` rows recorded `age` ago, as only the owner can write them. */
async function backdate(
  tx: Database,
  rows: {
    count: number;
    age: string;
    actor: string | null;
    tenant: string | null;
    site: string | null;
    action?: string;
  },
) {
  await tx.$executeRaw`
    INSERT INTO audit_event (id, tenant_id, site_id, kind, entity_type, entity_id, op, action, outcome, reason,
      actor_type, actor_id, actor_super_admin, request_id, changed_fields, before, after, content_hash, recorded_at)
    SELECT v.id, v.tenant_id, v.site_id, 'event', 'site', v.site_id::text, NULL, v.action, 'denied', 'no_permission',
      'user', v.actor_id, false, NULL, '{}', NULL, NULL,
      audit_content_hash(v.id, v.tenant_id, v.site_id, 'event', 'site', v.site_id::text, NULL, v.action, 'denied',
        'no_permission', 'user', v.actor_id, false, NULL, '{}', NULL, NULL, v.recorded_at),
      v.recorded_at
    FROM (
      SELECT uuidv7() AS id, ${rows.tenant}::uuid AS tenant_id, ${rows.site}::uuid AS site_id,
        COALESCE(${rows.actor}::text, gen_random_uuid()::text) AS actor_id,
        COALESCE(${rows.action ?? null}::text, 'action.' || (n % 7)) AS action,
        date_trunc('milliseconds', clock_timestamp() - ${rows.age}::interval) AS recorded_at
      FROM generate_series(1, ${rows.count}::integer) AS n
    ) AS v`;
}

/** A request log that keeps every call, as the tRPC context's would. */
function recordingLog() {
  const calls: { method: string; args: unknown[] }[] = [];
  const log = {
    set: (...args: unknown[]) => calls.push({ method: "set", args }),
    warn: (...args: unknown[]) => calls.push({ method: "warn", args }),
    error: (...args: unknown[]) => calls.push({ method: "error", args }),
  };
  return { log, calls };
}

// covers: AC-14
describe("the denial cap reached warning (AC-14)", () => {
  it.each([
    { cap: "denial_cap_action", backlog: { count: 5, age: "30 seconds", action: "site.view" }, outside: false },
    { cap: "denial_cap_user", backlog: { count: 20, age: "30 seconds" }, outside: false },
    { cap: "denial_cap_day", backlog: { count: 200, age: "23 hours" }, outside: false },
    { cap: "denial_cap_outside", backlog: { count: 1000, age: "1 hour" }, outside: true },
  ])("names $cap, the reason of the cap row that same call wrote", async ({ cap, backlog, outside }) => {
    const actor = `user-${randomUUID()}`;
    const requestId = `request-${randomUUID()}`;
    const probed = outside ? { tenantId: w.t2, siteId: w.siteC } : { tenantId: w.t1, siteId: w.siteA };
    const { log, calls } = recordingLog();

    await inRolledBackOwnerTransaction(async (tx) => {
      // The outsider backlog comes from other users; every other backlog is this user's own.
      await backdate(tx, {
        ...backlog,
        actor: outside ? null : actor,
        tenant: outside ? null : w.t1,
        site: outside ? null : w.siteA,
      });

      await recordDenial(
        { db: tx, log, requestId },
        withIds(forbidden("no_role_on_site"), { userId: actor, ...probed, action: "site.view", outside }),
      );

      expect(calls.filter((call) => call.method === "warn" && call.args[0] === "denial cap reached")).toEqual([
        { method: "warn", args: ["denial cap reached", { access: { cap, userId: actor, action: "site.view" } }] },
      ]);
      expect(calls).toContainEqual({ method: "set", args: [{ access: { denialRecord: "cap_row" } }] });
      expect(calls.filter((call) => call.method === "error")).toEqual([]);
      const written = await tx.$queryRaw<
        {
          reason: string;
          tenant: string | null;
          site: string | null;
          entity_type: string;
          entity_id: string;
          action: string;
        }[]
      >`
        SELECT reason, tenant_id::text AS tenant, site_id::text AS site, entity_type, entity_id, action
        FROM audit_event WHERE actor_id = ${actor} AND request_id = ${requestId}`;
      expect(written).toEqual([
        {
          reason: cap,
          tenant: outside ? null : w.t1,
          site: outside ? null : w.siteA,
          entity_type: "site",
          entity_id: probed.siteId,
          action: "site.view",
        },
      ]);
    });
  });
});

describe("access.super_admin (AC-8)", () => {
  it("records a super admin call into a builder where they hold no membership", async () => {
    await callerFor(w.superAdmin).caller.sites.get({ siteId: w.siteC });

    expect(await eventsBy(w.superAdmin)).toEqual([
      expect.objectContaining({
        outcome: "success",
        tenantId: w.t2,
        siteId: w.siteC,
        entityType: "site",
        entityId: w.siteC,
        action: "site.view",
        actorSuperAdmin: true,
      }),
    ]);
  });
});

describe("audit.viewed (AC-8)", () => {
  it("records the first page of a history view, after the read, and not later pages", async () => {
    const plot = await fixtures.plot.create({
      data: { tenantId: w.t1, siteId: w.siteA, number: "3", sortOrder: 3, areaSqft: 480 },
    });
    await fixtures.plot.update({ where: { id: plot.id }, data: { tags: ["corner"] } });
    const { caller } = callerFor(w.admin1);

    const first = await caller.audit.history({ siteId: w.siteA, entityType: "plot", entityId: plot.id, limit: 1 });
    expect(first.entries.map((entry) => entry.action)).toEqual([null]);
    await caller.audit.history({
      siteId: w.siteA,
      entityType: "plot",
      entityId: plot.id,
      limit: 1,
      cursor: first.nextCursor!,
    });

    const views = await eventsBy(w.admin1);
    expect(views).toEqual([
      expect.objectContaining({ action: "audit.viewed", entityType: "plot", entityId: plot.id, siteId: w.siteA }),
    ]);
    const again = await caller.audit.history({ siteId: w.siteA, entityType: "plot", entityId: plot.id });
    expect(again.entries[0]).toMatchObject({
      kind: "event",
      action: "audit.viewed",
      actor: { id: w.admin1, name: "admin1" },
    });
  });
});

describe("superAdminProcedure writes (AC-5)", () => {
  const platform = router({
    rename: superAdminProcedure("tenant.suspend")
      .input(z.object({ tenantId: z.uuid() }))
      .mutation(({ ctx, input }) =>
        ctx.db.$transaction((tx) =>
          tx.tenant.update({ where: { id: input.tenantId }, data: { gstin: "24AAAAA0000A1Z5" } }),
        ),
      ),
    outside: superAdminProcedure("tenant.suspend")
      .input(z.object({ tenantId: z.uuid() }))
      .mutation(({ ctx, input }) => ctx.db.tenant.update({ where: { id: input.tenantId }, data: { gstin: "x" } })),
  });
  const callerAs = (userId: string): ReturnType<typeof platform.createCaller> => {
    const ctx: Context = {
      session: sessionFor(userId) as unknown as Session,
      resolver,
      log: null,
      requestId: "request-platform",
      live: memoryLive().live,
      jobs: memoryJobs().jobs,
      kyc: TEST_KYC_KEYS,
      fileStore: memoryFileStore().store,
      forwardedFor: null,
      selfRegistration: false,
    };
    return platform.createCaller(ctx);
  };

  it("labels them with the super admin, the flag, and the platform action", async () => {
    await callerAs(w.superAdmin).rename({ tenantId: w.t2 });

    const entry = await fixtures.auditEvent.findFirstOrThrow({
      where: { entityType: "tenant", entityId: w.t2, op: "update" },
    });
    expect(entry).toMatchObject({
      actorType: "user",
      actorId: w.superAdmin,
      actorSuperAdmin: true,
      action: "tenant.suspend",
      requestId: "request-platform",
      tenantId: w.t2,
      changedFields: ["gstin"],
    });
    expect((await fixtures.tenant.findUniqueOrThrow({ where: { id: w.t2 } })).updatedBy).toBe(w.superAdmin);
  });

  it("refuses a write outside ctx.db.$transaction", async () => {
    await expect(callerAs(w.superAdmin).outside({ tenantId: w.t2 })).rejects.toMatchObject({
      cause: expect.any(ScopeError),
    });
  });
});

describe("POST /files rows (AC-5)", () => {
  it("records an upload's stored_file row as the session user with action file.upload", async () => {
    const files = createFilesService({ db: app, store: new LocalDiskFileStore(filesDir) });
    const png = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a1f2e9d90000000049454e44ae426082",
      "hex",
    );

    const file = await files.saveUpload({
      kind: "layout_plan",
      source: Readable.from([png]),
      createdBy: w.admin1,
      tenantId: w.t1,
      siteId: w.siteA,
      audit: { actorType: "user", actorId: w.admin1, action: "file.upload", requestId: "request-upload" },
    });

    const entry = await fixtures.auditEvent.findFirstOrThrow({
      where: { entityType: "stored_file", entityId: file.id },
    });
    expect(entry).toMatchObject({
      op: "insert",
      actorType: "user",
      actorId: w.admin1,
      action: "file.upload",
      requestId: "request-upload",
      tenantId: w.t1,
      siteId: w.siteA,
    });
  });
});
