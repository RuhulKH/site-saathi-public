"use client";

import { buttonVariants } from "@site-saathi/ui/components/button";
import { Button } from "@site-saathi/ui/components/button";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { BookmarkIcon, HandIcon, ReceiptIndianRupeeIcon, ReceiptTextIcon, StoreIcon } from "lucide-react";
import type { Route } from "next";
import { useTranslations } from "next-intl";

import { HeldSummary } from "./held-summary";
import Link from "next/link";

import { DateTimeText } from "@/components/domain/date-time-text";
import type { ReleasableHold } from "@/components/domain/release-hold-dialog";
import { RESERVED_REASON_MESSAGE_KEYS } from "@/i18n/request-keys";
import { useTRPC } from "@/utils/trpc";

import type { BoardTile } from "./board-filters";
import type { SetAsideDetail } from "./set-aside-dialog";

/** The statuses a builder admin sets a plot aside as (spec 0014, AC-1). */
const SET_ASIDE: ReadonlySet<string> = new Set(["reserved", "owner_share", "not_for_sale"]);

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-base font-semibold text-heading">{children}</dd>
    </div>
  );
}

/**
 * Why a set aside plot is set aside (spec 0014, AC-2, AC-5): the reason, the owner, and the note, from
 * `plots.setAsideDetails`, for the roles that may see them (`plot.view_set_aside`).
 */
export function useSetAsideDetail(siteId: string, tile: BoardTile, enabled: boolean) {
  const trpc = useTRPC();
  const details = useQuery({
    ...trpc.plots.setAsideDetails.queryOptions({ siteId, plotIds: [tile.id] }),
    enabled: enabled && SET_ASIDE.has(tile.status),
  });
  return { detail: details.data?.plots[0] ?? null, pending: details.isPending };
}

/** The set aside facts in the plot panel, or a quiet skeleton while they load. */
export function SetAsideFacts({ detail, pending }: { detail: SetAsideDetail | null; pending: boolean }) {
  const t = useTranslations("booking");
  const tPlots = useTranslations("plots");
  if (pending) {
    return (
      <div className="flex flex-col gap-2">
        <p role="status" className="sr-only">
          {tPlots("setAside.details.loading")}
        </p>
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-5 w-56" />
      </div>
    );
  }
  if (!detail) return null;
  return (
    <dl aria-label={tPlots("setAside.details.label")} className="grid gap-3 rounded-lg border px-3 py-3">
      {detail.reason ? (
        <Fact label={tPlots("setAside.details.reason")}>{tPlots(RESERVED_REASON_MESSAGE_KEYS[detail.reason])}</Fact>
      ) : null}
      {detail.owner ? (
        <Fact label={tPlots("setAside.details.owner")}>{detail.owner.name ?? t("panel.notSet")}</Fact>
      ) : null}
      <Fact label={tPlots("setAside.details.note")}>
        {detail.note ? (
          <span className="font-normal break-words whitespace-pre-line">{detail.note}</span>
        ) : (
          <span className="font-normal text-muted-foreground">{tPlots("setAside.details.noNote")}</span>
        )}
      </Fact>
    </dl>
  );
}

/**
 * What staff and builder admins see and can do in the plot panel (spec 0005, AC-17): on Available,
 * Hold for a buyer and Book now (both open Walk in at the counter with the plot chosen); on Held,
 * the buyer and since when, Open at counter, and Release; on Booked, View receipt. Spec 0014: a builder admin
 * also sets an Available plot aside, and on a set aside plot sees why, with Change and Make available.
 */
export function useStaffPlotActions({
  siteId,
  tile,
  enabled,
  onRelease,
  canSetAside,
  onSetAside,
  onMakeAvailable,
}: {
  siteId: string;
  tile: BoardTile;
  /**
   * Only for staff: these lists need `hold.view` and `booking.view`, and a refused read would swap
   * the whole frame for the forbidden view (an accountant has no `hold.view`).
   */
  enabled: boolean;
  onRelease: (hold: ReleasableHold) => void;
  /** `plot.reserve` holders (builder admins): Set aside, Change, and Make available (spec 0014, AC-1, AC-2). */
  canSetAside: boolean;
  /** Opens the Set aside dialog, prefilled with the plot's details when it is already set aside. */
  onSetAside: (current: SetAsideDetail | null) => void;
  /** Opens Make available, with the open requests it will close (AC-4). */
  onMakeAvailable: (openRequests: number) => void;
}) {
  const tPlots = useTranslations("plots");
  const t = useTranslations("booking");
  const trpc = useTRPC();
  const held = useQuery({
    ...trpc.holds.listActive.queryOptions({ siteId, plotId: tile.id }),
    enabled: enabled && tile.status === "held",
  });
  const booked = useQuery({
    ...trpc.bookings.list.queryOptions({ siteId, plotId: tile.id, limit: 1 }),
    enabled: enabled && tile.status === "booked",
  });
  const setAside = SET_ASIDE.has(tile.status);
  const details = useSetAsideDetail(siteId, tile, enabled);
  const counter = (query: string) => `/sites/${siteId}/counter?${query}` as Route;

  if (tile.status === "available") {
    return {
      content: null,
      actions: (
        <>
          {canSetAside ? (
            <Button variant="outline" size="lg" onClick={() => onSetAside(null)}>
              <BookmarkIcon data-icon="inline-start" aria-hidden="true" />
              {tPlots("setAside.action")}
            </Button>
          ) : null}
          <Link href={counter(`plot=${tile.id}`)} className={buttonVariants({ variant: "outline", size: "lg" })}>
            <HandIcon data-icon="inline-start" aria-hidden="true" />
            {t("panel.holdForBuyer")}
          </Link>
          <Link href={counter(`plot=${tile.id}`)} className={buttonVariants({ variant: "claim", size: "lg" })}>
            {t("panel.bookNow")}
          </Link>
        </>
      ),
    };
  }

  if (tile.status === "held") {
    const hold = held.data?.holds[0];
    return {
      content: held.isPending ? (
        <div className="flex flex-col gap-2">
          <p role="status" className="sr-only">
            {t("panel.loadingHold")}
          </p>
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-5 w-56" />
        </div>
      ) : hold ? (
        <div className="flex flex-col gap-3">
          <HeldSummary hold={hold} clock={held.data ? { now: held.data.now, receivedAt: held.dataUpdatedAt } : null} />
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg border px-3 py-3">
            <Fact label={t("panel.buyer")}>{hold.customer.name}</Fact>
            <Fact label={t("panel.heldSince")}>
              <DateTimeText value={hold.createdAt} />
            </Fact>
            <Fact label={t("panel.heldBy")}>
              {hold.heldByCustomer ? t("panel.heldByBuyer") : (hold.heldBy.name ?? t("panel.notSet"))}
            </Fact>
          </dl>
        </div>
      ) : (
        <p className="text-base text-muted-foreground">{t("panel.noHold")}</p>
      ),
      actions: hold ? (
        <>
          {hold.token ? (
            // Spec 0016, AC-7: a token hold is released at the counter, where the token is paid back or left due.
            <p className="flex items-center gap-2 text-base font-medium text-heading">
              <ReceiptIndianRupeeIcon aria-hidden="true" className="size-5 shrink-0" />
              {t("release.tokenPaid")}
            </p>
          ) : (
            <Button
              variant="outline"
              size="lg"
              onClick={() => onRelease({ id: hold.id, plotNumber: tile.number, restoreStatus: hold.restoreStatus })}
            >
              {t("panel.release")}
            </Button>
          )}
          <Link href={counter(`hold=${hold.id}`)} className={buttonVariants({ size: "lg" })}>
            <StoreIcon data-icon="inline-start" aria-hidden="true" />
            {t("panel.openAtCounter")}
          </Link>
        </>
      ) : null,
    };
  }

  if (tile.status === "booked") {
    const paymentId = booked.data?.bookings[0]?.bookingAmount?.paymentId;
    return {
      content: null,
      actions: paymentId ? (
        <Link
          href={`/sites/${siteId}/receipts/${paymentId}` as Route}
          className={buttonVariants({ variant: "outline", size: "lg" })}
        >
          <ReceiptTextIcon data-icon="inline-start" aria-hidden="true" />
          {t("panel.viewReceipt")}
        </Link>
      ) : null,
    };
  }

  if (setAside) {
    const { detail } = details;
    return {
      content: <SetAsideFacts detail={detail} pending={details.pending} />,
      actions:
        canSetAside && detail ? (
          <>
            <Button variant="outline" size="lg" onClick={() => onSetAside(detail)}>
              {tPlots("setAside.change")}
            </Button>
            <Button variant="outline" size="lg" onClick={() => onMakeAvailable(detail.openRequests)}>
              {tPlots("setAside.makeAvailable")}
            </Button>
            {/* Spec 0014, AC-15: an admin skips the request on Reserved and Owner share (never Not for sale). */}
            {tile.status === "reserved" || tile.status === "owner_share" ? (
              <>
                <Link href={counter(`plot=${tile.id}`)} className={buttonVariants({ variant: "outline", size: "lg" })}>
                  <HandIcon data-icon="inline-start" aria-hidden="true" />
                  {t("panel.holdForBuyer")}
                </Link>
                <Link href={counter(`plot=${tile.id}`)} className={buttonVariants({ variant: "claim", size: "lg" })}>
                  {t("panel.bookNow")}
                </Link>
              </>
            ) : null}
          </>
        ) : null,
    };
  }

  return { content: null, actions: null };
}
