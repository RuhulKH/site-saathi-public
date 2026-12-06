import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { ForbiddenView } from "@/components/access/access-views";
import { MapEditorScreen } from "@/components/map-editor/map-editor";
import { siteHref } from "@/components/shell/nav-config";
import { StatusFrame } from "@/components/shell/status-frame";
import { getAccessMe, getSite } from "@/lib/server-api";
import { siteAccessOf } from "@/lib/site-access";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("mapEditor");
  return { title: t("metaTitle") };
}

/**
 * The map editor (spec 0007, AC-19): full screen, outside the app shell. The site layout checked the
 * site; every editor procedure checks `site.edit` on its own.
 */
export default async function MapEditorPage({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  // Both calls are shared with the site layout (React cache), which already checked access.
  const [site, me] = await Promise.all([getSite(siteId), getAccessMe()]);
  if (!site.ok || !me.ok) notFound();
  if (siteAccessOf(me.data, siteId).actions["site.edit"] !== "all") {
    return (
      <StatusFrame>
        <ForbiddenView reason="no_permission" />
      </StatusFrame>
    );
  }

  return <MapEditorScreen siteId={siteId} siteName={site.data.name} mapHref={siteHref(siteId, "map")} />;
}
