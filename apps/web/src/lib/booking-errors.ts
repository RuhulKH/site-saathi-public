import { BOOKING_ERROR_REASONS, type BookingErrorReason } from "@site-saathi/api/modules/bookings/errors";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { TRPCClientError } from "@trpc/client";

/**
 * The stable reason of a refused hold or booking call (spec 0005's BookingError), or null for any
 * other failure (a network error, a bug), which the screen offers to retry instead.
 */
export function bookingErrorOf(error: unknown): BookingErrorReason | null {
  if (!(error instanceof TRPCClientError)) return null;
  const reason: unknown = (error as TRPCClientError<AppRouter>).data?.reason;
  return (BOOKING_ERROR_REASONS as readonly unknown[]).includes(reason) ? (reason as BookingErrorReason) : null;
}
