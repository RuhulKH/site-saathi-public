"use client";

import { LIVE_BOOKING_STATUSES } from "@site-saathi/api/modules/bookings/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { Button } from "@site-saathi/ui/components/button";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { useTranslations } from "next-intl";
import { useId } from "react";

import { SalePriceBody } from "@/components/domain/sale-price-body";
import { useTRPC } from "@/utils/trpc";

import type { BoardTile } from "./board-filters";

type BookingRow = inferRouterOutputs<AppRouter>["bookings"]["list"]["bookings"][number];

/** The plot's live booking among the rows the caller may see, or null: none is theirs to see (AC-11). */
export function liveBookingOf<T extends Pick<BookingRow, "status">>(rows: readonly T[]): T | null {
  return rows.find((row) => (LIVE_BOOKING_STATUSES as readonly string[]).includes(row.status)) ?? null;
}

/**
 * The plot panel's Sale price section for a Booked plot (spec 0010, AC-11): the price its live booking
 * was sold at, from the booking's own snapshot, never the list in force. `bookings.list` returns only the
 * bookings the caller may see (a buyer or broker their own) and the discount reason only to callers who
 * see every booking, so a plot booked by someone else shows nothing here. A booking from before price
 * lists shows its total only.
 */
export function PlotSalePrice({ siteId, tile, enabled }: { siteId: string; tile: BoardTile; enabled: boolean }) {
  const t = useTranslations("prices");
  const trpc = useTRPC();
  const titleId = useId();
  const booked = enabled && tile.status === "booked";
  // The same query as the staff panel's View receipt, so one request serves both.
  const bookings = useQuery({
    ...trpc.bookings.list.queryOptions({ siteId, plotId: tile.id, limit: 1 }),
    enabled: booked,
  });
  if (!booked) return null;

  let body: React.ReactNode;
  if (bookings.isPending) {
    body = (
      <>
        <p role="status" className="sr-only">
          {t("sale.loading")}
        </p>
        <Skeleton className="h-24 rounded-lg" />
      </>
    );
  } else if (bookings.isError) {
    body = (
      <p className="flex flex-wrap items-center gap-x-3 gap-y-2 text-base text-muted-foreground">
        {t("sale.failed")}
        <Button variant="outline" size="sm" onClick={() => void bookings.refetch()}>
          {t("sale.retry")}
        </Button>
      </p>
    );
  } else {
    const sale = liveBookingOf(bookings.data.bookings);
    if (!sale) return null;
    body = <SalePriceBody sale={sale} />;
  }

  return (
    <section aria-labelledby={titleId} className="mt-5 flex flex-col gap-1">
      <h3 id={titleId} className="text-base font-semibold text-heading">
        {t("sale.title")}
      </h3>
      {body}
    </section>
  );
}
