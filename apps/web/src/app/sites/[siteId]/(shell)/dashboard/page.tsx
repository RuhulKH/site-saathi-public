import { isAllowed } from "@site-saathi/api/access/policy";
import { PageHeader } from "@site-saathi/ui/components/app-shell";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { getAccessMe, getSite } from "@/lib/server-api";
import { siteAccessOf } from "@/lib/site-access";

import { DashboardLive } from "./dashboard-live";
import { SiteDetails } from "./site-details";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("dashboard");
  return { title: t("metaTitle") };
}

/**
 * The site's dashboard (spec 0005, AC-12): live plot counts and the holds and bookings list, beside
 * the site details. #26 builds the full live dashboard on it.
 */
export default async function DashboardPage({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  // Both calls are shared with the site layout (React cache), which already checked access.
  const [site, me] = await Promise.all([getSite(siteId), getAccessMe()]);
  if (!site.ok) notFound();
  const { actions, roles } = me.ok ? siteAccessOf(me.data, siteId) : { actions: {}, roles: [] };
  const t = await getTranslations("dashboard");

  return (
    <>
      <PageHeader title={site.data.name} description={t("description", { builder: site.data.tenant.name })} />
      {/* The list needs the width: the site details sit beside it only on wide screens. */}
      <div className="grid items-start gap-6 2xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <DashboardLive
          siteId={siteId}
          canViewHolds={isAllowed(actions["hold.view"] ?? "none")}
          canViewBookings={isAllowed(actions["booking.view"] ?? "none")}
          canOpenCounter={actions["booking.create"] === "all"}
          canViewHistory={actions["audit.view"] === "all"}
        />
        <SiteDetails siteId={siteId} roles={roles} isSuperAdmin={me.ok && me.data.isSuperAdmin} />
      </div>
    </>
  );
}
