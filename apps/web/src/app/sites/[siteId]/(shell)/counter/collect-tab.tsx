"use client";

import { SEARCH_LIMIT, SEARCH_MAX } from "@site-saathi/api/modules/payments/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatDate, formatMoney, formatPhone } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@site-saathi/ui/components/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@site-saathi/ui/components/input-group";
import { Label } from "@site-saathi/ui/components/label";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { cn } from "@site-saathi/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, ReceiptTextIcon, SearchIcon, SearchXIcon } from "lucide-react";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useId, useState } from "react";

import { CollectForm } from "@/components/domain/collect-form";
import { MoneyText } from "@/components/domain/money-text";
import { useRowName } from "@/components/domain/schedule-names";
import { BOOKING_STATUS_KEYS } from "@/i18n/schedule-keys";
import { SEARCH_DEBOUNCE_MS, useDebounced } from "@/lib/use-debounced";
import { useTRPC } from "@/utils/trpc";

import { DetailHeader, Fact, FormSkeleton } from "./panel-parts";

export type BookingMatch = inferRouterOutputs<AppRouter>["bookings"]["search"]["bookings"][number];

/**
 * The Counter's Collect payment tab (spec 0011, AC-12): one search on the left, and the chosen booking's balance,
 * overdue amount, and next due with its collect entry on the right (stacked under 768px, the work first).
 * `initialBookingId` comes from `?tab=collect&booking=<id>`.
 */
export function CollectTab({ siteId, initialBookingId }: { siteId: string; initialBookingId?: string }) {
  const t = useTranslations("counter.collect");
  const [selectedId, setSelectedId] = useState<string | null>(initialBookingId ?? null);

  return (
    <div className="grid items-start gap-6 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <div className={cn(selectedId && "order-last md:order-none")}>
        <BookingSearch siteId={siteId} selectedId={selectedId} onSelect={setSelectedId} />
      </div>
      <section
        aria-label={t("panel")}
        className="rounded-xl border bg-card p-4 shadow-card md:p-6 print:border-0 print:p-0 print:shadow-none"
      >
        {selectedId ? (
          <SelectedBooking
            key={selectedId}
            siteId={siteId}
            bookingId={selectedId}
            onClose={() => setSelectedId(null)}
          />
        ) : (
          <Empty className="border-0 p-6">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <ReceiptTextIcon />
              </EmptyMedia>
              <EmptyTitle>
                <h2>{t("idleTitle")}</h2>
              </EmptyTitle>
              <EmptyDescription>{t("idleDescription")}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </section>
    </div>
  );
}

/** AC-12's one box: booking number, plot number, mobile, or name, matched by the server. */
function BookingSearch({
  siteId,
  selectedId,
  onSelect,
}: {
  siteId: string;
  selectedId: string | null;
  onSelect: (bookingId: string) => void;
}) {
  const t = useTranslations("counter.collect");
  const trpc = useTRPC();
  const id = useId();
  const [query, setQuery] = useState("");
  const q = useDebounced(query.trim(), SEARCH_DEBOUNCE_MS);
  const search = useQuery({ ...trpc.bookings.search.queryOptions({ siteId, q }), enabled: q.length > 0 });
  const bookings = search.data?.bookings ?? [];

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-4 rounded-xl border bg-card p-4 shadow-card print:hidden"
    >
      <div className="flex items-baseline justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 id={`${id}-title`} className="text-lg font-semibold text-heading">
            {t("searchTitle")}
          </h2>
          <p className="text-sm text-muted-foreground">{t("searchDescription")}</p>
        </div>
        {q && search.data ? (
          <span className="shrink-0 text-sm font-medium text-muted-foreground tabular-nums">
            {t("count", { count: bookings.length })}
          </span>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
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

      {!q ? (
        <Empty className="p-6 md:p-8">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SearchIcon />
            </EmptyMedia>
            <EmptyTitle>
              <h3>{t("startTitle")}</h3>
            </EmptyTitle>
            <EmptyDescription>{t("startDescription")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : search.data ? (
        bookings.length === 0 ? (
          <Empty className="p-6 md:p-8">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <SearchXIcon />
              </EmptyMedia>
              <EmptyTitle>
                <h3>{t("noMatchTitle")}</h3>
              </EmptyTitle>
              <EmptyDescription>{t("noMatchDescription")}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <ul aria-labelledby={`${id}-title`} className="-mx-1 flex flex-col gap-1">
              {bookings.map((match) => (
                <li key={match.id} className="flex flex-col">
                  <MatchItem match={match} selected={match.id === selectedId} onSelect={() => onSelect(match.id)} />
                </li>
              ))}
            </ul>
            {bookings.length >= SEARCH_LIMIT ? (
              <p className="text-sm text-muted-foreground">{t("limited", { count: SEARCH_LIMIT })}</p>
            ) : null}
          </>
        )
      ) : search.isError ? (
        <Alert variant="destructive">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription className="flex flex-col items-start gap-3">
            {t("failed")}
            <Button variant="outline" onClick={() => void search.refetch()}>
              {t("retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <div className="flex flex-col gap-2">
          <p role="status" className="sr-only">
            {t("searching")}
          </p>
          {Array.from({ length: 3 }, (_, index) => (
            <Skeleton key={index} className="h-20 rounded-lg" />
          ))}
        </div>
      )}
    </section>
  );
}

/** A found booking: buyer, plot and booking number, and its status in words. Only an active one can be chosen. */
function MatchItem({ match, selected, onSelect }: { match: BookingMatch; selected: boolean; onSelect: () => void }) {
  const t = useTranslations("counter.collect");
  const ts = useTranslations("schedule.booking");
  const active = match.status === "active";

  const content = (
    <>
      <span className="flex min-w-0 flex-1 flex-col text-left">
        <span className="truncate text-base font-semibold text-heading">{match.buyer.name}</span>
        <span className="text-sm text-muted-foreground tabular-nums">{formatPhone(match.buyer.mobile)}</span>
        <span className="text-sm text-muted-foreground tabular-nums">
          {t("plotBooking", { plot: match.plot.number, booking: match.number })}
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        <Badge variant="outline">{ts(BOOKING_STATUS_KEYS[match.status])}</Badge>
        {active ? (
          <span className="text-sm font-medium text-heading tabular-nums">
            {t("balance", { amount: formatMoney(match.balancePaise) })}
          </span>
        ) : null}
      </span>
    </>
  );
  const classes = cn("flex min-h-16 w-full items-center gap-3 rounded-lg px-3 py-2", selected && "bg-accent");

  if (!active) return <div className={cn(classes, "opacity-80")}>{content}</div>;
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(classes, "focus-ring transition-colors hover:bg-muted", selected && "hover:bg-accent")}
    >
      {content}
    </button>
  );
}

/** The chosen booking (AC-12): buyer, plot, plan, balance, overdue amount, and next due, then its collect entry. */
function SelectedBooking({ siteId, bookingId, onClose }: { siteId: string; bookingId: string; onClose: () => void }) {
  const t = useTranslations("counter.collect");
  const tc = useTranslations("counter");
  const tb = useTranslations("schedule.booking");
  const tcol = useTranslations("schedule.collect");
  const tp = useTranslations("plans");
  const rowName = useRowName();
  const trpc = useTRPC();
  const detail = useQuery(trpc.bookings.detail.queryOptions({ siteId, bookingId }));

  // Data first: a failed refetch after a collection must not take the receipt off the screen.
  if (!detail.data) {
    return detail.isError ? (
      <div className="flex flex-col gap-4">
        <DetailHeader title={t("idleTitle")} description={t("description")} onClose={onClose} />
        <Alert variant="destructive">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription className="flex flex-col items-start gap-3">
            {t("loadFailed")}
            <Button variant="outline" onClick={() => void detail.refetch()}>
              {t("retry")}
            </Button>
          </AlertDescription>
        </Alert>
      </div>
    ) : (
      <FormSkeleton label={t("loading")} />
    );
  }

  const { booking, plan, totals, nextDue } = detail.data;
  const collectable = booking.status === "active" && plan !== null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-5 print:hidden">
        <DetailHeader
          title={t("title", { number: booking.number, plot: booking.plot.number })}
          description={t("description")}
          onClose={onClose}
        />
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-xl bg-muted px-4 py-3.5 xl:grid-cols-3">
          <Fact label={tc("hold.buyer")}>{booking.buyer.name}</Fact>
          <Fact label={tc("hold.mobile")}>
            <span className="tabular-nums">{formatPhone(booking.buyer.mobile)}</span>
          </Fact>
          <Fact label={tb("plan.name")}>{plan ? (plan.name ?? tp("customBooking")) : tb("plan.none")}</Fact>
          <Fact label={tb("totals.balance")}>
            <MoneyText paise={totals.balancePaise} />
          </Fact>
          <Fact label={tb("totals.overdue")}>
            <MoneyText paise={totals.overduePaise} />
          </Fact>
          {plan ? (
            <Fact label={tb("totals.nextDue")}>
              {nextDue === null ? (
                tb("totals.fullyPaid")
              ) : (
                <>
                  {nextDue.dueDate
                    ? tb("totals.nextDueValue", {
                        amount: formatMoney(nextDue.leftPaise),
                        date: formatDate(new Date(nextDue.dueDate)),
                      })
                    : tb("totals.nextDueAwaiting", {
                        amount: formatMoney(nextDue.leftPaise),
                        stage: nextDue.stageName ?? "",
                      })}
                  <span className="block text-sm font-normal text-muted-foreground">{rowName(nextDue)}</span>
                </>
              )}
            </Fact>
          ) : null}
        </dl>
        <div>
          <Link
            href={`/sites/${siteId}/bookings/${booking.id}` as Route}
            className={buttonVariants({ variant: "outline" })}
          >
            {t("openBooking", { number: booking.number })}
          </Link>
        </div>
      </div>
      <div className="border-t pt-5 print:border-0 print:pt-0">
        <CollectForm
          siteId={siteId}
          bookingId={booking.id}
          balancePaise={totals.balancePaise}
          quickFills={{ overduePaise: totals.overduePaise, nextDuePaise: nextDue?.leftPaise ?? null }}
          unavailable={
            collectable
              ? null
              : plan === null
                ? tcol("noPlan")
                : tcol("notActive", { status: tb(BOOKING_STATUS_KEYS[booking.status]) })
          }
        />
      </div>
    </div>
  );
}
