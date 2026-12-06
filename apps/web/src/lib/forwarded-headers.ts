import { headers } from "next/headers";

/**
 * Headers for server side calls to `SERVER_URL`: only the incoming `cookie`, so the
 * server sees the user's session. Without it, sign in gating silently sees nobody.
 */
export async function forwardedCookieHeaders(): Promise<Record<string, string>> {
  const cookie = (await headers()).get("cookie");
  return cookie ? { cookie } : {};
}
