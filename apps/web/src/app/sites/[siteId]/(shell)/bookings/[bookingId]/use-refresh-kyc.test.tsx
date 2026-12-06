import type { AppRouter } from "@site-saathi/api/routers/index";
import { QueryClient, QueryClientProvider, useQuery, type QueryKey } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createTRPCClient } from "@trpc/client";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { fakeApi, type Handler } from "@/test/trpc";
import { TRPCProvider, useTRPC } from "@/utils/trpc";

import { useRefreshKyc } from "./use-refresh-kyc";

const OTHER_BOOKING = "01a17293-46c8-7292-99f1-495712c09699";
const THIS_BOOKING = { siteId: IDS.site, bookingId: IDS.booking };

/** The app's tRPC context over a fake API, on a query client the test can look into. */
function providers(handlers: Record<string, Handler> = {}) {
  const api = fakeApi(handlers);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const trpcClient = createTRPCClient<AppRouter>({ links: [api.link] });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        {children}
      </TRPCProvider>
    </QueryClientProvider>
  );
  return { api, queryClient, wrapper };
}

// covers: AC-10 (the booking header's KYC status reads bookings.detail, the KYC section reads kyc.forBooking).
describe("useRefreshKyc (spec 0017, AC-10)", () => {
  it("marks this booking's KYC and booking detail stale, and leaves other bookings and queries alone", async () => {
    const { queryClient, wrapper } = providers();
    const { result } = renderHook(
      () => ({ refresh: useRefreshKyc(IDS.site, { bookingId: IDS.booking }), trpc: useTRPC() }),
      {
        wrapper,
      },
    );
    const { trpc } = result.current;
    const other = { siteId: IDS.site, bookingId: OTHER_BOOKING };
    const keys: Record<string, QueryKey> = {
      kyc: trpc.kyc.forBooking.queryKey(THIS_BOOKING),
      detail: trpc.bookings.detail.queryKey(THIS_BOOKING),
      otherKyc: trpc.kyc.forBooking.queryKey(other),
      otherDetail: trpc.bookings.detail.queryKey(other),
      notice: trpc.kyc.notice.queryKey({ siteId: IDS.site }),
    };
    for (const key of Object.values(keys)) queryClient.setQueryData(key, {});

    await act(() => result.current.refresh());

    const stale = Object.entries(keys)
      .filter(([, key]) => queryClient.getQueryState(key)?.isInvalidated)
      .map(([name]) => name);
    expect(stale).toEqual(["kyc", "detail"]);
  });

  it("refetches both while the booking screen shows them, and settles once both answers are in", async () => {
    let kycReads = 0;
    let detailReads = 0;
    const { api, queryClient, wrapper } = providers({
      "kyc.forBooking": () => ({ read: ++kycReads }),
      "bookings.detail": () => ({ read: ++detailReads }),
    });
    const { result } = renderHook(
      () => {
        const trpc = useTRPC();
        const kyc = useQuery(trpc.kyc.forBooking.queryOptions(THIS_BOOKING));
        const detail = useQuery(trpc.bookings.detail.queryOptions(THIS_BOOKING));
        return {
          refresh: useRefreshKyc(IDS.site, { bookingId: IDS.booking }),
          trpc,
          loaded: kyc.isSuccess && detail.isSuccess,
        };
      },
      { wrapper },
    );
    await vi.waitFor(() => expect(result.current.loaded).toBe(true));
    const { trpc } = result.current;

    await act(() => result.current.refresh());

    expect(api.inputsOf("kyc.forBooking")).toHaveLength(2);
    expect(api.inputsOf("bookings.detail")).toHaveLength(2);
    expect(queryClient.getQueryData(trpc.kyc.forBooking.queryKey(THIS_BOOKING))).toEqual({ read: 2 });
    expect(queryClient.getQueryData(trpc.bookings.detail.queryKey(THIS_BOOKING))).toEqual({ read: 2 });
  });
});
