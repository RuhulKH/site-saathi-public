import { createAuthMiddleware, type BetterAuthInstance } from "evlog/better-auth";

/**
 * Puts the signed in user on each request's wide event by id only (spec 0006, AC-13). evlog's
 * defaults also copy the name, email, and image, and the session's IP address and user agent, and
 * logs carry ids only.
 */
export function createUserIdentifier(auth: BetterAuthInstance) {
  return createAuthMiddleware(auth, {
    exclude: ["/api/auth/**"],
    fields: ["id"],
    session: false,
  });
}
