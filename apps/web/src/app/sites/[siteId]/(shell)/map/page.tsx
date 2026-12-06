import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { ForbiddenView } from "@/components/access/access-views";
import { getAccessMe, getSite } from "@/lib/server-api";
import { siteAccessOf } from "@/lib/site-access";

import { MapOverview } from "./map-overview";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("map");
  return { title: t("metaTitle") };
}

/**
 * The map page (spec 0007, AC-19), for builder admins: the published version, the draft's state, and
 * the actions that fit. The procedures check `site.edit` on their own; this page only hides the screen.
 */
export default async function MapPage({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  // Both calls are shared with the site layout (React cache), which already checked access.
  const [site, me] = await Promise.all([getSite(siteId), getAccessMe()]);
  if (!site.ok || !me.ok) notFound();
  if (siteAccessOf(me.data, siteId).actions["site.edit"] !== "all") return <ForbiddenView reason="no_permission" />;

  return <MapOverview siteId={siteId} siteName={site.data.name} />;
}
