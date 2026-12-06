/** Where a sign in may send someone back to: the public register form and site pages (spec 0018, AC-7). */
const RETURN_PREFIXES = ["/launch/", "/sites/"] as const;

/**
 * The `next` path a sign in or sign up returns to, or null to fall back to the landing path. Only a relative path on
 * this origin under `/launch/` or `/sites/` passes, never a protocol relative `//host`, a backslash, or a scheme, so
 * the parameter cannot be used as an open redirect.
 */
export function safeReturnPath(value: string | string[] | undefined | null): string | null {
  if (typeof value !== "string" || value.length > 300) return null;
  if (!RETURN_PREFIXES.some((prefix) => value.startsWith(prefix))) return null;
  if (value.includes("//") || value.includes("\\")) return null;
  // No spaces or control characters, which could split a header or hide a scheme.
  if ([...value].some((char) => char.charCodeAt(0) <= 0x20 || char.charCodeAt(0) === 0x7f)) return null;
  return value;
}
