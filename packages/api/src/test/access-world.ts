import { randomUUID } from "node:crypto";

import type { Session } from "@site-saathi/auth";
import type { Database, SiteRole } from "@site-saathi/db";
import { testSiteCode } from "@site-saathi/db/test/database";
import { TRPCError } from "@trpc/server";
import { expect } from "vitest";

import type { AccessResolver, CallerSession } from "../access/resolver";
import type { Context } from "../context";
import type { JobProducer } from "../lib/jobs";
import type { SiteLive } from "../lib/live";
import type { FileStore } from "../lib/storage";
import { appRouter } from "../routers/index";
import { memoryJobs } from "./memory-jobs";
import { memoryLive } from "./memory-live";
import { TEST_KYC_KEYS } from "./kyc-keys";
import { memoryFileStore } from "./memory-file-store";

export type LogCall = { method: "set" | "warn" | "error"; args: unknown[] };

export function sessionFor(userId: string, expiresAt = new Date(Date.now() + 3_600_000)): CallerSession {
  return { user: { id: userId }, session: { id: `session-${userId}`, expiresAt } };
}

/** A tRPC caller for one user (or nobody), with a log that records every call. */
export function callerFor(
  resolver: AccessResolver,
  userId: string | null,
  live: SiteLive = memoryLive().live,
  jobs: JobProducer = memoryJobs().jobs,
  fileStore: FileStore = memoryFileStore().store,
  request: { forwardedFor?: string | null; selfRegistration?: boolean } = {},
) {
  const calls: LogCall[] = [];
  const log = {
    set: (...args: unknown[]) => calls.push({ method: "set", args }),
    warn: (...args: unknown[]) => calls.push({ method: "warn", args }),
    error: (...args: unknown[]) => calls.push({ method: "error", args }),
  };
  const session = userId ? (sessionFor(userId) as unknown as Session) : null;
  const ctx: Context = {
    session,
    resolver,
    log,
    requestId: `request-${randomUUID()}`,
    live,
    jobs,
    kyc: TEST_KYC_KEYS,
    fileStore,
    forwardedFor: request.forwardedFor ?? null,
    selfRegistration: request.selfRegistration ?? false,
  };
  return { caller: appRouter.createCaller(ctx), calls };
}

/** Every value a caller put on its wide event or logged, as one string, to search for personal data in it. */
export function loggedText(calls: readonly LogCall[]): string {
  return JSON.stringify(
    calls.map((call) => call.args),
    (_, value: unknown) => (typeof value === "bigint" ? String(value) : value),
  );
}

/** Expects a TRPCError (or AccessError) with this code and reason. */
export async function denied(promise: Promise<unknown>, code: string, reason: string | null = null) {
  const error = await promise.then(
    () => null,
    (cause: unknown) => cause,
  );
  expect(error).not.toBeNull();
  const actual = error instanceof TRPCError ? error : (error as { code?: string; reason?: string | null });
  expect((actual as { code?: string }).code).toBe(code);
  const reasonOf =
    error instanceof TRPCError
      ? (error.cause as { reason?: string | null } | undefined)?.reason
      : (actual as { reason?: string | null }).reason;
  expect(reasonOf ?? null).toBe(reason);
}

/**
 * Tenant T1 with sites A and B, tenant T2 with site C. admin1 runs T1, admin2 runs T2; staffA is
 * staff on A; multi is a broker on A and a customer on C; owner and accountant are on A; super has
 * no membership.
 */
export async function createAccessWorld(db: Database) {
  const user = async (name: string, isSuperAdmin = false) =>
    (
      await db.user.create({
        data: { id: randomUUID(), name, email: `${name}-${randomUUID()}@example.test`, isSuperAdmin },
      })
    ).id;
  const t1 = (await db.tenant.create({ data: { name: `Access T1 ${randomUUID()}` } })).id;
  const t2 = (await db.tenant.create({ data: { name: `Access T2 ${randomUUID()}` } })).id;
  const site = async (tenantId: string, name: string) =>
    (await db.site.create({ data: { tenantId, name, slug: `access-${randomUUID()}`, code: testSiteCode() } })).id;
  const siteA = await site(t1, "Site A");
  const siteB = await site(t1, "Site B");
  const siteC = await site(t2, "Site C");

  const [admin1, admin2, staffA, staffB, multi, owner, accountant, superAdmin] = [
    await user("admin1"),
    await user("admin2"),
    await user("staffA"),
    await user("staffB"),
    await user("multi"),
    await user("owner"),
    await user("accountant"),
    await user("super", true),
  ];
  await db.tenantMember.create({ data: { tenantId: t1, userId: admin1, role: "builder_admin" } });
  await db.tenantMember.create({ data: { tenantId: t2, userId: admin2, role: "builder_admin" } });
  const member = (tenantId: string, siteId: string, userId: string, role: SiteRole) =>
    db.siteMember.create({ data: { tenantId, siteId, userId, role } });
  await member(t1, siteA, staffA, "site_staff");
  await member(t1, siteB, staffB, "site_staff");
  await member(t1, siteA, multi, "broker");
  await member(t2, siteC, multi, "customer");
  await member(t1, siteA, owner, "land_owner");
  await member(t1, siteA, accountant, "accountant");
  return { t1, t2, siteA, siteB, siteC, admin1, admin2, staffA, staffB, multi, owner, accountant, superAdmin };
}

export type AccessWorld = Awaited<ReturnType<typeof createAccessWorld>>;
