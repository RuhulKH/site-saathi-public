"use client";

import { formatDateTime } from "@site-saathi/i18n/format";
import { isRequestable } from "@site-saathi/api/modules/plots/set-aside-rules";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { HandIcon, HandshakeIcon, InfoIcon, ReceiptIndianRupeeIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { HeldForLine } from "@/components/domain/time-left";
import type { ServerClock } from "@/lib/use-server-now";
import { useId } from "react";

import type { BoardTile } from "./board-filters";

/** The broker's own live allocation on a plot: their row's mode and expiry only, never another broker's. */
export type OwnAllocation = { exclusive: boolean; expiresAt: Date | null };

/** An active hold credited to the broker, with its buyer's name. */
/**
 * A hold credited to the broker, with its deadline (spec 0016, AC-13); `tokenPaid` when staff took a token on it, so
 * only the counter releases it.
 */
export type BrokerHold = { id: string; plotNumber: string; buyerName: string; expiresAt: Date; tokenPaid: boolean };

/**
 * What a broker sees and can do in the plot panel (spec 0015, AC-7, AC-8): on their own plot, "Yours, exclusive" or
 * "Yours, shared (other brokers may sell it too)" with its expiry, and Hold for a buyer while it is Available; on
 * their held plot, who it is held for and Release. Another plot offers no Hold. A set aside plot's Request comes from
 * the sender's actions (spec 0014), allocated or not.
 */
export function useBrokerPlotActions({
  tile,
  allocation,
  hold,
  clock,
  enabled,
  onHold,
  onRelease,
}: {
  tile: BoardTile;
  allocation: OwnAllocation | null;
  hold: BrokerHold | null;
  /** Postgres's clock as the broker's hold list reported it, for the time left. */
  clock: ServerClock | null;
  /** Only for the broker viewer. */
  enabled: boolean;
  /** Opens Hold for a buyer. */
  onHold: () => void;
  onRelease: (hold: { id: string; plotNumber: string }) => void;
}) {
  const t = useTranslations("allocations");
  const tBooking = useTranslations("booking");
  const tHolds = useTranslations("holds");
  if (!enabled) return { content: null, actions: null };

  const statusNote =
    hold || tile.status === "available" || isRequestable(tile.status)
      ? null
      : tile.status === "held"
        ? "panel.heldForAnother"
        : tile.status === "booked"
          ? "panel.booked"
          : "panel.unavailable";

  const content = (
    <>
      {allocation ? (
        <p className="flex items-start gap-2 text-base font-semibold text-heading">
          <HandshakeIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
          <span>
            {t(allocation.exclusive ? "panel.yoursExclusive" : "panel.yoursShared")}
            {allocation.expiresAt ? (
              <>
                {" "}
                <span className="font-normal">{t("panel.until", { when: formatDateTime(allocation.expiresAt) })}</span>
              </>
            ) : null}
          </span>
        </p>
      ) : null}
      {hold ? (
        // Spec 0016, AC-13: who it is held for, and the time left on the server's clock.
        <HeldForLine
          text={tHolds("heldByYouFor", { buyer: hold.buyerName })}
          expiresAt={hold.expiresAt}
          clock={clock}
        />
      ) : null}
      {statusNote ? <p className="text-base text-muted-foreground">{tBooking(statusNote)}</p> : null}
    </>
  );

  const actions = hold?.tokenPaid ? (
    // Spec 0016, AC-7: a token hold is released at the counter, where the token is paid back or left due.
    <p className="flex items-center gap-2 text-base font-medium text-heading">
      <ReceiptIndianRupeeIcon aria-hidden="true" className="size-5 shrink-0" />
      {tBooking("release.tokenPaid")}
    </p>
  ) : hold ? (
    <Button variant="outline" size="lg" onClick={() => onRelease({ id: hold.id, plotNumber: tile.number })}>
      {tBooking("panel.release")}
    </Button>
  ) : allocation && tile.status === "available" ? (
    <Button variant="claim" size="lg" onClick={onHold}>
      <HandIcon data-icon="inline-start" aria-hidden="true" />
      {t("panel.hold")}
    </Button>
  ) : null;

  return { content, actions };
}

/** One of a plot's live brokers, as admins and staff see them (spec 0015, AC-13). */
export type PlotBroker = { brokerId: string; brokerName: string | null; exclusive: boolean; expiresAt: Date | null };

/**
 * The plot panel's Brokers row for builder admins and staff (AC-13): each live broker, exclusive or shared, with any
 * expiry in India time. Nothing for a pool plot.
 */
export function PlotBrokers({ brokers }: { brokers: readonly PlotBroker[] }) {
  const t = useTranslations("allocations");
  const id = useId();
  if (brokers.length === 0) return null;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1">
      <h3 id={id} className="text-sm font-semibold text-heading">
        {t("panel.brokers")}
      </h3>
      <ul className="flex flex-col gap-1 text-base text-heading">
        {brokers.map((broker) => (
          <li key={broker.brokerId}>
            {t(broker.exclusive ? "panel.brokerExclusive" : "panel.brokerShared", {
              name: broker.brokerName ?? t("panel.unknownBroker"),
            })}
            {broker.expiresAt ? (
              <>
                {" "}
                <span className="text-muted-foreground">
                  {t("panel.until", { when: formatDateTime(broker.expiresAt) })}
                </span>
              </>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
