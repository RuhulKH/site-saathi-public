import { PageHeader } from "@site-saathi/ui/components/app-shell";
import { buttonVariants } from "@site-saathi/ui/components/button";
import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { HistoryIcon } from "lucide-react";
import type { Metadata, Route } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { getAccessMe, getSite, serverQueries } from "@/lib/server-api";
import { siteAccessOf } from "@/lib/site-access";

import { ProfileScreen } from "./profile-screen";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("siteProfile.page");
  return { title: t("metaTitle") };
}

/**
 * The Site profile (spec 0012, AC-1): the status path with the admin's moves, then the site's record, for every
 * site role. `sites.profile` leaves out the owners and the admin's checks for callers without them; this page
 * only decides whether the moves show, and whether Site history (spec 0013) is linked, for `audit.view` holders.
 */
export default async function SiteProfilePage({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  // Both calls are shared with the site layout (React cache), which already checked access.
  const [site, me] = await Promise.all([getSite(siteId), getAccessMe()]);
  if (!site.ok || !me.ok) notFound();
  const access = siteAccessOf(me.data, siteId);

  const { queryClient, trpc } = await serverQueries();
  await queryClient.prefetchQuery(trpc.sites.profile.queryOptions({ siteId }));
  const t = await getTranslations("siteProfile.page");

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description", { site: site.data.name })}
        actions={
          access.actions["audit.view"] === "all" ? (
            <Link
              href={`/sites/${siteId}/history/site/${siteId}` as Route}
              className={buttonVariants({ variant: "outline" })}
            >
              <HistoryIcon data-icon="inline-start" aria-hidden="true" />
              {t("history")}
            </Link>
          ) : null
        }
      />
      <HydrationBoundary state={dehydrate(queryClient)}>
        <ProfileScreen siteId={siteId} canMove={access.actions["site.change_status"] === "all"} />
      </HydrationBoundary>
    </>
  );
}
