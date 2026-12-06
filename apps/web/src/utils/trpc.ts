import type { AppRouter } from "@site-saathi/api/routers/index";
import { environmentManager, QueryCache, QueryClient } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import { createTRPCContext } from "@trpc/tanstack-react-query";
import { toast } from "@site-saathi/ui/components/sonner";
import superjson from "superjson";

import { accessErrorLink, accessFailureOf } from "@/lib/access-errors";
import { getApiBaseUrl } from "@/lib/server-url";

export const { TRPCProvider, useTRPC, useTRPCClient } = createTRPCContext<AppRouter>();

/** Text for the query error toast, from messages (the client is built outside React). */
export type QueryErrorLabels = { loadFailed: string; retry: string };

const MAX_RETRIES = 3;

function makeQueryClient(labels: QueryErrorLabels) {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // A refusal will not change on retry; the site frame shows it at once.
        retry: (failureCount, error) => accessFailureOf(error) === null && failureCount < MAX_RETRIES,
      },
      // Plots prefetches on the server (spec 0009); superjson carries dates and bigints through the page.
      hydrate: { deserializeData: superjson.deserialize },
    },
    queryCache: new QueryCache({
      onError: (error, query) => {
        if (accessFailureOf(error)) return;
        toast.error(labels.loadFailed, {
          action: {
            label: labels.retry,
            onClick: () => {
              query.invalidate();
            },
          },
        });
      },
    }),
  });
}

let browserQueryClient: QueryClient | undefined;

export function getQueryClient(labels: QueryErrorLabels) {
  if (environmentManager.isServer()) {
    return makeQueryClient(labels);
  }

  browserQueryClient ??= makeQueryClient(labels);
  return browserQueryClient;
}

export function makeTRPCClient() {
  return createTRPCClient<AppRouter>({
    links: [
      accessErrorLink,
      httpBatchLink({
        url: `${getApiBaseUrl()}/trpc`,
        transformer: superjson,
      }),
    ],
  });
}
