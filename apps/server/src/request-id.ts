import type { AppEnv } from "./types";

type RequestLogger = AppEnv["Variables"]["log"];

/**
 * A request id worth keeping (spec 0006, AC-13). evlog takes it from the client's `x-request-id`
 * header, so anything longer or freer could carry a name or other text into an audit entry and the
 * hash chained file.
 */
const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * evlog's request id for this request when it is 1 to 64 letters, digits, `-`, or `_`; else a new
 * one, set on the wide event in its place, so every later call in the same request reads it back
 * and the request keeps one id (spec 0006). Every audit entry the request causes carries it, so a
 * history entry leads back to its request log.
 */
export function requestIdOf(log: RequestLogger): string {
  const known = log.getContext().requestId;
  if (typeof known === "string" && SAFE_REQUEST_ID.test(known)) return known;
  const requestId = crypto.randomUUID();
  log.set({ requestId });
  return requestId;
}
