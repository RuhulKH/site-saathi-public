import { denialReasonOf, type DenialReason } from "@site-saathi/api/access/errors";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { QueryClient } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink, TRPCClientError } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { cache } from "react";
import superjson from "superjson";

import { forwardedCookieHeaders } from "./forwarded-headers";
import { getApiBaseUrl } from "./server-url";

type Outputs = inferRouterOutputs<AppRouter>;

export type AccessMe = Outputs["access"]["me"];
export type SiteSummary = Outputs["sites"]["get"];
export type AuditHistoryPage = Outputs["audit"]["history"];

/** A server side call's data, or the access failure the page shows instead. */
export type ServerResult<T> =
  { ok: true; data: T } | { ok: false; code: "UNAUTHORIZED" | "FORBIDDEN" | "NOT_FOUND"; reason: DenialReason | null };

/** tRPC from server components: `SERVER_URL` with the user's cookie, so the server sees their session. */
function serverClient(headers: Record<string, string>) {
  return createTRPCClient<AppRouter>({
    links: [httpBatchLink({ url: `${getApiBaseUrl()}/trpc`, headers, transformer: superjson })],
  });
}

async function call<T>(run: (api: ReturnType<typeof serverClient>) => Promise<T>): Promise<ServerResult<T>> {
  // Read the request first, outside the tRPC client: `headers()` marks the route dynamic by
  // throwing, and inside the client that signal would come back wrapped in a TRPCClientError.
  const headers = await forwardedCookieHeaders();
  try {
    return { ok: true, data: await run(serverClient(headers)) };
  } catch (error) {
    if (!(error instanceof TRPCClientError)) throw error;
    const { code, reason } = (error as TRPCClientError<AppRouter>).data ?? {};
    if (code === "UNAUTHORIZED" || code === "FORBIDDEN" || code === "NOT_FOUND") {
      return { ok: false, code, reason: denialReasonOf(reason) };
    }
    // A malformed id in the URL names no site.
    if (code === "BAD_REQUEST") return { ok: false, code: "NOT_FOUND", reason: null };
    throw error;
  }
}

/** The caller's tenants and sites; one call per request, shared by the layout, pages, and nav. */
export const getAccessMe = cache(() => call((api) => api.access.me.query()));

/** The site in the URL, checked on the server (`site.view`); one call per request. */
export const getSite = cache((siteId: string) => call((api) => api.sites.get.query({ siteId })));

/**
 * Server prefetches for one request (spec 0009, "Server rendering"): a fresh QueryClient and a tRPC
 * options proxy that calls the server with the user's cookie. Its keys are the browser's
 * `trpc.<path>.queryOptions(input)` keys, so `dehydrate` hands the data to the same queries, superjson
 * encoded. `prefetchQuery` never throws: a failed prefetch is left out and the browser fetches it.
 */
export async function serverQueries() {
  const headers = await forwardedCookieHeaders();
  const queryClient = new QueryClient({ defaultOptions: { dehydrate: { serializeData: superjson.serialize } } });
  return { queryClient, trpc: createTRPCOptionsProxy<AppRouter>({ client: serverClient(headers), queryClient }) };
}
