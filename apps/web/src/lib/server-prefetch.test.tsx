import type { AppRouter } from "@site-saathi/api/routers/index";
import { dehydrate, hydrate } from "@tanstack/react-query";
import { createTRPCClient } from "@trpc/client";
import { renderHook } from "@testing-library/react";
import superjson from "superjson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getQueryClient, TRPCProvider, useTRPC } from "@/utils/trpc";

import { serverQueries } from "./server-api";

vi.mock("./forwarded-headers", () => ({
  forwardedCookieHeaders: async () => ({ cookie: "better-auth.session_token=abc" }),
}));

const SITE = "01a17293-46c8-7292-99f1-495712c09227";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

describe("server prefetch (spec 0009, Server rendering)", () => {
  // covers: AC-20 (the server's data reaches the browser's own queries, so the HTML already draws the map)
  it("hands what it fetched to the browser's own query, dates intact", async () => {
    const at = new Date("2026-11-23T10:00:00.000Z");
    const snapshot = { plots: [{ id: "p1", status: "held", statusVersion: 4 }], at };
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify([{ result: { data: superjson.serialize(snapshot) } }]), {
        headers: { "content-type": "application/json" },
      }),
    );

    const { queryClient, trpc } = await serverQueries();
    await queryClient.prefetchQuery(trpc.plots.statusSnapshot.queryOptions({ siteId: SITE }));
    // What `HydrationBoundary` carries through the page, then hydrates into the browser's client.
    const sent = JSON.parse(JSON.stringify(dehydrate(queryClient))) as ReturnType<typeof dehydrate>;
    const browser = getQueryClient({ loadFailed: "", retry: "" });
    hydrate(browser, sent);

    const { result } = renderHook(() => useTRPC().plots.statusSnapshot.queryOptions({ siteId: SITE }).queryKey, {
      wrapper: ({ children }) => (
        <TRPCProvider trpcClient={createTRPCClient<AppRouter>({ links: [] })} queryClient={browser}>
          {children}
        </TRPCProvider>
      ),
    });
    expect(browser.getQueryData(result.current)).toEqual(snapshot);
  });

  it("leaves a failed prefetch out, so the browser fetches it itself", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));

    const { queryClient, trpc } = await serverQueries();
    await queryClient.prefetchQuery(trpc.maps.published.queryOptions({ siteId: SITE }));

    expect(dehydrate(queryClient).queries).toEqual([]);
  });
});
