import type { ITXClientDenyList } from "@prisma/client/runtime/client";
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../prisma/generated/client";
import type { DatabaseConfig } from "./config";
import { dataGuards } from "./guards";

export type DatabaseOptions = {
  /** Max connections in this process's pg pool (spec 0001: server replica 20, worker 10). */
  poolMax?: number;
};

/** The client with the soft delete read filter and the delete and ledger guards (spec 0003). */
export function createPrismaClient(env: DatabaseConfig, options: DatabaseOptions = {}) {
  const adapter = new PrismaPg({
    connectionString: env.DATABASE_URL,
    max: options.poolMax,
  });
  return new PrismaClient({ adapter }).$extends(dataGuards);
}

export type Database = ReturnType<typeof createPrismaClient>;

/** The client inside an interactive transaction (`db.$transaction(async (tx) => ...)`). */
export type Transaction = Omit<Database, ITXClientDenyList>;

export { auditedTransaction, setAuditContext, type AuditContext } from "./audit";
export { DataGuardError } from "./guards";
export { createAuditedClient, createScopedClient, ScopeError, type OwnRuleId, type Scope } from "./scope";
export { LiveChildrenError, NotFoundError, softDelete, type SoftDeleteModel } from "./soft-delete";
export * from "../prisma/generated/enums";
/** `Prisma.sql` fragments shared by raw queries (spec 0016's ended hold rule), and the generated input types. */
export { Prisma } from "../prisma/generated/client";
export type {
  AuditEvent,
  Booking,
  BookingPlan,
  Customer,
  Hold,
  Installment,
  Launch,
  LaunchRegistration,
  NumberSequence,
  Payment,
  PaymentAllocation,
  PaymentPlan,
  Plot,
  PriceList,
  Request,
  Site,
  SiteApproval,
  SiteMember,
  SiteMilestone,
  SiteOwner,
  StoredFile,
  Tenant,
  TenantMember,
} from "../prisma/generated/client";
