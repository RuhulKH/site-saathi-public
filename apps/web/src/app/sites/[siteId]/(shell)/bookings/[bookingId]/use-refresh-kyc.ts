"use client";

import { useQueryClient } from "@tanstack/react-query";

import { useTRPC } from "@/utils/trpc";

import type { KycTarget } from "./kyc-target";

/**
 * Refetches the booking's KYC section and the KYC status in its header (spec 0017, AC-10) after any KYC change. The
 * header reads `bookings.detail`, so refreshing the section alone would leave it stale until a reload. Spec 0018: a
 * registration's buyer refetches the registration, whose KYC basics and masked KYC the Launch screen shows.
 */
export function useRefreshKyc(siteId: string, target: KycTarget) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return async (): Promise<void> => {
    if ("registrationId" in target) {
      const { registrationId } = target;
      await queryClient.invalidateQueries({ queryKey: trpc.registrations.detail.queryKey({ siteId, registrationId }) });
      return;
    }
    const { bookingId } = target;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.kyc.forBooking.queryKey({ siteId, bookingId }) }),
      queryClient.invalidateQueries({ queryKey: trpc.bookings.detail.queryKey({ siteId, bookingId }) }),
    ]);
  };
}
