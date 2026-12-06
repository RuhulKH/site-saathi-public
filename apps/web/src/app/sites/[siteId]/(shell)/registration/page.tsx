import { PageHeader } from "@site-saathi/ui/components/app-shell";
import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { ForbiddenView } from "@/components/access/access-views";
import { getAccessMe, getSite, serverQueries } from "@/lib/server-api";
import { siteAccessOf } from "@/lib/site-access";

import { RegistrationScreen } from "./registration-screen";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("launch.mine");
  return { title: t("metaTitle") };
}

/**
 * My registration (spec 0018, AC-9), for a customer of the site (`registration.view` in mode `own`): their launch
 * registration, KYC basics, fees, and pass. Staff and builder admins read every registration on the Launch screen.
 */
export default async function MyRegistrationPage({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  // Both calls are shared with the site layout (React cache), which already checked access.
  const [site, me] = await Promise.all([getSite(siteId), getAccessMe()]);
  if (!site.ok || !me.ok) notFound();
  const { actions } = siteAccessOf(me.data, siteId);
  if (actions["registration.view"] !== "own") return <ForbiddenView reason="no_permission" />;

  const { queryClient, trpc } = await serverQueries();
  await Promise.all([
    queryClient.prefetchQuery(trpc.registrations.mine.queryOptions({ siteId })),
    queryClient.prefetchQuery(trpc.kyc.mine.queryOptions({ siteId })),
  ]);
  const t = await getTranslations("launch.mine");

  return (
    <>
      <PageHeader title={t("title")} description={t("description", { site: site.data.name })} />
      <HydrationBoundary state={dehydrate(queryClient)}>
        <RegistrationScreen siteId={siteId} slug={site.data.slug} />
      </HydrationBoundary>
    </>
  );
}
