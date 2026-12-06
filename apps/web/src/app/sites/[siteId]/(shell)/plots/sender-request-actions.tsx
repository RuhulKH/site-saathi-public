"use client";

import { isRequestable } from "@site-saathi/api/modules/plots/set-aside-rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { Button } from "@site-saathi/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { SendIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId } from "react";

import { CLOSE_REASON_MESSAGE_KEYS } from "@/i18n/request-keys";
import { useTRPC } from "@/utils/trpc";

import type { BoardTile } from "./board-filters";
import { useWithdraw } from "./use-withdraw";

type SentRequest = inferRouterOutputs<AppRouter>["requests"]["list"]["requests"][number];

/** How many of a sender's decided requests on one plot the panel lists. */
const DECIDED_SHOWN = 5;

/** A sent request's status in words: open, or how it ended (AC-12). */
function SentStatus({ request }: { request: SentRequest }) {
  const t = useTranslations("plots");
  const tRequests = useTranslations("requests");
  if (request.status === "open") return <>{tRequests("status.open")}</>;
  if (request.status === "approved") return <>{t("request.approvedFor", { name: request.buyer.name })}</>;
  if (request.status === "withdrawn") return <>{tRequests("status.withdrawn")}</>;
  if (request.closeReason) return <>{tRequests(CLOSE_REASON_MESSAGE_KEYS[request.closeReason])}</>;
  return <>{tRequests("outcome.rejectedWith", { reason: request.decisionNote ?? "" })}</>;
}

/**
 * What a site staff member or broker sees and can do about requests in the plot panel (spec 0014, AC-6, AC-13): each
 * request they sent on this plot, with the buyer and how it stands, Withdraw while it is open, and Request this plot
 * (Request for another buyer once they have sent one) while the plot is Reserved or Owner share.
 */
export function useSenderRequestActions({
  siteId,
  tile,
  enabled,
  onRequest,
}: {
  siteId: string;
  tile: BoardTile;
  /** Staff and brokers, who send requests for buyers (`booking.book_reserved` mode `request`). */
  enabled: boolean;
  /** Opens the request dialog with the buyer fields. */
  onRequest: () => void;
}) {
  const t = useTranslations("plots");
  const trpc = useTRPC();
  const titleId = useId();
  const requestable = isRequestable(tile.status);
  // A Held plot may be held from one of their requests: its approval still shows.
  const reads = enabled && (requestable || tile.status === "held");
  const open = useQuery({
    ...trpc.requests.list.queryOptions({ siteId, plotId: tile.id, view: "open", sentByMe: true }),
    enabled: reads,
  });
  const decided = useQuery({
    ...trpc.requests.list.queryOptions({
      siteId,
      plotId: tile.id,
      view: "decided",
      sentByMe: true,
      limit: DECIDED_SHOWN,
    }),
    enabled: reads,
  });
  const withdraw = useWithdraw(siteId);
  if (!enabled) return { content: null, actions: null };

  const sent = [...(open.data?.requests ?? []), ...(decided.data?.requests ?? [])];
  const content =
    sent.length > 0 ? (
      <section aria-labelledby={titleId} className="flex flex-col gap-2">
        <h3 id={titleId} className="text-base font-semibold text-heading">
          {t("request.sentFor")}
        </h3>
        <ul className="flex flex-col divide-y rounded-lg border">
          {sent.map((request) => (
            <li key={request.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-semibold text-heading">{request.buyer.name}</span>
                <span className="text-sm text-muted-foreground">
                  <SentStatus request={request} />
                </span>
              </span>
              {request.status === "open" ? (
                <Button
                  variant="outline"
                  aria-label={t("request.withdrawLabel", { name: request.buyer.name })}
                  loading={withdraw.pendingId === request.id}
                  onClick={() => withdraw.run(request.id)}
                >
                  {t("request.withdraw")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
    ) : null;

  const actions = requestable ? (
    <Button variant="claim" size="lg" onClick={onRequest}>
      <SendIcon data-icon="inline-start" aria-hidden="true" />
      {sent.length > 0 ? t("request.forAnother") : t("request.action")}
    </Button>
  ) : null;

  return { content, actions };
}
