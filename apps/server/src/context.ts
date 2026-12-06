import type { Context as ApiContext } from "@site-saathi/api/context";
import type { Context as HonoContext } from "hono";

import { requestIdOf } from "./request-id";
import { accessResolver, auth, fileStore, jobs, kycKeys, siteLive } from "./services";
import type { AppEnv } from "./types";
import { ENV } from "./env.server";

/** The client address Caddy put first in `X-Forwarded-For` (spec 0018, AC-18), or null when the header is absent. */
export function firstForwardedFor(header: string | undefined): string | null {
  const first = header?.split(",")[0]?.trim();
  return first ? first.slice(0, 64) : null;
}

export type CreateContextOptions = {
  context: HonoContext<AppEnv>;
};

export async function createContext({ context }: CreateContextOptions): Promise<ApiContext> {
  const session = await auth.api.getSession({
    headers: context.req.raw.headers,
  });
  const log = context.get("log");
  return {
    session,
    resolver: accessResolver,
    log,
    requestId: requestIdOf(log),
    live: siteLive,
    jobs,
    kyc: kycKeys,
    fileStore,
    forwardedFor: firstForwardedFor(context.req.header("x-forwarded-for")),
    selfRegistration: ENV.SELF_REGISTRATION === "on",
  };
}

export type Context = Awaited<ReturnType<typeof createContext>>;
