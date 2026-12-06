import { expo } from "@better-auth/expo";
import type { Database } from "@site-saathi/db";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";

export type AuthConfig = {
  NODE_ENV: string;
  BETTER_AUTH_URL: string;
  BETTER_AUTH_SECRET: string;
  CORS_ORIGIN: string;
};

/** The parked native app's origins, trusted only in development. */
const NATIVE_DEV_ORIGINS = ["site-saathi://", "exp://", "http://localhost:8081"];

export function createAuth(env: AuthConfig, database: Database, desktopOrigins: readonly string[] = []) {
  return betterAuth({
    database: prismaAdapter(database, {
      provider: "postgresql",
    }),
    trustedOrigins: [env.CORS_ORIGIN, ...desktopOrigins, ...(env.NODE_ENV === "development" ? NATIVE_DEV_ORIGINS : [])],
    emailAndPassword: { enabled: true },
    user: {
      additionalFields: {
        // Spec 0003: only the setup command sets it; sign up and profile updates never can.
        isSuperAdmin: { type: "boolean", required: false, defaultValue: false, input: false },
      },
    },
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    advanced: {
      // One origin, so Lax is enough. Secure follows the scheme of BETTER_AUTH_URL.
      defaultCookieAttributes: {
        sameSite: "lax",
        httpOnly: true,
      },
      // Caddy is the only trusted proxy and sets X-Forwarded-For.
      ipAddress: {
        ipAddressHeaders: ["x-forwarded-for"],
      },
    },
    plugins: [expo()],
  });
}

export type Session = ReturnType<typeof createAuth>["$Infer"]["Session"];
