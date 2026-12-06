/**
 * The part of the request's evlog wide event the access layer writes to (the server passes
 * `c.get("log")`). Fields carry ids and reason codes only, never names, mobiles, or other personal data.
 */
export type RequestLog = {
  set(fields: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(error: Error | string, fields?: Record<string, unknown>): void;
  /** evlog's audit methods on the wide event (spec 0006): denials call `deny`. */
  audit?: {
    deny(
      reason: string,
      input: { action: string; actor: { type: "user"; id: string }; target?: { type: string; id: string } },
    ): void;
  };
};

/** Marks the wide event of a super admin call outside their memberships, ids only (AC-12). */
export function logSuperAdmin(
  log: RequestLog | null,
  access: { userId: string; action: string; tenantId?: string; siteId?: string },
) {
  log?.set({
    access: {
      superAdmin: {
        userId: access.userId,
        tenantId: access.tenantId ?? null,
        siteId: access.siteId ?? null,
        action: access.action,
      },
    },
  });
}
