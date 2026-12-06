import type { Database, Transaction } from "./index";

/**
 * Who a transaction's writes are attributed to (spec 0006). The audit triggers read it for every row
 * change and the actor stamps; a write without one is recorded as a database login or `unknown`.
 */
export type AuditContext = {
  actorType: "user" | "system";
  /** A user id, or a job or script name such as `job:maintenance:audit-export` or `script:seed`. */
  actorId: string;
  superAdmin?: boolean;
  /** The procedure's policy action, or the job or script name. */
  action?: string;
  requestId?: string;
  reason?: string;
};

/**
 * Labels the current transaction for the audit triggers, in one statement. The settings last only
 * until the transaction ends, so call it first inside every transaction that writes.
 */
export async function setAuditContext(tx: Transaction, context: AuditContext): Promise<void> {
  await tx.$executeRaw`
    SELECT
      set_config('audit.actor_type', ${context.actorType}, true),
      set_config('audit.actor_id', ${context.actorId}, true),
      set_config('audit.super_admin', ${context.superAdmin ? "true" : "false"}, true),
      set_config('audit.action', ${context.action ?? ""}, true),
      set_config('audit.request_id', ${context.requestId ?? ""}, true),
      set_config('audit.reason', ${context.reason ?? ""}, true)`;
}

/**
 * A transaction labelled with the audit context before its first statement. Worker jobs, scripts,
 * uploads, and super admin writes use it; scoped procedures get the same from `ctx.db.$transaction`.
 */
export function auditedTransaction<T>(
  db: Database,
  context: AuditContext,
  fn: (tx: Transaction) => Promise<T>,
  options?: { maxWait?: number; timeout?: number },
): Promise<T> {
  return db.$transaction(async (tx) => {
    await setAuditContext(tx, context);
    return fn(tx);
  }, options);
}
