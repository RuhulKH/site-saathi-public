"use client";

import { toast } from "@site-saathi/ui/components/sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { BOOKING_ERROR_MESSAGE_KEYS } from "@/i18n/booking-keys";
import { bookingErrorOf } from "@/lib/booking-errors";
import { useTRPC } from "@/utils/trpc";

/**
 * Withdraw (spec 0014, AC-13): one request, by whoever sent it or the customer it is for. The outcome reads as a toast;
 * the panel's request lists read again either way. `pendingId` is the request being withdrawn now.
 */
export function useWithdraw(siteId: string) {
  const t = useTranslations("plots");
  const tBooking = useTranslations("booking");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const withdraw = useMutation(trpc.requests.withdraw.mutationOptions());

  const run = (requestId: string) =>
    withdraw.mutate(
      { siteId, requestId },
      {
        onSettled: () => void queryClient.invalidateQueries({ queryKey: trpc.requests.list.pathKey() }),
        onSuccess: (result) => {
          if (result.outcome === "withdrawn") toast.success(t("request.withdrawn"));
          else toast(t("request.notOpen"));
        },
        onError: (error) => {
          const reason = bookingErrorOf(error);
          toast.error(reason ? tBooking(BOOKING_ERROR_MESSAGE_KEYS[reason]) : t("request.failed"));
        },
      },
    );

  return { run, pendingId: withdraw.isPending ? (withdraw.variables?.requestId ?? null) : null };
}
