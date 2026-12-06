import { denialReasonOf, type DenialReason } from "@site-saathi/api/access/errors";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";

/** A client call the server refused: the site frame swaps the page for the matching view (AC-20). */
export type AccessFailure = { code: "FORBIDDEN" | "NOT_FOUND"; reason: DenialReason | null };

export function accessFailureOf(error: unknown): AccessFailure | null {
  if (!(error instanceof TRPCClientError)) return null;
  const data = (error as TRPCClientError<AppRouter>).data;
  if (data?.code !== "FORBIDDEN" && data?.code !== "NOT_FOUND") return null;
  return { code: data.code, reason: denialReasonOf(data.reason) };
}

/**
 * Refusals a screen words itself, so the frame keeps the page: a broker holding a plot a stale screen still showed as
 * theirs reads "Plot N is not allocated to you." in the dialog (spec 0015, AC-9).
 */
const WORDED_REFUSALS: readonly { path: string; reason: DenialReason }[] = [
  { path: "holds.createForBuyer", reason: "not_owner" },
];

export function isWordedRefusal(path: string, failure: AccessFailure): boolean {
  return WORDED_REFUSALS.some((worded) => worded.path === path && worded.reason === failure.reason);
}

/** A failure and the page it happened on, so it never shows on the next page. */
export type ReportedFailure = AccessFailure & { path: string };

let current: ReportedFailure | null = null;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

/** The latest refused call in this browser tab, for `useSyncExternalStore`. */
export const accessFailures = {
  get: () => current,
  getServer: () => null,
  report(failure: AccessFailure) {
    current = { ...failure, path: typeof window === "undefined" ? "" : window.location.pathname };
    notify();
  },
  clear() {
    if (current === null) return;
    current = null;
    notify();
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

/** Reports every FORBIDDEN or NOT_FOUND answer but the worded ones, then passes the error on unchanged. */
export const accessErrorLink: TRPCLink<AppRouter> = () => {
  return ({ next, op }) =>
    observable((observer) =>
      next(op).subscribe({
        next: (value) => observer.next(value),
        error: (error) => {
          const failure = accessFailureOf(error);
          if (failure && !isWordedRefusal(op.path, failure)) accessFailures.report(failure);
          observer.error(error);
        },
        complete: () => observer.complete(),
      }),
    );
};
