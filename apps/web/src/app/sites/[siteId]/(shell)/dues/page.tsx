import { PageHeader } from "@site-saathi/ui/components/app-shell";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { ForbiddenView } from "@/components/access/access-views";
import { getAccessMe, getSite } from "@/lib/server-api";
import { siteAccessOf } from "@/lib/site-access";

import { DuesScreen } from "./dues-screen";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("dues");
  return { title: t("metaTitle") };
}

/**
 * The Dues page (spec 0011, AC-14), for `dues.view` holders (builder admins, staff, accountants): what buyers
 * owe on the site, overdue first. `dues.list` checks its own action; this page only hides the screen.
 */
export default async function DuesPage({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  // Both calls are shared with the site layout (React cache), which already checked access.
  const [site, me] = await Promise.all([getSite(siteId), getAccessMe()]);
  if (!site.ok || !me.ok) notFound();
  if (siteAccessOf(me.data, siteId).actions["dues.view"] !== "all") return <ForbiddenView reason="no_permission" />;
  const t = await getTranslations("dues");

  return (
    <>
      <PageHeader title={t("title")} description={t("description", { site: site.data.name })} />
      <DuesScreen siteId={siteId} />
    </>
  );
}
