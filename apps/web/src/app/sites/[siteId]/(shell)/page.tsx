import { redirect } from "next/navigation";

import { siteHref } from "@/components/shell/nav-config";
import { siteStartOf } from "@/lib/landing";
import { getAccessMe } from "@/lib/server-api";
import { siteAccessOf } from "@/lib/site-access";

/** A site's own URL opens its first screen for the caller's roles there (spec 0009, AC-17). */
export default async function SitePage({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  // Shared with the site layout (React cache), which already checked access.
  const me = await getAccessMe();
  redirect(siteHref(siteId, siteStartOf(me.ok ? siteAccessOf(me.data, siteId).roles : [])));
}
