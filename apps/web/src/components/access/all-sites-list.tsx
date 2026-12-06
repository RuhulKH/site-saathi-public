"use client";

import { Alert, AlertDescription, AlertTitle } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@site-saathi/ui/components/empty";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { useInfiniteQuery } from "@tanstack/react-query";
import { CircleAlertIcon, LandPlotIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { useTRPC } from "@/utils/trpc";

import { BuilderSites, SiteCard } from "./site-card";

const PAGE_SIZE = 50;

/** The super admin's picker: every live site of every builder, a page at a time (AC-19). */
export function AllSitesList() {
  const t = useTranslations("access.picker");
  const trpc = useTRPC();
  const sites = useInfiniteQuery(
    trpc.sites.listAll.infiniteQueryOptions(
      { limit: PAGE_SIZE },
      { getNextPageParam: (page) => page.nextCursor ?? undefined },
    ),
  );

  if (sites.isPending) {
    return (
      <div className="flex flex-col gap-3">
        <p role="status" className="sr-only">
          {t("loading")}
        </p>
        <Skeleton className="h-7 w-48" />
        <div className="grid gap-3 md:grid-cols-2">
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} className="h-20 rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  if (sites.isError) {
    return (
      <Alert variant="destructive">
        <CircleAlertIcon aria-hidden="true" />
        <AlertTitle>{t("loadFailedTitle")}</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-3">
          {t("loadFailedDescription")}
          <Button variant="outline" onClick={() => sites.refetch()}>
            {t("retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  const all = sites.data.pages.flatMap((page) => page.sites);
  if (all.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <LandPlotIcon />
          </EmptyMedia>
          <EmptyTitle>
            <h2>{t("emptyTitle")}</h2>
          </EmptyTitle>
          <EmptyDescription>{t("emptyDescription")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  // Pages come ordered by builder, so each builder's sites stay together.
  const groups: { tenant: (typeof all)[number]["tenant"]; sites: typeof all }[] = [];
  for (const site of all) {
    const last = groups.at(-1);
    if (last?.tenant.id === site.tenant.id) last.sites.push(site);
    else groups.push({ tenant: site.tenant, sites: [site] });
  }

  return (
    <div className="flex flex-col gap-8">
      {groups.map((group) => (
        <BuilderSites key={group.tenant.id} tenant={group.tenant} count={group.sites.length} showSettings>
          {group.sites.map((site) => (
            <li key={site.id}>
              <SiteCard id={site.id} name={site.name} detail={t("superAdminAccess")} />
            </li>
          ))}
        </BuilderSites>
      ))}
      {sites.hasNextPage ? (
        <Button
          variant="outline"
          size="lg"
          className="self-center"
          loading={sites.isFetchingNextPage}
          onClick={() => sites.fetchNextPage()}
        >
          {sites.isFetchingNextPage ? t("loadingMore") : t("loadMore")}
        </Button>
      ) : null}
    </div>
  );
}
