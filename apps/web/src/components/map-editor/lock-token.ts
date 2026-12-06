// The draft's lock token lives in this tab's sessionStorage under the version id (spec 0007, Transactions):
// another tab of the same admin takes a new token and ends this one's lock. Storage can be blocked
// (private windows, site data off), so every access is guarded and a missing token means "lock again".

const keyOf = (layoutMapId: string) => `map-lock:${layoutMapId}`;

export function readLockToken(layoutMapId: string): string | null {
  try {
    return sessionStorage.getItem(keyOf(layoutMapId));
  } catch {
    return null;
  }
}

export function writeLockToken(layoutMapId: string, token: string) {
  try {
    sessionStorage.setItem(keyOf(layoutMapId), token);
  } catch {
    // The editor keeps the token in memory for this page anyway.
  }
}

export function clearLockToken(layoutMapId: string) {
  try {
    sessionStorage.removeItem(keyOf(layoutMapId));
  } catch {
    // Nothing to clear.
  }
}

/**
 * One lock request per draft at a time. Every `maps.lock` issues a new token, so two calls racing
 * (React mounting the editor twice in development, a quick remount) would leave the editor holding a
 * token that is no longer the stored one, and its first save would fail with lock_lost.
 */
const lockRequests = new Map<string, Promise<{ lockToken: string }>>();

export function lockOnce(layoutMapId: string, request: () => Promise<{ lockToken: string }>) {
  let pending = lockRequests.get(layoutMapId);
  if (!pending) {
    pending = request();
    lockRequests.set(layoutMapId, pending);
    void pending.catch(() => undefined).finally(() => lockRequests.delete(layoutMapId));
  }
  return pending;
}
