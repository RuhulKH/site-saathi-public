"use client";

import { formatPhone } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import { DataTable, dataTableColumns } from "@site-saathi/ui/components/data-table";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@site-saathi/ui/components/empty";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { useInfiniteQuery } from "@tanstack/react-query";
import { CircleAlertIcon, FileTextIcon, HistoryIcon, InboxIcon, StoreIcon } from "lucide-react";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useMemo } from "react";

import { CountTile } from "@/components/domain/count-tile";
import { DateTimeText } from "@/components/domain/date-time-text";
import { MoneyText } from "@/components/domain/money-text";
import { StatusBadge } from "@/components/domain/status-badge";
import { useLivePlots } from "@/lib/live-plots";
import { useTRPC } from "@/utils/trpc";

import { countByStatus } from "../plots/board-filters";
import { bookingActivity, holdActivity, mergeActivity, type ActivityRow, type LoadedList } from "./activity";

const BOOKING_STATUS_KEYS = {
  pending_approval: "activity.bookingStatus.pendingApproval",
  active: "activity.bookingStatus.active",
  completed: "activity.bookingStatus.completed",
  cancelled: "activity.bookingStatus.cancelled",
  transferred: "activity.bookingStatus.transferred",
} as const;

type DashboardLiveProps = {
  siteId: string;
  /** `hold.view` and `booking.view`: a viewer holding only one sees that list alone (AC-12, AC-15). */
  canViewHolds: boolean;
  canViewBookings: boolean;
  /** Staff open a hold at the counter; `audit.view` opens the history. Every booking row opens its booking page. */
  canOpenCounter: boolean;
  canViewHistory: boolean;
};

/**
 * The site dashboard's live part (spec 0005, AC-12): plot counts from the same status snapshot as
 * the board, so they always equal its tiles, and one list of active holds and bookings, newest
 * first and paged, that refetches as plots change (AC-10).
 */
export function DashboardLive(props: DashboardLiveProps) {
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <PlotCounts siteId={props.siteId} />
      {props.canViewHolds || props.canViewBookings ? <Activity {...props} /> : null}
    </div>
  );
}

function PlotCounts({ siteId }: { siteId: string }) {
  const t = useTranslations("dashboard");
  const live = useLivePlots(siteId);
  const counts = useMemo(() => countByStatus(live.data?.plots ?? []), [live.data]);
  const total = live.data?.plots.length ?? 0;
  const other = total - counts.available - counts.held - counts.booked;
  const share = (count: number) =>
    total === 0 ? undefined : t("counts.share", { percent: Math.round((count / total) * 100) });

  return (
    <section aria-labelledby="dashboard-counts" className="flex flex-col gap-3">
      <h2 id="dashboard-counts" className="text-lg font-semibold text-heading">
        {t("counts.title")}
      </h2>
      {live.isPending ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
          <p role="status" className="sr-only">
            {t("counts.loading")}
          </p>
          {Array.from({ length: 5 }, (_, index) => (
            <Skeleton key={index} className="h-24 rounded-xl" />
          ))}
        </div>
      ) : live.isError ? (
        <Alert variant="destructive">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription className="flex flex-col items-start gap-3">
            {t("counts.failed")}
            <Button variant="outline" onClick={() => void live.refetch()}>
              {t("counts.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
          <CountTile
            label={t("counts.available")}
            status="available"
            count={counts.available}
            detail={share(counts.available)}
          />
          <CountTile label={t("counts.held")} status="held" count={counts.held} detail={share(counts.held)} />
          <CountTile label={t("counts.booked")} status="booked" count={counts.booked} detail={share(counts.booked)} />
          <CountTile label={t("counts.other")} count={other} detail={t("counts.otherHint")} />
          <CountTile label={t("counts.total")} count={total} className="col-span-2 md:col-span-1" />
        </dl>
      )}
    </section>
  );
}

const helper = dataTableColumns<ActivityRow>();

function Activity({ siteId, canViewHolds, canViewBookings, canOpenCounter, canViewHistory }: DashboardLiveProps) {
  const t = useTranslations("dashboard");
  const tb = useTranslations("booking");
  const trpc = useTRPC();
  const holds = useInfiniteQuery(
    trpc.holds.listActive.infiniteQueryOptions(
      { siteId },
      { getNextPageParam: (page) => page.nextCursor ?? undefined, enabled: canViewHolds },
    ),
  );
  const bookings = useInfiniteQuery(
    trpc.bookings.list.infiniteQueryOptions(
      { siteId },
      { getNextPageParam: (page) => page.nextCursor ?? undefined, enabled: canViewBookings },
    ),
  );

  const rows = useMemo(() => {
    const lists: LoadedList[] = [];
    if (canViewHolds) {
      lists.push({
        rows: holds.data?.pages.flatMap((page) => page.holds.map(holdActivity)) ?? [],
        hasMore: holds.hasNextPage,
      });
    }
    if (canViewBookings) {
      lists.push({
        rows: bookings.data?.pages.flatMap((page) => page.bookings.map(bookingActivity)) ?? [],
        hasMore: bookings.hasNextPage,
      });
    }
    return mergeActivity(lists);
  }, [canViewHolds, canViewBookings, holds.data, holds.hasNextPage, bookings.data, bookings.hasNextPage]);

  const queries = [canViewHolds ? holds : null, canViewBookings ? bookings : null].filter((query) => query !== null);
  const status = queries.some((query) => query.isError)
    ? "error"
    : queries.some((query) => query.isPending)
      ? "loading"
      : "ready";
  const hasMore = queries.some((query) => query.hasNextPage);

  const columns = useMemo(
    () =>
      helper.columns([
        helper.accessor("at", {
          header: t("activity.columns.when"),
          enableSorting: false,
          meta: { label: t("activity.columns.when"), mobile: "meta" },
          cell: (info) => (
            <span className="flex flex-col items-end md:items-start">
              <DateTimeText value={info.getValue()} variant="time" className="font-semibold text-heading" />
              <DateTimeText value={info.getValue()} variant="date" className="text-sm text-muted-foreground" />
            </span>
          ),
        }),
        helper.display({
          id: "buyer",
          header: t("activity.columns.buyer"),
          meta: { label: t("activity.columns.buyer"), mobile: "title" },
          cell: ({ row }) => {
            const customer = row.original.kind === "hold" ? row.original.hold.customer : row.original.booking.customer;
            return (
              <span className="flex flex-col">
                <span className="max-w-56 truncate font-semibold text-heading">{customer.name}</span>
                <span className="text-sm font-normal text-muted-foreground tabular-nums">
                  {formatPhone(customer.mobile)}
                </span>
              </span>
            );
          },
        }),
        helper.display({
          id: "plot",
          header: t("activity.columns.plot"),
          meta: { label: t("activity.columns.plot"), mobile: "meta" },
          cell: ({ row }) => {
            const plot = row.original.kind === "hold" ? row.original.hold.plot : row.original.booking.plot;
            return (
              <span className="font-semibold text-heading tabular-nums">
                {tb("plotNumber", { number: plot.number })}
              </span>
            );
          },
        }),
        helper.display({
          id: "status",
          header: t("activity.columns.status"),
          meta: { label: t("activity.columns.status"), mobile: "meta" },
          cell: ({ row }) =>
            row.original.kind === "hold" ? (
              <StatusBadge status="held" />
            ) : (
              <Badge variant={row.original.booking.status === "active" ? "secondary" : "outline"}>
                {t(BOOKING_STATUS_KEYS[row.original.booking.status])}
              </Badge>
            ),
        }),
        helper.display({
          id: "booking",
          header: t("activity.columns.booking"),
          meta: { label: t("activity.columns.booking"), mobile: "meta" },
          cell: ({ row }) => {
            if (row.original.kind === "hold") return null;
            const { booking } = row.original;
            return (
              <span className="flex flex-col tabular-nums">
                <span className="font-semibold text-heading">{booking.number}</span>
                {booking.bookingAmount ? (
                  <>
                    <MoneyText paise={booking.bookingAmount.amountPaise} className="text-sm" />
                    <span className="text-sm text-muted-foreground">
                      {booking.bookingAmount.receiptNumber ?? t("activity.notRecorded")}
                    </span>
                  </>
                ) : null}
              </span>
            );
          },
        }),
        helper.display({
          id: "open",
          header: t("activity.columns.open"),
          meta: { label: t("activity.columns.open"), mobile: "meta" },
          cell: ({ row }) => {
            if (row.original.kind === "hold") {
              return canOpenCounter ? (
                <Link
                  href={`/sites/${siteId}/counter?hold=${row.original.hold.id}` as Route}
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  <StoreIcon data-icon="inline-start" aria-hidden="true" />
                  {t("activity.openAtCounter")}
                </Link>
              ) : null;
            }
            const { booking } = row.original;
            return (
              <span className="flex flex-wrap justify-end gap-2 md:justify-start">
                {/* Spec 0011: the booking page, with its schedule and every receipt. */}
                <Link
                  href={`/sites/${siteId}/bookings/${booking.id}` as Route}
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  <FileTextIcon data-icon="inline-start" aria-hidden="true" />
                  {t("activity.openBooking")}
                </Link>
                {canViewHistory ? (
                  <Link
                    href={`/sites/${siteId}/history/booking/${booking.id}` as Route}
                    className={buttonVariants({ variant: "ghost", size: "sm" })}
                  >
                    <HistoryIcon data-icon="inline-start" aria-hidden="true" />
                    {t("activity.history")}
                  </Link>
                ) : null}
              </span>
            );
          },
        }),
      ]),
    [t, tb, siteId, canOpenCounter, canViewHistory],
  );

  return (
    <section
      aria-labelledby="dashboard-activity"
      className="flex flex-col gap-4 rounded-xl border bg-card p-4 shadow-card md:p-5"
    >
      <div className="flex flex-col gap-0.5">
        <h2 id="dashboard-activity" className="text-lg font-semibold text-heading">
          {t("activity.title")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("activity.description")}</p>
      </div>
      {status === "loading" ? (
        <p role="status" className="sr-only">
          {t("activity.loading")}
        </p>
      ) : null}
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(row) => row.id}
        caption={t("activity.caption")}
        sortLabel={t("activity.sortBy")}
        sortOptionLabel={(column, direction) => t("activity.sortOption", { column, direction })}
        status={status}
        empty={
          <Empty className="p-6 md:p-8">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <InboxIcon />
              </EmptyMedia>
              <EmptyTitle>
                <h3>{t("activity.emptyTitle")}</h3>
              </EmptyTitle>
              <EmptyDescription>{t("activity.emptyDescription")}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        }
        error={
          <Alert variant="destructive">
            <CircleAlertIcon aria-hidden="true" />
            <AlertDescription className="flex flex-col items-start gap-3">
              {t("activity.failed")}
              <Button
                variant="outline"
                onClick={() => {
                  for (const query of queries) void query.refetch();
                }}
              >
                {t("activity.retry")}
              </Button>
            </AlertDescription>
          </Alert>
        }
      />
      {status === "ready" && hasMore ? (
        <Button
          variant="outline"
          className="self-center"
          loading={queries.some((query) => query.isFetchingNextPage)}
          onClick={() => {
            for (const query of queries) if (query.hasNextPage) void query.fetchNextPage();
          }}
        >
          {t("activity.loadMore")}
        </Button>
      ) : null}
    </section>
  );
}
