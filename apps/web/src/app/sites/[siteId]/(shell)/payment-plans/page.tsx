import { PageHeader } from "@site-saathi/ui/components/app-shell";
import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { ForbiddenView } from "@/components/access/access-views";
import { getAccessMe, getSite, serverQueries } from "@/lib/server-api";
import { siteAccessOf } from "@/lib/site-access";

import { PlansScreen } from "./plans-screen";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("plans.page");
  return { title: t("metaTitle") };
}

/**
 * The Payment plans page (spec 0011, AC-1, AC-2), for `price_list.view` holders: the site's plans and stages,
 * which builder admins change and accountants read. The procedures check their actions on their own; this page
 * only hides the screen.
 */
export default async function PaymentPlansPage({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  // Both calls are shared with the site layout (React cache), which already checked access.
  const [site, me] = await Promise.all([getSite(siteId), getAccessMe()]);
  if (!site.ok || !me.ok) notFound();
  const access = siteAccessOf(me.data, siteId);
  if (access.actions["price_list.view"] !== "all") return <ForbiddenView reason="no_permission" />;

  const { queryClient, trpc } = await serverQueries();
  await queryClient.prefetchQuery(trpc.paymentPlans.overview.queryOptions({ siteId, includeArchived: false }));
  const t = await getTranslations("plans.page");

  return (
    <>
      <PageHeader title={t("title")} description={t("description", { site: site.data.name })} />
      <HydrationBoundary state={dehydrate(queryClient)}>
        <PlansScreen siteId={siteId} canEdit={access.actions["site.set_prices"] === "all"} />
      </HydrationBoundary>
    </>
  );
}
