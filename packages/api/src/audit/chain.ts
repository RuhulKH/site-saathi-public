import { createHash } from "node:crypto";

/**
 * The hash chained file's line format (spec 0006): evlog wide events written by `signed(fs drain,
 * { strategy: "hash-chain" })`. Only what verify reads is typed; the rest of each line is hashed as is.
 */
export type AuditLine = {
  audit: {
    hash?: string;
    prevHash?: string;
    signature?: string;
    context?: { auditEventId?: string; contentHash?: string; [key: string]: unknown };
    [key: string]: unknown;
  };
  [key: string]: unknown;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  if (Object.prototype.toString.call(value) !== "[object Object]") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || (value as { constructor?: unknown }).constructor === Object;
}

/**
 * A port of evlog 2.33's internal `stableStringify` (src/audit.ts): keys sorted at every depth,
 * `undefined` written as the bare word `undefined`, a circular reference as "[Circular]". evlog
 * does not export it; the round trip test against evlog's own `signed` catches any drift on upgrade.
 */
export function stableStringify(value: unknown, ancestors: WeakSet<object> = new WeakSet()): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (ancestors.has(value)) return '"[Circular]"';
  if (!Array.isArray(value) && !isPlainObject(value)) return JSON.stringify(value);
  ancestors.add(value);
  const out = Array.isArray(value)
    ? `[${value.map((item) => stableStringify(item, ancestors)).join(",")}]`
    : `{${Object.keys(value)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key], ancestors)}`)
        .join(",")}}`;
  ancestors.delete(value);
  return out;
}

/**
 * The hash evlog's hash chain gives a line: sha256 over the line without `audit.hash` and
 * `audit.signature`, with `audit.prevHash` kept (absent on the very first line).
 */
export function lineHash(line: AuditLine): string {
  const { hash: _hash, signature: _signature, prevHash, ...audit } = line.audit;
  const payload = stableStringify({ ...line, audit: { ...audit, prevHash } });
  return createHash("sha256").update(payload, "utf8").digest("hex");
}
