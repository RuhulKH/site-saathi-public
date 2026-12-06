import type { Session } from "@site-saathi/auth";
import { DataGuardError, ScopeError, type Database } from "@site-saathi/db";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import superjson, { type SuperJSONResult } from "superjson";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createAccessResolver } from "./access/resolver";
import type { Context } from "./context";
import { authedProcedure, router, siteProcedure, superAdminProcedure, tenantProcedure } from "./index";
import { BookingError, type BookingErrorReason } from "./modules/bookings/errors";
import { sessionFor } from "./test/access-world";
import { IDS, memoryAccessWorld, NO_DATABASE } from "./test/memory-access";
import { memoryLive } from "./test/memory-live";
import { memoryJobs } from "./test/memory-jobs";
import { TEST_KYC_KEYS } from "./test/kyc-keys";
import { memoryFileStore } from "./test/memory-file-store";

const testRouter = router({
  site: siteProcedure("site.view").query(({ ctx }) => ({ tenantId: ctx.access.tenantId, siteId: ctx.access.siteId })),
  tenant: tenantProcedure("member.manage").query(({ ctx }) => ctx.access.tenantId),
  platform: superAdminProcedure("tenant.view_all").query(() => "ok"),
  me: authedProcedure.query(({ ctx }) => ctx.session.user.id),
  scopeBug: siteProcedure("site.view").query(() => {
    throw new ScopeError("Model User is global and cannot be read through the scoped client.");
  }),
  guardBug: siteProcedure("site.view").query(() => {
    throw new DataGuardError("A plot may not move to another site.");
  }),
  refused: siteProcedure("site.view")
    .input(z.object({ reason: z.string() }))
    .query(({ input }) => {
      throw new BookingError(input.reason as BookingErrorReason);
    }),
  wire: authedProcedure
    .input(z.object({ amountPaise: z.bigint(), at: z.date() }))
    .query(({ input }) => ({ amountPaise: input.amountPaise + 1n, at: input.at })),
});

function setup(userId: string | null) {
  const world = memoryAccessWorld();
  const resolver = createAccessResolver({ db: NO_DATABASE, source: world.source });
  const log = { set: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const session = userId ? (sessionFor(userId) as unknown as Session) : null;
  const ctx: Context = {
    session,
    resolver,
    log,
    requestId: "request-1",
    live: memoryLive().live,
    jobs: memoryJobs().jobs,
    kyc: TEST_KYC_KEYS,
    fileStore: memoryFileStore().store,
    forwardedFor: null,
    selfRegistration: false,
  };
  return { world, log, ctx, caller: testRouter.createCaller(ctx) };
}

/** Calls a query the way the browser does (superjson on the wire), so the test sees the error shape it gets. */
async function overHttp(ctx: Context, path: string, input?: unknown) {
  const query = input === undefined ? "" : `?input=${encodeURIComponent(superjson.stringify(input))}`;
  const response = await fetchRequestHandler({
    endpoint: "/trpc",
    req: new Request(`http://localhost/trpc/${path}${query}`),
    router: testRouter,
    createContext: () => ctx,
  });
  const body = (await response.json()) as { result?: { data: SuperJSONResult }; error?: SuperJSONResult };
  const error = body.error
    ? superjson.deserialize<{ data: { code: string; reason: string | null } }>(body.error)
    : undefined;
  return {
    status: response.status,
    data: error?.data,
    result: body.result ? superjson.deserialize(body.result.data) : undefined,
  };
}

describe("the tRPC boundary (AC-16)", () => {
  it("sends FORBIDDEN with its reason code, and logs one denial with ids and the reason only", async () => {
    const { ctx, log } = setup(IDS.staffA);

    const { status, data } = await overHttp(ctx, "site", { siteId: IDS.siteB });

    expect(status).toBe(403);
    expect(data).toMatchObject({ code: "FORBIDDEN", reason: "no_role_on_site" });
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith("access denied", {
      access: {
        denied: {
          userId: IDS.staffA,
          siteId: IDS.siteB,
          tenantId: IDS.t1,
          action: "site.view",
          outside: false,
          reason: "no_role_on_site",
        },
      },
    });
  });

  it("still sends FORBIDDEN when the access.denied entry cannot be written, and logs that at error level (spec 0006)", async () => {
    // NO_DATABASE has no $queryRaw, so recording the event fails.
    const { ctx, log } = setup(IDS.staffA);

    const { status, data } = await overHttp(ctx, "site", { siteId: IDS.siteB });

    expect(status).toBe(403);
    expect(data).toMatchObject({ code: "FORBIDDEN", reason: "no_role_on_site" });
    expect(log.error).toHaveBeenCalledWith(expect.any(Error), {
      audit: { notRecorded: "access.denied", userId: IDS.staffA, tenantId: IDS.t1, siteId: IDS.siteB },
    });
  });

  it("sends NOT_FOUND and UNAUTHORIZED with no reason, and logs no denial", async () => {
    const signedIn = setup(IDS.admin1);
    const notFound = await overHttp(signedIn.ctx, "site", { siteId: IDS.unknown });
    const signedOut = setup(null);
    const unauthorized = await overHttp(signedOut.ctx, "me");

    expect([notFound.status, notFound.data]).toEqual([
      404,
      expect.objectContaining({ code: "NOT_FOUND", reason: null }),
    ]);
    expect([unauthorized.status, unauthorized.data]).toEqual([
      401,
      expect.objectContaining({ code: "UNAUTHORIZED", reason: null }),
    ]);
    expect(signedIn.log.warn).not.toHaveBeenCalled();
    expect(signedOut.log.warn).not.toHaveBeenCalled();
  });

  it.each([
    ["ScopeError", "scopeBug"],
    ["DataGuardError", "guardBug"],
  ])("keeps a %s as INTERNAL_SERVER_ERROR and logs it at error level as a code bug", async (name, path) => {
    const { ctx, log } = setup(IDS.staffA);

    const { status, data } = await overHttp(ctx, path, { siteId: IDS.siteA });

    expect(status).toBe(500);
    expect(data).toMatchObject({ code: "INTERNAL_SERVER_ERROR", reason: null });
    expect(log.error).toHaveBeenCalledWith(expect.objectContaining({ name }), { access: { codeBug: name } });
    expect(log.warn).not.toHaveBeenCalled();
  });

  // covers: spec 0005, AC-3, AC-7, AC-9, AC-14, AC-16 (the reason the screens turn into words)
  it.each([
    ["no_customer_profile", 412, "PRECONDITION_FAILED"],
    ["site_not_open", 412, "PRECONDITION_FAILED"],
    ["rate_limited", 429, "TOO_MANY_REQUESTS"],
    ["client_ref_reused", 400, "BAD_REQUEST"],
    ["release_reason_required", 400, "BAD_REQUEST"],
  ])("sends a BookingError %s as %i %s with its reason, and logs no denial", async (reason, status, code) => {
    const { ctx, log } = setup(IDS.staffA);

    const result = await overHttp(ctx, "refused", { siteId: IDS.siteA, reason });

    expect(result.status).toBe(status);
    expect(result.data).toMatchObject({ code, reason });
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });

  it("refuses a malformed site id with BAD_REQUEST before resolving any access", async () => {
    const { ctx, log, world } = setup(IDS.staffA);
    const profile = vi.spyOn(world.source, "profile");

    const { status, data } = await overHttp(ctx, "site", { siteId: "not-a-site" });

    expect(status).toBe(400);
    expect(data).toMatchObject({ code: "BAD_REQUEST", reason: null });
    expect(profile).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });
});

describe("the wire format (spec 0005, AC-21)", () => {
  it("carries bigint money and Date stamps both ways as themselves", async () => {
    const { ctx } = setup(IDS.admin1);
    const at = new Date("2026-04-01T00:01:00.000+05:30");

    const { status, result } = await overHttp(ctx, "wire", { amountPaise: 99_999_999_999_999n, at });

    expect(status).toBe(200);
    expect(result).toEqual({ amountPaise: 100_000_000_000_000n, at });
  });
});

describe("the procedure builders", () => {
  it("runs a site procedure in the site's own tenant, whatever else the input names", async () => {
    const { caller } = setup(IDS.admin1);
    const input = { siteId: IDS.siteB, tenantId: IDS.t2 } as { siteId: string };

    await expect(caller.site(input)).resolves.toEqual({ tenantId: IDS.t1, siteId: IDS.siteB });
  });

  // covers: AC-2
  it("checks a tenant procedure's tenant against the caller's roles", async () => {
    const { caller } = setup(IDS.admin1);

    await expect(caller.tenant({ tenantId: IDS.t1 })).resolves.toBe(IDS.t1);
    await expect(caller.tenant({ tenantId: IDS.t2 })).rejects.toMatchObject({
      code: "FORBIDDEN",
      cause: expect.objectContaining({ reason: "no_role_on_tenant" }),
    });
  });

  // covers: AC-12
  it("marks the wide event on every super admin procedure call with ids only, and refuses everyone else", async () => {
    const superAdmin = setup(IDS.superAdmin);
    await expect(superAdmin.caller.platform()).resolves.toBe("ok");
    expect(superAdmin.log.set).toHaveBeenCalledWith({
      access: { superAdmin: { userId: IDS.superAdmin, tenantId: null, siteId: null, action: "tenant.view_all" } },
    });

    const admin = setup(IDS.admin1);
    await expect(admin.caller.platform()).rejects.toMatchObject({
      code: "FORBIDDEN",
      cause: expect.objectContaining({ reason: "no_permission" }),
    });
    // The refusal is marked as a denial (access.denialRecord, spec 0006), never as super admin access.
    expect(admin.log.set).not.toHaveBeenCalledWith({
      access: expect.objectContaining({ superAdmin: expect.anything() }),
    });
  });
});

describe("who a procedure's writes are attributed to (spec 0006, AC-5)", () => {
  /** An unscoped client that records the audit context each transaction sets before the work runs. */
  function recordingDatabase() {
    const contexts: unknown[][] = [];
    const tx = {
      $executeRaw: vi.fn(async (_sql: TemplateStringsArray, ...values: unknown[]) => (contexts.push(values), 1)),
    };
    const db: Record<string, unknown> = {
      $transaction: vi.fn(async (work: (inner: typeof tx) => Promise<unknown>) => work(tx)),
    };
    db.$extends = () => db;
    return { db: db as unknown as Database, contexts };
  }

  const writes = router({
    site: siteProcedure("site.edit").mutation(({ ctx }) => ctx.db.$transaction(async () => "written")),
    tenant: tenantProcedure("member.manage").mutation(({ ctx }) => ctx.db.$transaction(async () => "written")),
    platform: superAdminProcedure("tenant.suspend").mutation(({ ctx }) => ctx.db.$transaction(async () => "written")),
  });

  function writerAs(userId: string) {
    const { db, contexts } = recordingDatabase();
    const resolver = createAccessResolver({ db, source: memoryAccessWorld().source });
    const ctx: Context = {
      session: sessionFor(userId) as unknown as Session,
      resolver,
      log: null,
      requestId: "request-7",
      live: memoryLive().live,
      jobs: memoryJobs().jobs,
      kyc: TEST_KYC_KEYS,
      fileStore: memoryFileStore().store,
      forwardedFor: null,
      selfRegistration: false,
    };
    return { caller: writes.createCaller(ctx), contexts };
  }

  it("labels a site and a tenant procedure's transaction with the session user, the declared action, and the request id", async () => {
    const { caller, contexts } = writerAs(IDS.admin1);

    await caller.site({ siteId: IDS.siteA });
    await caller.tenant({ tenantId: IDS.t1 });

    expect(contexts).toEqual([
      ["user", IDS.admin1, "false", "site.edit", "request-7", ""],
      ["user", IDS.admin1, "false", "member.manage", "request-7", ""],
    ]);
  });

  it("labels a super admin procedure's transaction with the super admin, the flag, and the platform action", async () => {
    const { caller, contexts } = writerAs(IDS.superAdmin);

    await caller.platform();

    expect(contexts).toEqual([["user", IDS.superAdmin, "true", "tenant.suspend", "request-7", ""]]);
  });

  it("takes nothing about the actor from the input", async () => {
    const { caller, contexts } = writerAs(IDS.admin1);
    const forged = { siteId: IDS.siteA, actorId: IDS.superAdmin, userId: IDS.superAdmin, action: "tenant.suspend" } as {
      siteId: string;
    };

    await caller.site(forged);

    expect(contexts).toEqual([["user", IDS.admin1, "false", "site.edit", "request-7", ""]]);
  });
});
