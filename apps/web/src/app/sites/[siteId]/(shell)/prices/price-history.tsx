"use client";

import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatDateTime } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button } from "@site-saathi/ui/components/button";
import { Card, CardContent } from "@site-saathi/ui/components/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@site-saathi/ui/components/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from "@site-saathi/ui/components/empty";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { cn } from "@site-saathi/ui/lib/utils";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, HistoryIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { useTRPC } from "@/utils/trpc";

import { RateCard } from "./rate-card";

type Version = inferRouterOutputs<AppRouter>["prices"]["history"]["versions"][number];
type PricesT = ReturnType<typeof useTranslations<"prices">>;

const STATUS_KEYS = {
  published: "history.status.past",
  withdrawn: "history.status.withdrawn",
  discarded: "history.status.discarded",
} as const;

/** A history row's status in words, and when and by whom (AC-1). */
function detailsOf(t: PricesT, version: Version): { status: string; lines: string[] } {
  if (version.status === "withdrawn") {
    return {
      status: t(STATUS_KEYS.withdrawn),
      lines: [
        ...(version.effectiveFrom ? [t("history.withdrawn", { date: formatDateTime(version.effectiveFrom) })] : []),
        ...(version.withdrawnAt
          ? [
              version.withdrawnByName
                ? t("history.withdrawnBy", { when: formatDateTime(version.withdrawnAt), name: version.withdrawnByName })
                : t("history.withdrawnAt", { when: formatDateTime(version.withdrawnAt) }),
            ]
          : []),
      ],
    };
  }
  if (version.status === "discarded") {
    return {
      status: t(STATUS_KEYS.discarded),
      lines: version.discardedAt ? [t("history.discarded", { date: formatDateTime(version.discardedAt) })] : [],
    };
  }
  return {
    status: t(STATUS_KEYS.published),
    lines: [
      ...(version.effectiveFrom ? [t("history.past", { date: formatDateTime(version.effectiveFrom) })] : []),
      ...(version.publishedByName ? [t("history.publishedBy", { name: version.publishedByName })] : []),
    ],
  };
}

/**
 * The Prices page's history (spec 0010, AC-1): past, withdrawn, and discarded versions, newest first, a
 * page at a time, each viewable read only. `prices.changed` refetches it with the rest of the page.
 */
export function PriceHistory({ siteId, className }: { siteId: string; className?: string }) {
  const t = useTranslations("prices");
  const tCommon = useTranslations("common");
  const trpc = useTRPC();
  const history = useInfiniteQuery(
    trpc.prices.history.infiniteQueryOptions({ siteId }, { getNextPageParam: (page) => page.nextCursor ?? undefined }),
  );
  const [viewing, setViewing] = useState<{ id: string; version: number } | null>(null);
  const versions = history.data?.pages.flatMap((page) => page.versions) ?? [];

  let body: React.ReactNode;
  if (history.isPending) {
    body = (
      <div aria-busy="true" className="flex flex-col gap-3">
        <span className="sr-only" role="status">
          {t("history.loading")}
        </span>
        <Skeleton className="h-14 rounded-lg" />
        <Skeleton className="h-14 rounded-lg" />
      </div>
    );
  } else if (history.isError) {
    body = (
      <Alert variant="destructive" role="alert">
        <CircleAlertIcon aria-hidden="true" />
        <AlertDescription className="flex flex-wrap items-center gap-3">
          {tCommon("loadFailed")}
          <Button variant="outline" size="sm" onClick={() => void history.refetch()}>
            {tCommon("retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  } else if (versions.length === 0) {
    body = (
      <Empty className="border-0 p-0 md:p-0">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <HistoryIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyDescription>{t("history.empty")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  } else {
    body = (
      <>
        <ul className="flex flex-col divide-y divide-border">
          {versions.map((version) => {
            const { status, lines } = detailsOf(t, version);
            return (
              <li key={version.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-heading">{t("version", { version: version.version })}</span>
                    <Badge variant={version.status === "published" ? "secondary" : "outline"}>{status}</Badge>
                  </div>
                  {lines.map((line) => (
                    <p key={line} className="text-sm text-muted-foreground">
                      {line}
                    </p>
                  ))}
                </div>
                <Button
                  variant="ghost"
                  aria-label={t("history.viewLabel", { version: version.version })}
                  onClick={() => setViewing({ id: version.id, version: version.version })}
                >
                  {t("history.view")}
                </Button>
              </li>
            );
          })}
        </ul>
        {history.hasNextPage ? (
          <Button
            variant="outline"
            className="self-start"
            loading={history.isFetchingNextPage}
            onClick={() => void history.fetchNextPage()}
          >
            {t("history.loadMore")}
          </Button>
        ) : null}
      </>
    );
  }

  return (
    <section aria-labelledby="prices-history-title" className={cn("flex flex-col gap-4", className)}>
      <div className="flex flex-col gap-1">
        <h2 id="prices-history-title" className="text-xl font-semibold text-heading">
          {t("history.title")}
        </h2>
        <p className="text-base text-muted-foreground">{t("history.description")}</p>
      </div>
      <Card>
        <CardContent className="flex flex-col gap-3">{body}</CardContent>
      </Card>
      <VersionDialog siteId={siteId} viewing={viewing} onClose={() => setViewing(null)} />
    </section>
  );
}

/** One version's rates, read only. */
function VersionDialog({
  siteId,
  viewing,
  onClose,
}: {
  siteId: string;
  viewing: { id: string; version: number } | null;
  onClose: () => void;
}) {
  const t = useTranslations("prices");
  const tCommon = useTranslations("common");
  const tBooking = useTranslations("booking");
  const trpc = useTRPC();
  const version = useQuery({
    ...trpc.prices.version.queryOptions({ siteId, priceListId: viewing?.id ?? "" }),
    enabled: viewing !== null,
  });

  return (
    <Dialog open={viewing !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent closeLabel={tBooking("panel.close")}>
        {viewing ? (
          <>
            <DialogHeader>
              <DialogTitle>{t("version", { version: viewing.version })}</DialogTitle>
              {version.data ? (
                <DialogDescription>{detailsOf(t, version.data).lines.join(". ")}</DialogDescription>
              ) : null}
            </DialogHeader>
            {version.isPending ? (
              <Skeleton className="h-48 rounded-lg" />
            ) : version.isError ? (
              <Alert variant="destructive" role="alert">
                <CircleAlertIcon aria-hidden="true" />
                <AlertDescription>{tCommon("loadFailed")}</AlertDescription>
              </Alert>
            ) : (
              <RateCard
                baseRatePaisePerSqft={version.data.baseRatePaisePerSqft}
                premiums={version.data.premiums}
                charges={version.data.charges}
              />
            )}
            <DialogFooter>
              <DialogClose render={<Button variant="outline" />}>{t("history.close")}</DialogClose>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
