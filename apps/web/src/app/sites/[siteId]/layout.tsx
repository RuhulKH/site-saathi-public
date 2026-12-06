import { notFound, redirect } from "next/navigation";

import { ForbiddenView, SuspendedView } from "@/components/access/access-views";
import { StatusFrame } from "@/components/shell/status-frame";
import { getAccessMe, getSite } from "@/lib/server-api";

/**
 * Every screen of one site (AC-20). Access is resolved on the server: an unknown or removed site is
 * the not found page, a refused one the forbidden or suspended screen. Layouts do not run again on
 * client navigation, so each page still reads through site procedures, which check on their own.
 * The screens sit in `(shell)` inside the app shell; the map editor (spec 0007) sits in `(editor)`,
 * full screen.
 */
export default async function SiteLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ siteId: string }>;
}) {
  const { siteId } = await params;
  const [me, site] = await Promise.all([getAccessMe(), getSite(siteId)]);
  if (!me.ok || (!site.ok && site.code === "UNAUTHORIZED")) redirect("/login");

  if (!site.ok) {
    if (site.code === "NOT_FOUND") notFound();
    return (
      <StatusFrame>
        {site.reason === "tenant_suspended" ? <SuspendedView /> : <ForbiddenView reason={site.reason} />}
      </StatusFrame>
    );
  }

  return children;
}
