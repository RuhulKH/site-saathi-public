import { PageHeader } from "@site-saathi/ui/components/app-shell";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@site-saathi/ui/components/empty";
import { MapPinnedIcon } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";

import { AllSitesList } from "@/components/access/all-sites-list";
import { NewSiteButton } from "@/components/access/new-site-dialog";
import { BuilderSites, SiteCard } from "@/components/access/site-card";
import { ROLE_MESSAGE_KEYS } from "@/i18n/access-keys";
import { getAccessMe } from "@/lib/server-api";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("access.picker");
  return { title: t("metaTitle") };
}

/**
 * The site picker (AC-19): the user's sites grouped by builder; every live site for the super admin.
 * Builder admins and the super admin also get New site (spec 0007, AC-1).
 */
export default async function SitePickerPage() {
  const me = await getAccessMe();
  if (!me.ok) redirect("/login");
  const t = await getTranslations("access");
  const tSites = await getTranslations("sites");
  const format = await getFormatter();

  if (me.data.isSuperAdmin) {
    return (
      <>
        <PageHeader
          title={t("picker.allTitle")}
          description={t("picker.allDescription")}
          actions={<NewSiteButton builders={[]} isSuperAdmin />}
        />
        <AllSitesList />
      </>
    );
  }
  // `site.create` is a tenant action for builder admins of an active builder.
  const administered = me.data.tenants
    .filter((tenant) => tenant.status === "active" && tenant.roles.includes("builder_admin"))
    .map((tenant) => ({ id: tenant.id, name: tenant.name }));
  // A builder admin with no site yet still lands here, to create the first one.
  if (me.data.sites.length === 0 && administered.length === 0) redirect("/no-access");
  const newSite = administered.length > 0 ? <NewSiteButton builders={administered} isSuperAdmin={false} /> : undefined;

  const groups = me.data.tenants
    .map((tenant) => ({ tenant, sites: me.data.sites.filter((site) => site.tenantId === tenant.id) }))
    .filter((group) => group.sites.length > 0);

  return (
    <>
      <PageHeader title={t("picker.title")} description={t("picker.description")} actions={newSite} />
      {groups.length === 0 ? (
        <Empty className="rounded-xl border bg-card shadow-card">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <MapPinnedIcon aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{tSites("emptyTitle")}</EmptyTitle>
            <EmptyDescription>{tSites("emptyDescription")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : null}
      <div className="flex flex-col gap-8">
        {groups.map(({ tenant, sites }) => (
          <BuilderSites
            key={tenant.id}
            tenant={tenant}
            count={sites.length}
            showSettings={tenant.roles.includes("builder_admin")}
          >
            {sites.map((site) => (
              <li key={site.id}>
                <SiteCard
                  id={site.id}
                  name={site.name}
                  detail={t("picker.yourRoles", {
                    roles: format.list(site.roles.map((role) => t(ROLE_MESSAGE_KEYS[role]))),
                  })}
                />
              </li>
            ))}
          </BuilderSites>
        ))}
      </div>
    </>
  );
}
