/** Stable reason codes for a scope or row that exists but is outside the caller's access (AC-16). */
export const DENIAL_REASONS = [
  "no_role_on_site",
  "no_role_on_tenant",
  "no_permission",
  "not_owner",
  "tenant_suspended",
] as const;

export type DenialReason = (typeof DENIAL_REASONS)[number];

/** A FORBIDDEN or NOT_FOUND answer's reason; other refusals (spec 0005's BookingError) carry their own codes. */
export function denialReasonOf(reason: unknown): DenialReason | null {
  return (DENIAL_REASONS as readonly unknown[]).includes(reason) ? (reason as DenialReason) : null;
}

/** Ids for the denial log line (AC-16): ids and the reason only, never personal data. */
export type DenialIds = {
  userId?: string;
  tenantId?: string;
  siteId?: string;
  action?: string;
  /**
   * The caller holds no membership in the probed builder (spec 0006, AC-8): its `access.denied`
   * entry then carries no tenant or site, so a stranger's probe never lands under that builder.
   * Set only at `no_role_on_site` and `no_role_on_tenant`; absent means false.
   */
  outside?: boolean;
};

/**
 * A failed access check. tRPC procedures turn it into a TRPCError with `data.reason`; the Hono
 * routes into 401, 403 `{ error: "forbidden", reason }`, or 404.
 */
export class AccessError extends Error {
  ids: DenialIds = {};

  constructor(
    readonly code: "UNAUTHORIZED" | "FORBIDDEN" | "NOT_FOUND",
    readonly reason: DenialReason | null = null,
  ) {
    super(reason ? `${code}: ${reason}` : code);
    this.name = "AccessError";
  }
}

export const unauthorized = () => new AccessError("UNAUTHORIZED");
export const notFound = () => new AccessError("NOT_FOUND");
export const forbidden = (reason: DenialReason) => new AccessError("FORBIDDEN", reason);

export function withIds(error: AccessError, ids: DenialIds): AccessError {
  error.ids = { ...error.ids, ...ids };
  return error;
}

/** The denial log line (AC-16), written by the tRPC boundary and the Hono routes. */
export function logDenial(
  log: { warn(message: string, fields?: Record<string, unknown>): void } | null,
  error: AccessError,
) {
  if (error.code !== "FORBIDDEN") return;
  log?.warn("access denied", { access: { denied: { ...error.ids, reason: error.reason } } });
}

export const HTTP_STATUS = { UNAUTHORIZED: 401, FORBIDDEN: 403, NOT_FOUND: 404 } as const;
