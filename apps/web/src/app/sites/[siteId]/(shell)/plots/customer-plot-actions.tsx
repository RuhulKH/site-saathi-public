"use client";

import { selectionOpensAt } from "@site-saathi/api/modules/launches/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatDateTime } from "@site-saathi/i18n/format";
import { Alert, AlertDescription, AlertTitle } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { toast } from "@site-saathi/ui/components/sonner";
import { isRequestable } from "@site-saathi/api/modules/plots/set-aside-rules";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import {
  CalendarClockIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  HandIcon,
  InfoIcon,
  ReceiptIndianRupeeIcon,
  SendIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { DateTimeText } from "@/components/domain/date-time-text";
import { LiveAlert } from "@/components/domain/live-alert";
import { BOOKING_ERROR_MESSAGE_KEYS } from "@/i18n/booking-keys";
import { CLOSE_REASON_MESSAGE_KEYS } from "@/i18n/request-keys";
import { bookingErrorOf } from "@/lib/booking-errors";
import { useServerNow, type ServerClock } from "@/lib/use-server-now";
import { useTRPC } from "@/utils/trpc";

import type { BoardTile } from "./board-filters";
import { useWithdraw } from "./use-withdraw";

type ClaimResult = inferRouterOutputs<AppRouter>["holds"]["claim"];
type OwnRequest = inferRouterOutputs<AppRouter>["requests"]["list"]["requests"][number];

/**
 * The customer's latest request on one plot (spec 0014, AC-6): the open one, else the last decided one. Read only
 * while the plot is Reserved or Owner share, or held for them (the approval's outcome).
 */
function useOwnRequest(siteId: string, plotId: string, enabled: boolean) {
  const trpc = useTRPC();
  const open = useQuery({
    ...trpc.requests.list.queryOptions({ siteId, plotId, view: "open", limit: 1 }),
    enabled,
  });
  const noneOpen = open.data?.requests.length === 0;
  const decided = useQuery({
    ...trpc.requests.list.queryOptions({ siteId, plotId, view: "decided", limit: 1 }),
    enabled: enabled && noneOpen,
  });
  const latest: OwnRequest | null = open.data?.requests[0] ?? decided.data?.requests[0] ?? null;
  return { latest, pending: enabled && (open.isPending || (noneOpen && decided.isPending)) };
}

/** The request's outcome in words, or null while it is open. */
function RequestOutcome({ request, plotNumber }: { request: OwnRequest; plotNumber: string }) {
  const t = useTranslations("plots");
  const tRequests = useTranslations("requests");
  if (request.status === "open") {
    return (
      <p className="flex flex-wrap items-center gap-x-2 text-base text-heading">
        <span className="font-semibold">{t("request.sent")}</span>
        <DateTimeText value={request.createdAt} />
      </p>
    );
  }
  if (request.status === "approved") {
    return (
      <Alert variant="success">
        <CircleCheckIcon aria-hidden="true" />
        <AlertDescription>{t("request.approved", { number: plotNumber })}</AlertDescription>
      </Alert>
    );
  }
  if (request.status === "withdrawn") return <p className="text-base text-heading">{tRequests("status.withdrawn")}</p>;
  return (
    <p className="text-base text-heading">
      {request.closeReason
        ? tRequests(CLOSE_REASON_MESSAGE_KEYS[request.closeReason])
        : tRequests("outcome.rejectedWith", { reason: request.decisionNote ?? "" })}
    </p>
  );
}

/**
 * What a customer sees and can do in the plot panel (spec 0005, AC-1, AC-2, AC-17): hold an
 * Available plot, see that it is held for them, or why the claim failed; release their own hold.
 * Spec 0014, AC-6: request a Reserved or Owner share plot, and see their latest request on it.
 * Remount it per plot (a `key`), so one plot's result never shows on another.
 */
/**
 * When selection opens on the site's published launch (spec 0018, AC-16), or null when no launch gates claims. Reads
 * only `registrations.mine`'s `selectionGate`, which names the launch `holds.claim` gates on, never `mine.launch`,
 * which follows the customer's own registration (perhaps an older, cancelled launch).
 */
function selectionGateOf(mine: { selectionGate: { startsAt: Date } | null }): Date | null {
  return mine.selectionGate ? selectionOpensAt(mine.selectionGate.startsAt) : null;
}

export function useCustomerPlotActions({
  siteId,
  tile,
  ownHoldId,
  ownHoldTokenPaid = false,
  onRelease,
  enabled,
  onRequest,
  clock,
}: {
  siteId: string;
  tile: BoardTile;
  /** The customer's own active hold on this plot, if any. */
  ownHoldId: string | null;
  /** Spec 0016, AC-7: staff took a token on it, so only the counter releases it. */
  ownHoldTokenPaid?: boolean;
  onRelease: (hold: { id: string; plotNumber: string }) => void;
  /** Only for customers: the request reads need `request.view`. */
  enabled: boolean;
  /** Opens the Request this plot dialog (AC-6). */
  onRequest: () => void;
  /** Postgres's clock as the customer's own hold list reported it, for the selection gate. */
  clock: ServerClock | null;
}) {
  const t = useTranslations("booking");
  const tPlots = useTranslations("plots");
  const requestable = isRequestable(tile.status);
  const own = useOwnRequest(siteId, tile.id, enabled && (requestable || ownHoldId !== null));
  const withdraw = useWithdraw(siteId);
  const openRequest = own.latest?.status === "open";
  // An approval reads as "held for you" only while it is: after the hold ends the plot can be requested again.
  const shown = own.latest && (own.latest.status !== "approved" || ownHoldId) ? own.latest : null;
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [result, setResult] = useState<ClaimResult | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const claim = useMutation(trpc.holds.claim.mutationOptions());
  // Spec 0018, AC-16: before the site's launch opens selection, a customer waits; the server refuses a claim too. The
  // gate lifts by the server's clock, never this device's: until the hold list's clock and `registrations.mine` have
  // both loaded (or while `mine`'s last read failed), Hold shows and the server's refusal decides.
  const tl = useTranslations("launch");
  const mine = useQuery({ ...trpc.registrations.mine.queryOptions({ siteId }), enabled });
  const now = useServerNow(clock);
  const opens = clock && mine.isSuccess ? selectionGateOf(mine.data) : null;
  const gated = opens !== null && now.getTime() < opens.getTime();

  const hold = () => {
    setFailure(null);
    claim.mutate(
      { siteId, plotId: tile.id },
      {
        onSuccess: (next) => {
          setResult(next);
          // The plot event follows within a second; these make the change show at once.
          void queryClient.invalidateQueries({ queryKey: trpc.holds.listActive.pathKey() });
          void queryClient.invalidateQueries({ queryKey: trpc.plots.statusSnapshot.queryKey({ siteId }) });
          // Spec 0018, AC-16: the board's gate missed a launch the server gates on, so it reads the gate again.
          if (next.outcome === "launch_not_open") {
            void queryClient.invalidateQueries({ queryKey: trpc.registrations.mine.queryKey({ siteId }) });
          }
        },
        onError: (error) => {
          const reason = bookingErrorOf(error);
          if (reason) {
            setFailure(t(BOOKING_ERROR_MESSAGE_KEYS[reason]));
            return;
          }
          toast.error(t("errors.failed"), { action: { label: t("errors.retry"), onClick: hold } });
        },
      },
    );
  };

  const content = (
    <>
      {result?.outcome === "held" ? (
        <Alert variant="success" role="status">
          <CircleCheckIcon aria-hidden="true" />
          <AlertTitle>{t("panel.heldForYouTitle", { number: result.hold.plotNumber })}</AlertTitle>
          <AlertDescription>{t("panel.heldForYouDetail")}</AlertDescription>
        </Alert>
      ) : null}
      {result?.outcome === "launch_not_open" ? (
        <Alert variant="info" role="status">
          <InfoIcon aria-hidden="true" />
          <AlertDescription>
            {tl("board.selectionOpens", { when: formatDateTime(selectionOpensAt(result.startsAt)) })}
          </AlertDescription>
        </Alert>
      ) : null}
      {result && result.outcome !== "held" && result.outcome !== "launch_not_open" ? (
        <LiveAlert
          announce
          reason={result.outcome}
          plotNumber={result.outcome === "hold_limit" ? result.heldPlotNumber : result.plotNumber}
        />
      ) : null}
      {failure ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}
      {own.pending ? (
        <div className="flex flex-col gap-2">
          <p role="status" className="sr-only">
            {tPlots("request.loading")}
          </p>
          <Skeleton className="h-5 w-48" />
        </div>
      ) : shown ? (
        <section aria-label={tPlots("request.label")} className="flex flex-col gap-2">
          <RequestOutcome request={shown} plotNumber={tile.number} />
        </section>
      ) : requestable ? (
        <p className="text-base text-muted-foreground">{tPlots("request.setAside")}</p>
      ) : null}
      {!result && !ownHoldId && tile.status !== "available" && !requestable ? (
        <p className="text-base text-muted-foreground">
          {t(
            tile.status === "held"
              ? "panel.heldForAnother"
              : tile.status === "booked"
                ? "panel.booked"
                : "panel.unavailable",
          )}
        </p>
      ) : null}
    </>
  );

  const actions =
    own.latest && openRequest ? (
      <Button
        variant="outline"
        size="lg"
        aria-label={tPlots("request.withdrawOwnLabel", { number: tile.number })}
        loading={withdraw.pendingId === own.latest.id}
        onClick={() => {
          if (own.latest) withdraw.run(own.latest.id);
        }}
      >
        {tPlots("request.withdraw")}
      </Button>
    ) : ownHoldId && ownHoldTokenPaid ? (
      <p className="flex items-center gap-2 text-base font-medium text-heading">
        <ReceiptIndianRupeeIcon aria-hidden="true" className="size-5 shrink-0" />
        {t("release.tokenPaid")}
      </p>
    ) : ownHoldId ? (
      <Button variant="outline" size="lg" onClick={() => onRelease({ id: ownHoldId, plotNumber: tile.number })}>
        {t("panel.release")}
      </Button>
    ) : requestable && !openRequest && !own.pending ? (
      <Button variant="claim" size="lg" onClick={onRequest}>
        <SendIcon data-icon="inline-start" aria-hidden="true" />
        {own.latest ? tPlots("request.again") : tPlots("request.action")}
      </Button>
    ) : tile.status === "available" && gated && opens ? (
      <p className="flex items-center gap-2 text-base font-medium text-heading">
        <CalendarClockIcon aria-hidden="true" className="size-5 shrink-0" />
        {tl("board.selectionOpens", { when: formatDateTime(opens) })}
      </p>
    ) : tile.status === "available" && result?.outcome !== "held" && result?.outcome !== "launch_not_open" ? (
      <Button variant="claim" size="lg" loading={claim.isPending} onClick={hold}>
        {claim.isPending ? (
          t("panel.holding")
        ) : (
          <>
            <HandIcon data-icon="inline-start" aria-hidden="true" />
            {t("panel.hold")}
          </>
        )}
      </Button>
    ) : null;

  return { content, actions };
}
