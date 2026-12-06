import { Prisma } from "../prisma/generated/client";

/** Master data (spec 0003): soft deleted, so normal reads hide deleted rows. */
export const SOFT_DELETE_MODELS: ReadonlySet<string> = new Set([
  "TenantMember",
  "SiteMember",
  "Site",
  "Plot",
  "Customer",
  // Spec 0011: archived plans and stages.
  "PaymentPlan",
  "SiteMilestone",
  // Spec 0012: a removed approval or owner.
  "SiteApproval",
  "SiteOwner",
  // Spec 0017: a removed co applicant or nominee.
  "BookingCoApplicant",
  "BookingNominee",
]);

/**
 * The only models `delete` and `deleteMany` may touch: Better Auth's tables, `stored_file` (the
 * orphan sweeper), `map_draft` (deleted at publish and discard, spec 0007), and `kyc_document` (a
 * PAN and Form 60 switch, spec 0017). Every other model is guarded by default, new ones included;
 * `MapShape` never joins (shapes are immutable), and neither does `KycDataKey` until erasure (#42).
 */
const HARD_DELETE_MODELS: ReadonlySet<string> = new Set([
  "User",
  "Session",
  "Account",
  "Verification",
  "StoredFile",
  "MapDraft",
  "KycDocument",
]);

const NO_UPSERT_MODELS: ReadonlySet<string> = new Set(["Payment", "NumberSequence", "AuditEvent", "HoldExtension"]);

/** Ledger rows that are written once and never changed (spec 0016); the database refuses it too. */
const NO_UPDATE_MODELS: ReadonlySet<string> = new Set(["HoldExtension"]);

/** Written only by the audit triggers and audit_record_event, as the owner (spec 0006). */
const AUDIT_WRITES: ReadonlySet<string> = new Set([
  "create",
  "createMany",
  "createManyAndReturn",
  "update",
  "updateMany",
  "updateManyAndReturn",
  "upsert",
  "delete",
  "deleteMany",
]);

const PAYMENT_MUTABLE_FIELDS: ReadonlySet<string> = new Set(["status", "updatedAt", "updatedBy"]);

/** Set only by `softDelete` (raw SQL), which checks live children first. */
const SOFT_DELETE_FIELDS: readonly string[] = ["deletedAt", "deletedBy"];

const READ_OPERATIONS: ReadonlySet<string> = new Set([
  "findMany",
  "findFirst",
  "findFirstOrThrow",
  "findUnique",
  "findUniqueOrThrow",
  "count",
  "aggregate",
  "groupBy",
]);

const UPDATE_OPERATIONS: ReadonlySet<string> = new Set(["update", "updateMany", "updateManyAndReturn"]);

/** A write the data model never allows through the client (spec 0003). */
export class DataGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DataGuardError";
  }
}

type Where = Record<string, unknown>;

/**
 * True when the caller filters on deletedAt themselves, at the top level or inside AND, OR, NOT. A key
 * whose value is undefined does not count: Prisma drops it, so the filter would silently vanish.
 */
function mentionsDeletedAt(where: unknown): boolean {
  if (Array.isArray(where)) return where.some(mentionsDeletedAt);
  if (!where || typeof where !== "object") return false;
  const filter = where as Where;
  return filter.deletedAt !== undefined || ["AND", "OR", "NOT"].some((key) => mentionsDeletedAt(filter[key]));
}

/** The soft delete fields a write's data sets (undefined values are skipped, as Prisma skips them). */
function softDeleteFieldsIn(data: unknown): string[] {
  if (!data || typeof data !== "object") return [];
  return SOFT_DELETE_FIELDS.filter((field) => (data as Where)[field] !== undefined);
}

/**
 * Soft delete read filter plus the delete, soft delete, and ledger guards. Top level operations only:
 * nested `include`/`select` of a soft delete relation must add `where: { deletedAt: null }` itself, and
 * raw SQL bypasses all of this (the payment and booking triggers still apply).
 */
export const dataGuards = Prisma.defineExtension({
  name: "data-guards",
  query: {
    $allModels: {
      $allOperations({ model, operation, args, query }) {
        if (READ_OPERATIONS.has(operation) && SOFT_DELETE_MODELS.has(model)) {
          const read = (args ?? {}) as { where?: Where };
          if (!mentionsDeletedAt(read.where)) {
            return query({ ...read, where: { ...read.where, deletedAt: null } } as typeof args);
          }
        }

        if (model === "AuditEvent" && AUDIT_WRITES.has(operation)) {
          throw new DataGuardError(
            "Audit entries are never written, changed, or deleted through the client; Postgres records them.",
          );
        }

        if ((operation === "delete" || operation === "deleteMany") && !HARD_DELETE_MODELS.has(model)) {
          throw new DataGuardError(
            model === "Payment"
              ? "Payments are never deleted. Record a reversal instead."
              : `${model} rows are never deleted. Use softDelete or a status change.`,
          );
        }

        if (operation === "upsert" && NO_UPSERT_MODELS.has(model)) {
          throw new DataGuardError(`upsert is not allowed on ${model}.`);
        }

        if (NO_UPDATE_MODELS.has(model) && UPDATE_OPERATIONS.has(operation)) {
          throw new DataGuardError(`${model} rows are never changed. Add a new one instead.`);
        }

        if (SOFT_DELETE_MODELS.has(model) && (UPDATE_OPERATIONS.has(operation) || operation === "upsert")) {
          const write = args as { data?: unknown; update?: unknown };
          const fields = softDeleteFieldsIn(operation === "upsert" ? write.update : write.data);
          if (fields.length > 0) {
            throw new DataGuardError(
              `${model} rows are soft deleted only through softDelete, which checks live children (tried: ${fields.join(", ")}).`,
            );
          }
        }

        if (model === "Payment" && UPDATE_OPERATIONS.has(operation)) {
          const data = ((args as { data?: Where }).data ?? {}) as Where;
          const locked = Object.keys(data).filter((field) => !PAYMENT_MUTABLE_FIELDS.has(field));
          if (locked.length > 0) {
            throw new DataGuardError(
              `A payment can change only status, updatedAt, and updatedBy (tried: ${locked.join(", ")}). Record a reversal instead.`,
            );
          }
        }

        return query(args);
      },
    },
  },
});
