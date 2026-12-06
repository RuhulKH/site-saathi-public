"use client";

import { DUES_FILTERS, SEARCH_MAX, type DuesFilter } from "@site-saathi/api/modules/payments/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatMoney, formatPhone } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@site-saathi/ui/components/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@site-saathi/ui/components/input-group";
import { Label } from "@site-saathi/ui/components/label";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@site-saathi/ui/components/table";
import { ToggleGroup, ToggleGroupItem } from "@site-saathi/ui/components/toggle-group";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, InboxIcon, SearchIcon, SearchXIcon, TriangleAlertIcon } from "lucide-react";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useId, useState } from "react";

import { DateTimeText } from "@/components/domain/date-time-text";
import { MoneyText } from "@/components/domain/money-text";
import { useRowName } from "@/components/domain/schedule-names";
import { DUES_EMPTY_KEYS, DUES_FILTER_KEYS } from "@/i18n/dues-keys";
import { SEARCH_DEBOUNCE_MS, useDebounced } from "@/lib/use-debounced";
import { useTRPC } from "@/utils/trpc";

export type DuesRow = inferRouterOutputs<AppRouter>["dues"]["list"]["rows"][number];

const isDuesFilter = (value: unknown): value is DuesFilter => DUES_FILTERS.some((filter) => filter === value);

/**
 * The Dues page (spec 0011, AC-14, AC-15): unpaid rows of active bookings under one filter (Overdue first), one
 * search with the Collect payment tab's rules, and the count and amount left over every matching row. A table
 * on tablet and desktop, cards on a phone, and Load more. Overdue comes from the server's today on every fetch,
 * so the page is right after midnight with no job.
 */
export function DuesScreen({ siteId }: { siteId: string }) {
  const t = useTranslations("dues");
  const trpc = useTRPC();
  const id = useId();
  const [filter, setFilter] = useState<DuesFilter>("overdue");
  const [query, setQuery] = useState("");
  const q = useDebounced(query.trim(), SEARCH_DEBOUNCE_MS);
  const dues = useInfiniteQuery(
    trpc.dues.list.infiniteQueryOptions(
      { siteId, filter, ...(q ? { q } : {}) },
      { getNextPageParam: (page) => page.nextCursor ?? undefined },
    ),
  );
  const pages = dues.data?.pages ?? [];
  const rows = pages.flatMap((page) => page.rows);
  // Every page counts all matching rows; the latest one is the freshest.
  const totals = pages.at(-1)?.totals;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <ToggleGroup
          aria-label={t("filters.label")}
          className="max-w-full flex-wrap"
          value={[filter]}
          onValueChange={([next]) => {
            if (isDuesFilter(next)) setFilter(next);
          }}
        >
          {DUES_FILTERS.map((value) => (
            <ToggleGroupItem key={value} value={value}>
              {t(DUES_FILTER_KEYS[value])}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="flex flex-col gap-2 lg:w-80">
          <Label htmlFor={`${id}-search`} className="sr-only">
            {t("searchLabel")}
          </Label>
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              id={`${id}-search`}
              type="search"
              autoComplete="off"
              maxLength={SEARCH_MAX}
              placeholder={t("searchPlaceholder")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </InputGroup>
        </div>
      </div>

      <p aria-live="polite" className="min-h-6 text-base font-semibold text-heading tabular-nums">
        {totals ? t("totals", { count: totals.count, amount: formatMoney(totals.leftPaise) }) : null}
      </p>

      {dues.data ? (
        rows.length === 0 ? (
          <Empty className="border p-6 md:p-10">
            <EmptyHeader>
              <EmptyMedia variant="icon">{q ? <SearchXIcon /> : <InboxIcon />}</EmptyMedia>
              <EmptyTitle>
                <h2>{q ? t("empty.noMatchTitle") : t(DUES_EMPTY_KEYS[filter].title)}</h2>
              </EmptyTitle>
              <EmptyDescription>
                {q ? t("empty.noMatchDescription") : t(DUES_EMPTY_KEYS[filter].description)}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <div className="hidden md:block">
              <DuesTable siteId={siteId} rows={rows} />
            </div>
            <ul aria-label={t("table.caption")} className="flex flex-col gap-3 md:hidden">
              {rows.map((row) => (
                <li key={row.installmentId}>
                  <DuesCard siteId={siteId} row={row} />
                </li>
              ))}
            </ul>
            {dues.hasNextPage ? (
              <Button
                variant="outline"
                className="self-center"
                loading={dues.isFetchingNextPage}
                onClick={() => void dues.fetchNextPage()}
              >
                {t("loadMore")}
              </Button>
            ) : null}
          </>
        )
      ) : dues.isError ? (
        <Alert variant="destructive">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription className="flex flex-col items-start gap-3">
            {t("failed")}
            <Button variant="outline" onClick={() => void dues.refetch()}>
              {t("retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <div className="flex flex-col gap-2">
          <p role="status" className="sr-only">
            {t("loading")}
          </p>
          {Array.from({ length: 5 }, (_, index) => (
            <Skeleton key={index} className="h-14 rounded-lg" />
          ))}
        </div>
      )}
    </div>
  );
}

/** A row's due date, or the stage it waits on. */
function DueDate({ row }: { row: DuesRow }) {
  const t = useTranslations("dues");
  return row.dueDate ? (
    <DateTimeText value={row.dueDate} variant="date" />
  ) : (
    <>{t("awaiting", { stage: row.stageName ?? "" })}</>
  );
}

/** Days overdue in words with an icon, never by color alone (AC-19); "Not overdue" otherwise. */
function DaysOverdue({ days }: { days: number | null }) {
  const t = useTranslations("dues");
  if (days === null) return <span className="text-muted-foreground">{t("notOverdue")}</span>;
  return (
    <Badge variant="destructive" className="gap-1.5 whitespace-nowrap">
      <TriangleAlertIcon aria-hidden="true" className="size-3.5" />
      {t("daysOverdue", { days })}
    </Badge>
  );
}

function bookingHref(siteId: string, bookingId: string): Route {
  return `/sites/${siteId}/bookings/${bookingId}` as Route;
}

/** Tablet and desktop: one row per installment, the booking number linking to the booking page. */
function DuesTable({ siteId, rows }: { siteId: string; rows: readonly DuesRow[] }) {
  const t = useTranslations("dues");
  const rowName = useRowName();
  const id = useId();
  return (
    <Table
      className="min-w-[52rem]"
      containerProps={{ role: "region", "aria-labelledby": `${id}-caption`, tabIndex: 0 }}
    >
      <TableCaption id={`${id}-caption`} className="sr-only">
        {t("table.caption")}
      </TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">{t("table.dueDate")}</TableHead>
          <TableHead scope="col">{t("table.daysOverdue")}</TableHead>
          <TableHead scope="col">{t("table.buyer")}</TableHead>
          <TableHead scope="col">{t("table.plot")}</TableHead>
          <TableHead scope="col">{t("table.booking")}</TableHead>
          <TableHead scope="col">{t("table.installment")}</TableHead>
          <TableHead scope="col" className="text-right">
            {t("table.left")}
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.installmentId} data-overdue={row.daysOverdue !== null || undefined}>
            <TableCell>
              <DueDate row={row} />
            </TableCell>
            <TableCell>
              <DaysOverdue days={row.daysOverdue} />
            </TableCell>
            <TableHead scope="row" className="font-semibold text-heading">
              {row.buyer.name}
              <span className="block text-sm font-normal text-muted-foreground tabular-nums">
                {formatPhone(row.buyer.mobile)}
              </span>
            </TableHead>
            <TableCell className="tabular-nums">{row.plot.number}</TableCell>
            <TableCell>
              <Link
                href={bookingHref(siteId, row.booking.id)}
                className="focus-ring rounded-sm font-semibold text-primary tabular-nums underline underline-offset-4"
              >
                {row.booking.number}
              </Link>
            </TableCell>
            <TableCell>{rowName(row)}</TableCell>
            <TableCell className="text-right">
              <MoneyText paise={row.leftPaise} className="font-semibold" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** A phone: one card per installment, with a large link to the booking page. */
function DuesCard({ siteId, row }: { siteId: string; row: DuesRow }) {
  const t = useTranslations("dues");
  const rowName = useRowName();
  return (
    <article className="flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-card">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col">
          <h3 className="truncate text-base font-semibold text-heading">{row.buyer.name}</h3>
          <p className="text-sm text-muted-foreground tabular-nums">{formatPhone(row.buyer.mobile)}</p>
        </div>
        <MoneyText paise={row.leftPaise} className="shrink-0 text-lg font-bold" />
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <div className="flex flex-col">
          <dt className="text-muted-foreground">{t("table.dueDate")}</dt>
          <dd className="text-heading">
            <DueDate row={row} />
          </dd>
        </div>
        <div className="flex flex-col items-start">
          <dt className="text-muted-foreground">{t("table.daysOverdue")}</dt>
          <dd>
            <DaysOverdue days={row.daysOverdue} />
          </dd>
        </div>
        <div className="flex flex-col">
          <dt className="text-muted-foreground">{t("table.installment")}</dt>
          <dd className="text-heading">{rowName(row)}</dd>
        </div>
        <div className="flex flex-col">
          <dt className="text-muted-foreground">{t("table.plot")}</dt>
          <dd className="text-heading tabular-nums">{row.plot.number}</dd>
        </div>
      </dl>
      <Link href={bookingHref(siteId, row.booking.id)} className={buttonVariants({ variant: "outline" })}>
        {t("openBooking", { number: row.booking.number })}
      </Link>
    </article>
  );
}
