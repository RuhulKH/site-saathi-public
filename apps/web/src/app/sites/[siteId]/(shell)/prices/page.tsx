import { PageHeader } from "@site-saathi/ui/components/app-shell";
import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { ForbiddenView } from "@/components/access/access-views";
import { getAccessMe, getSite, serverQueries } from "@/lib/server-api";
import { siteAccessOf } from "@/lib/site-access";

import { PricesScreen } from "./prices-screen";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("prices");
  return { title: t("metaTitle") };
}

/**
 * The Prices page (spec 0010, AC-1), for `price_list.view` holders: the list in force and, for builder
 * admins, the draft. The procedures check their actions on their own; this page only hides the screen.
 */
export default async function PricesPage({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  // Both calls are shared with the site layout (React cache), which already checked access.
  const [site, me] = await Promise.all([getSite(siteId), getAccessMe()]);
  if (!site.ok || !me.ok) notFound();
  const access = siteAccessOf(me.data, siteId);
  if (access.actions["price_list.view"] !== "all") return <ForbiddenView reason="no_permission" />;

  const { queryClient, trpc } = await serverQueries();
  await queryClient.prefetchQuery(trpc.prices.overview.queryOptions({ siteId }));
  const t = await getTranslations("prices");

  return (
    <>
      <PageHeader title={t("title")} description={t("description", { site: site.data.name })} />
      <HydrationBoundary state={dehydrate(queryClient)}>
        <PricesScreen siteId={siteId} canEdit={access.actions["site.set_prices"] === "all"} />
      </HydrationBoundary>
    </>
  );
}
