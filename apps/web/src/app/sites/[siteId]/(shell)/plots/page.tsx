import { isAllowed } from "@site-saathi/api/access/policy";
import { PageHeader } from "@site-saathi/ui/components/app-shell";
import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { getAccessMe, getSite, serverQueries } from "@/lib/server-api";
import { boardViewerOf, siteAccessOf } from "@/lib/site-access";

import { PlotsScreen } from "./plots-screen";
import { urlViewOf } from "./plots-view";

const firstOf = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? null;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("plots");
  return { title: t("metaTitle") };
}

/**
 * Plots (spec 0009, AC-1), for everyone with `map.view`. The site layout checked the site; the
 * procedures check `map.view` and each action on their own. The map, the plots, and their statuses
 * are fetched here and sent with the page, so the server's HTML already draws the live map (AC-20).
 */
export default async function PlotsPage({
  params,
  searchParams,
}: {
  params: Promise<{ siteId: string }>;
  searchParams: Promise<{ view?: string | string[]; plot?: string | string[] }>;
}) {
  const [{ siteId }, query] = await Promise.all([params, searchParams]);
  const { queryClient, trpc } = await serverQueries();
  // One batched request, alongside the layout's calls.
  const prefetched = Promise.all([
    queryClient.prefetchQuery(trpc.maps.published.queryOptions({ siteId })),
    queryClient.prefetchQuery(trpc.plots.list.queryOptions({ siteId })),
    queryClient.prefetchQuery(trpc.plots.statusSnapshot.queryOptions({ siteId })),
    // Spec 0010: the list in force, so plot prices are in the first render.
    queryClient.prefetchQuery(trpc.prices.current.queryOptions({ siteId })),
  ]);
  // Both calls are shared with the site layout (React cache), which already checked access.
  const [site, me] = await Promise.all([getSite(siteId), getAccessMe()]);
  if (!site.ok || !me.ok) notFound();
  const access = siteAccessOf(me.data, siteId);
  const viewer = boardViewerOf(access);
  // Spec 0015: a broker's own plots and holds, so the Yours marks and their holds are in the first render.
  await Promise.all([
    prefetched,
    viewer === "customer" || viewer === "broker"
      ? queryClient.prefetchQuery(trpc.holds.listActive.queryOptions({ siteId }))
      : null,
    viewer === "broker" ? queryClient.prefetchQuery(trpc.allocations.list.queryOptions({ siteId })) : null,
  ]);
  const t = await getTranslations("plots");

  return (
    <>
      <PageHeader title={t("title")} description={t("description", { site: site.data.name })} />
      <HydrationBoundary state={dehydrate(queryClient)}>
        <PlotsScreen
          siteId={siteId}
          viewer={viewer}
          canViewHistory={access.actions["audit.view"] === "all"}
          canSetUpMap={access.actions["site.edit"] === "all"}
          canViewBookings={isAllowed(access.actions["booking.view"] ?? "none")}
          canViewHolds={access.actions["hold.view"] === "all"}
          canSetAside={access.actions["plot.reserve"] === "all"}
          canViewSetAside={access.actions["plot.view_set_aside"] === "all"}
          canRequestForBuyer={
            access.actions["booking.book_reserved"] === "request" &&
            access.roles.some((role) => role === "site_staff" || role === "broker")
          }
          canAllocate={access.actions["plot.assign_broker"] === "all"}
          canViewAllocations={access.actions["allocation.view"] === "all"}
          urlView={urlViewOf(query)}
          plotParam={firstOf(query.plot)}
        />
      </HydrationBoundary>
    </>
  );
}
