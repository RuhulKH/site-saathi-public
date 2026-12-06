import { PageHeader } from "@site-saathi/ui/components/app-shell";
import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { ForbiddenView } from "@/components/access/access-views";
import { getAccessMe, getSite, serverQueries, type AccessMe } from "@/lib/server-api";
import { siteAccessOf } from "@/lib/site-access";

import { LaunchScreen } from "./launch-screen";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("launch.page");
  return { title: t("metaTitle") };
}

/** Where a builder admin (or the super admin) sets the builder's privacy contact (spec 0017, AC-9), else null. */
function builderSettingsHrefOf(me: AccessMe, siteId: string) {
  const tenantId = me.sites.find((site) => site.id === siteId)?.tenantId;
  if (!tenantId) return null;
  const admin = me.tenants.find((tenant) => tenant.id === tenantId)?.roles.includes("builder_admin") ?? false;
  return admin || me.isSuperAdmin ? `/builders/${tenantId}/settings` : null;
}

/**
 * The Launch page (spec 0018, AC-1, AC-10 to AC-15), for `launch.view` holders: builder admins set up and publish the
 * launch, and they and site staff register buyers and take fees. The procedures check their actions on their own;
 * this page only hides the screen.
 */
export default async function LaunchPage({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  // Both calls are shared with the site layout (React cache), which already checked access.
  const [site, me] = await Promise.all([getSite(siteId), getAccessMe()]);
  if (!site.ok || !me.ok) notFound();
  const { actions } = siteAccessOf(me.data, siteId);
  if (actions["launch.view"] !== "all") return <ForbiddenView reason="no_permission" />;

  const { queryClient, trpc } = await serverQueries();
  await queryClient.prefetchQuery(trpc.launches.get.queryOptions({ siteId }));
  const t = await getTranslations("launch.page");

  return (
    <>
      <PageHeader title={t("title")} description={t("description", { site: site.data.name })} />
      <HydrationBoundary state={dehydrate(queryClient)}>
        <LaunchScreen
          siteId={siteId}
          canManage={actions["launch.manage"] === "all"}
          canRegister={actions["registration.create"] === "all"}
          canTakeFee={actions["payment.record"] === "all"}
          canEditKyc={actions["customer.edit_kyc"] === "all"}
          builderSettingsHref={builderSettingsHrefOf(me.data, siteId)}
        />
      </HydrationBoundary>
    </>
  );
}
