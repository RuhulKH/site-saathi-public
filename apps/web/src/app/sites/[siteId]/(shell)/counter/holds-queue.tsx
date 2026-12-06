"use client";

import { HOLD_SORTS, type HoldSort } from "@site-saathi/api/modules/bookings/schema";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatMoney } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@site-saathi/ui/components/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@site-saathi/ui/components/input-group";
import { Label } from "@site-saathi/ui/components/label";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@site-saathi/ui/components/toggle-group";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, InboxIcon, ReceiptIndianRupeeIcon, SearchIcon, SearchXIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { BuyerListItem } from "@/components/domain/buyer-list-item";
import { TimeLeftText } from "@/components/domain/time-left";
import { STATUS_MESSAGE_KEYS } from "@/i18n/status-keys";
import { SEARCH_DEBOUNCE_MS, useDebounced } from "@/lib/use-debounced";
import { useServerNow } from "@/lib/use-server-now";
import { useTRPC } from "@/utils/trpc";

export type QueueHold = inferRouterOutputs<AppRouter>["holds"]["listActive"]["holds"][number];

/** The queue's order in words (spec 0016, AC-13). */
const SORT_KEYS = { newest: "queue.sortNewest", ending: "queue.sortEnding" } as const satisfies Record<
  HoldSort,
  string
>;

const isHoldSort = (value: unknown): value is HoldSort => (HOLD_SORTS as readonly unknown[]).includes(value);

/**
 * The active holds of the site, newest first or the soonest deadline first (spec 0016, AC-13), searchable (spec 0005,
 * AC-18). Live through the site's events.
 */
export function useHoldsQueue(siteId: string, query: string, sort: HoldSort = "newest") {
  const trpc = useTRPC();
  const q = useDebounced(query.trim(), SEARCH_DEBOUNCE_MS);
  return useInfiniteQuery(
    trpc.holds.listActive.infiniteQueryOptions(
      { siteId, ...(q ? { q } : {}), ...(sort === "newest" ? {} : { sort }) },
      { getNextPageParam: (page) => page.nextCursor ?? undefined },
    ),
  );
}

export function HoldsQueue({
  siteId,
  selectedId,
  onSelect,
}: {
  siteId: string;
  selectedId: string | null;
  onSelect: (hold: QueueHold) => void;
}) {
  const t = useTranslations("counter");
  const tAll = useTranslations();
  const id = useId();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<HoldSort>("newest");
  const queue = useHoldsQueue(siteId, query, sort);
  const holds = queue.data?.pages.flatMap((page) => page.holds) ?? [];
  // Spec 0016, AC-13: each row counts down on Postgres's clock, as the latest page reported it.
  const latest = queue.data?.pages.at(-1);
  const now = useServerNow(latest ? { now: latest.now, receivedAt: queue.dataUpdatedAt } : null);

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-4 rounded-xl border bg-card p-4 shadow-card print:hidden"
    >
      <div className="flex items-baseline justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 id={`${id}-title`} className="text-lg font-semibold text-heading">
            {t("queue.title")}
          </h2>
          <p className="text-sm text-muted-foreground">{t("queue.description")}</p>
        </div>
        {queue.data ? (
          <span className="shrink-0 text-sm font-medium text-muted-foreground tabular-nums">
            {/* More pages wait behind Load more, so the loaded count is only a floor. */}
            {t(queue.hasNextPage ? "queue.countMore" : "queue.count", { count: holds.length })}
          </span>
        ) : null}
      </div>

      <ToggleGroup
        aria-label={t("queue.sortLabel")}
        className="max-w-full flex-wrap"
        value={[sort]}
        onValueChange={([next]) => {
          if (isHoldSort(next)) setSort(next);
        }}
      >
        {HOLD_SORTS.map((value) => (
          <ToggleGroupItem key={value} value={value}>
            {t(SORT_KEYS[value])}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-search`} className="sr-only">
          {t("queue.searchLabel")}
        </Label>
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            id={`${id}-search`}
            type="search"
            autoComplete="off"
            placeholder={t("queue.searchPlaceholder")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </InputGroup>
      </div>

      {queue.isPending ? (
        <div className="flex flex-col gap-2">
          <p role="status" className="sr-only">
            {t("queue.loading")}
          </p>
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} className="h-16 rounded-lg" />
          ))}
        </div>
      ) : queue.isError ? (
        <Alert variant="destructive">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription className="flex flex-col items-start gap-3">
            {t("queue.failed")}
            <Button variant="outline" onClick={() => void queue.refetch()}>
              {t("queue.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : holds.length === 0 ? (
        <Empty className="p-6 md:p-8">
          <EmptyHeader>
            <EmptyMedia variant="icon">{query.trim() ? <SearchXIcon /> : <InboxIcon />}</EmptyMedia>
            <EmptyTitle>
              <h3>{query.trim() ? t("queue.noMatchTitle") : t("queue.emptyTitle")}</h3>
            </EmptyTitle>
            <EmptyDescription>
              {query.trim() ? t("queue.noMatchDescription") : t("queue.emptyDescription")}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <ul aria-labelledby={`${id}-title`} className="-mx-1 flex flex-col gap-1">
            {holds.map((hold) => (
              <li key={hold.id} className="flex flex-col">
                <BuyerListItem
                  name={hold.customer.name}
                  phone={hold.customer.mobile}
                  plot={{ number: hold.plot.number, status: "held" }}
                  note={
                    hold.restoreStatus
                      ? t("queue.fromStatus", { status: tAll(STATUS_MESSAGE_KEYS[hold.restoreStatus]) })
                      : undefined
                  }
                  detail={
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <TimeLeftText expiresAt={hold.expiresAt} now={now} />
                      {hold.token ? (
                        // Spec 0016, AC-4: a paid token, in words with an icon.
                        <span className="inline-flex items-center gap-1 font-medium text-success-text">
                          <ReceiptIndianRupeeIcon aria-hidden="true" className="size-4 shrink-0" />
                          {t("queue.token", { amount: formatMoney(hold.token.amountPaise) })}
                        </span>
                      ) : null}
                    </span>
                  }
                  selected={hold.id === selectedId}
                  onSelect={() => onSelect(hold)}
                />
              </li>
            ))}
          </ul>
          {queue.hasNextPage ? (
            <Button variant="outline" loading={queue.isFetchingNextPage} onClick={() => void queue.fetchNextPage()}>
              {t("queue.loadMore")}
            </Button>
          ) : null}
        </>
      )}
    </section>
  );
}
