// Tests packages/auth/src/index.ts (the isSuperAdmin field, spec 0003 AC-11). It lives here because
// the db-postgres Vitest project runs packages/db and packages/api tests; packages/api already
// depends on @site-saathi/auth. Requests go through auth.handler, the same entry the server mounts.
import { randomUUID } from "node:crypto";

import { createAuth } from "@site-saathi/auth";
import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, describe, expect, it } from "vitest";

const config = {
  NODE_ENV: "test",
  BETTER_AUTH_URL: "http://localhost:3000",
  BETTER_AUTH_SECRET: "test-secret-that-is-at-least-32-characters-long",
  CORS_ORIGIN: "http://localhost:3001",
};

const db = createTestClient({ poolMax: 4 });
const auth = createAuth(config, db);
// Stands in for the setup command, which writes in its own audited transaction.
const fixtures = createFixtureClient({ poolMax: 2 });

afterAll(async () => {
  await Promise.all([db.$disconnect(), fixtures.$disconnect()]);
});

function post(path: string, body: unknown, cookie?: string) {
  return auth.handler(
    new Request(`${config.BETTER_AUTH_URL}/api/auth${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: config.CORS_ORIGIN,
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    }),
  );
}

/** Signs up a fresh account (trying to grant itself super admin) and returns its session cookie. */
async function signUp() {
  const email = `user-${randomUUID()}@example.test`;
  const response = await post("/sign-up/email", {
    name: "New User",
    email,
    password: "a-long-enough-password",
    isSuperAdmin: true,
  });
  const cookie = response.headers
    .getSetCookie()
    .map((header) => header.split(";")[0])
    .join("; ");
  return { response, email, cookie };
}

const storedFlag = async (email: string) =>
  (await db.user.findUniqueOrThrow({ where: { email }, select: { isSuperAdmin: true } })).isSuperAdmin;

describe("isSuperAdmin on the user (AC-11)", () => {
  it("ignores isSuperAdmin sent with a public sign up", async () => {
    const { response, email } = await signUp();
    expect(response.status).toBe(200);
    expect(((await response.json()) as { user: { isSuperAdmin: boolean } }).user.isSuperAdmin).toBe(false);
    expect(await storedFlag(email)).toBe(false);
  });

  it("refuses isSuperAdmin in a profile update", async () => {
    const { email, cookie } = await signUp();
    const response = await post("/update-user", { isSuperAdmin: true }, cookie);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "FIELD_NOT_ALLOWED" });
    expect(await storedFlag(email)).toBe(false);
  });

  it("still lets a signed in user update their own name", async () => {
    const { email, cookie } = await signUp();
    const response = await post("/update-user", { name: "Renamed" }, cookie);
    expect(response.status).toBe(200);
    expect((await db.user.findUniqueOrThrow({ where: { email } })).name).toBe("Renamed");
  });

  it("shows the flag set by the setup command on the session user", async () => {
    const { email, cookie } = await signUp();
    await fixtures.user.update({ where: { email }, data: { isSuperAdmin: true } });
    const response = await auth.handler(
      new Request(`${config.BETTER_AUTH_URL}/api/auth/get-session`, {
        headers: { cookie, origin: config.CORS_ORIGIN },
      }),
    );
    expect(((await response.json()) as { user: { isSuperAdmin: boolean } }).user.isSuperAdmin).toBe(true);
  });
});
