import { MAP_ERROR_REASONS, type MapErrorDetail, type MapErrorReason } from "@site-saathi/api/modules/maps/errors";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { TRPCClientError } from "@trpc/client";

export type MapRefusal = { reason: MapErrorReason; detail: MapErrorDetail | null };

/**
 * The stable reason (and the values its message names) of a refused site or map call (spec 0007's
 * MapError), or null for any other failure (a network error, a bug), which the screen offers to retry.
 */
export function mapErrorOf(error: unknown): MapRefusal | null {
  if (!(error instanceof TRPCClientError)) return null;
  // The server answers a request body over its `/trpc` limit with 413 before tRPC reads it.
  const status = (error.meta as { response?: { status?: number } } | undefined)?.response?.status;
  if (status === 413) return { reason: "doc_too_large", detail: null };
  const data = (error as TRPCClientError<AppRouter>).data as { reason?: unknown; detail?: unknown } | undefined;
  if (!(MAP_ERROR_REASONS as readonly unknown[]).includes(data?.reason)) return null;
  return { reason: data!.reason as MapErrorReason, detail: (data?.detail ?? null) as MapErrorDetail | null };
}

/** Whether a setup write was refused because the site is Closed (spec 0012, AC-14). */
export function isSiteClosed(error: unknown): boolean {
  return mapErrorOf(error)?.reason === "site_closed";
}
