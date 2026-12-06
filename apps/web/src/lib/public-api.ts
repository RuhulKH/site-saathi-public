import type { AppRouter } from "@site-saathi/api/routers/index";
import { createTRPCClient, httpBatchLink, TRPCClientError } from "@trpc/client";
import type { inferRouterOutputs } from "@trpc/server";
import { cache } from "react";
import superjson from "superjson";

import { getApiBaseUrl } from "./server-url";

export type PublicLaunch = inferRouterOutputs<AppRouter>["launches"]["publicPage"];

/**
 * tRPC for public pages (spec 0018): `SERVER_URL` with no cookie and no forwarded address, so the server sees nobody
 * and counts nothing against a client. It never calls `headers()` or `cookies()`, which would make a cached route
 * dynamic.
 */
function publicClient() {
  return createTRPCClient<AppRouter>({
    links: [httpBatchLink({ url: `${getApiBaseUrl()}/trpc`, transformer: superjson })],
  });
}

/**
 * A site's public launch page by slug, shared by the page and its metadata (React `cache`): null when the API says
 * not found. Any other failure throws, so a cached page keeps serving its last good copy.
 */
export const getPublicLaunch = cache(async (slug: string): Promise<PublicLaunch | null> => {
  try {
    return await publicClient().launches.publicPage.query({ slug });
  } catch (error) {
    if (error instanceof TRPCClientError && (error as TRPCClientError<AppRouter>).data?.code === "NOT_FOUND") {
      return null;
    }
    throw error;
  }
});

/** The public origin (`APP_URL`) for absolute links in a page's metadata, without a trailing slash. */
export function appUrl(): URL {
  const value = process.env.APP_URL;
  if (!value) throw new Error("APP_URL is not set");
  return new URL(value.endsWith("/") ? value : `${value}/`);
}
