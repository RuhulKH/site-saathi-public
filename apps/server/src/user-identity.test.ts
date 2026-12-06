import type { BetterAuthInstance } from "evlog/better-auth";
import { describe, expect, it, vi } from "vitest";

import type { AppEnv } from "./types";
import { createUserIdentifier } from "./user-identity";

/** The part of evlog's request logger the identifier touches, recording what it sets. */
function wideEvent() {
  const sets: Record<string, unknown>[] = [];
  const log = {
    set: (fields: Record<string, unknown>) => sets.push(fields),
  } as unknown as AppEnv["Variables"]["log"];
  return { log, sets };
}

/** A Better Auth session with every personal field evlog knows how to copy. */
const auth: BetterAuthInstance = {
  api: {
    getSession: async () => ({
      user: {
        id: "user-1",
        name: "Asha Patel",
        email: "asha.patel@example.com",
        image: "https://example.com/asha.png",
        emailVerified: true,
        createdAt: new Date("2026-10-25T11:19:40.364Z"),
      },
      session: {
        id: "session-1",
        expiresAt: new Date("2026-11-28T13:19:32.982Z"),
        ipAddress: "203.0.113.7",
        userAgent: "Mozilla/5.0",
        createdAt: new Date("2026-11-21T13:19:32.982Z"),
      },
    }),
  },
};

describe("createUserIdentifier (spec 0006, AC-13)", () => {
  it("puts only the user id on the wide event: no name, email, or session details", async () => {
    const { log, sets } = wideEvent();

    expect(await createUserIdentifier(auth)(log, new Headers(), "/trpc/sites.get")).toBe(true);

    expect(sets).toEqual([
      { userId: "user-1", user: { id: "user-1" } },
      { auth: { resolvedIn: expect.any(Number), identified: true } },
    ]);
  });

  it("skips Better Auth's own routes without looking up a session", async () => {
    const getSession = vi.fn(auth.api.getSession);
    const { log, sets } = wideEvent();

    expect(await createUserIdentifier({ api: { getSession } })(log, new Headers(), "/api/auth/sign-in/email")).toBe(
      false,
    );

    expect(getSession).not.toHaveBeenCalled();
    expect(sets).toEqual([]);
  });

  it("puts no user on the wide event for a request with no session", async () => {
    const anonymous: BetterAuthInstance = { api: { getSession: async () => null } };
    const { log, sets } = wideEvent();

    expect(await createUserIdentifier(anonymous)(log, new Headers(), "/trpc/sites.get")).toBe(false);

    expect(sets).toEqual([{ auth: { resolvedIn: expect.any(Number), identified: false } }]);
  });

  it("puts no user on the wide event when the session lookup fails, and the request goes on", async () => {
    const failing: BetterAuthInstance = {
      api: {
        getSession: async () => {
          throw new Error("session store unreachable");
        },
      },
    };
    const { log, sets } = wideEvent();
    // evlog prints the failure to the console in development; keep the test output clean.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(await createUserIdentifier(failing)(log, new Headers(), "/trpc/sites.get")).toBe(false);

    expect(sets).toEqual([{ auth: { resolvedIn: expect.any(Number), identified: false, error: true } }]);
    warn.mockRestore();
  });
});
