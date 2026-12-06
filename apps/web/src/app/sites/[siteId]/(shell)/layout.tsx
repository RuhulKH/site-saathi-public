import { redirect } from "next/navigation";

import { AppFrame } from "@/components/shell/app-frame";
import { getAccessMe, getSite } from "@/lib/server-api";
import { siteAccessOf } from "@/lib/site-access";

/**
 * The app shell around a site's screens. The parent layout already resolved access; both reads are
 * React cache()d, so this costs no second request.
 */
export default async function SiteShellLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ siteId: string }>;
}) {
  const { siteId } = await params;
  const [me, site] = await Promise.all([getAccessMe(), getSite(siteId)]);
  if (!me.ok || !site.ok) redirect("/login");

  const { actions } = siteAccessOf(me.data, siteId);

  return (
    <AppFrame
      site={{ id: site.data.id, name: site.data.name }}
      sites={me.data.sites}
      tenants={me.data.tenants}
      isSuperAdmin={me.data.isSuperAdmin}
      actions={actions}
    >
      {children}
    </AppFrame>
  );
}
