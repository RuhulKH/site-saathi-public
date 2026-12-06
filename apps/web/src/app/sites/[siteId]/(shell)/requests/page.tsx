import { isAllowed } from "@site-saathi/api/access/policy";
import { PageHeader } from "@site-saathi/ui/components/app-shell";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { ForbiddenView } from "@/components/access/access-views";
import { getAccessMe, getSite } from "@/lib/server-api";
import { siteAccessOf } from "@/lib/site-access";

import { RequestsScreen } from "./requests-screen";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("requests");
  return { title: t("metaTitle") };
}

/**
 * Requests (spec 0014, AC-9), for every role with `request.view`: requests for Reserved and Owner share plots, each
 * role seeing the ones the server allows. `requests.list` and `requests.decide` check their own actions; this page
 * only hides the screen.
 */
export default async function RequestsPage({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  // Both calls are shared with the site layout (React cache), which already checked access.
  const [site, me] = await Promise.all([getSite(siteId), getAccessMe()]);
  if (!site.ok || !me.ok) notFound();
  if (!isAllowed(siteAccessOf(me.data, siteId).actions["request.view"] ?? "none"))
    return <ForbiddenView reason="no_permission" />;
  const t = await getTranslations("requests");

  return (
    <>
      <PageHeader title={t("title")} description={t("description", { site: site.data.name })} />
      <RequestsScreen siteId={siteId} />
    </>
  );
}
