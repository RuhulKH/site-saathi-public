import { PageHeader } from "@site-saathi/ui/components/app-shell";
import { buttonVariants } from "@site-saathi/ui/components/button";
import { ArrowLeftIcon, InfoIcon } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { getAccessMe } from "@/lib/server-api";

import { PrivacyContactCard } from "./privacy-contact-card";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Params = Promise<{ tenantId: string }>;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("sites.builderSettings");
  return { title: t("metaTitle") };
}

/**
 * Builder settings (spec 0017, AC-9): settings that apply to every site of one builder, starting with the DPDP privacy
 * contact the KYC consent notice names. For that builder's admins and the super admin; `tenant.edit_settings` is
 * checked again by every call.
 */
export default async function BuilderSettingsPage({ params }: { params: Params }) {
  const { tenantId } = await params;
  if (!UUID_PATTERN.test(tenantId)) notFound();
  const me = await getAccessMe();
  if (!me.ok) redirect("/login");
  const tenant = me.data.tenants.find((candidate) => candidate.id === tenantId);
  const isAdmin = tenant?.roles.includes("builder_admin") ?? false;
  if (!isAdmin && !me.data.isSuperAdmin) notFound();
  const t = await getTranslations("sites.builderSettings");

  return (
    <>
      <PageHeader
        title={t("title")}
        description={tenant ? t("description", { builder: tenant.name }) : undefined}
        actions={
          <Link href="/sites" className={buttonVariants({ variant: "outline" })}>
            <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
            {t("back")}
          </Link>
        }
      />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <PrivacyContactCard tenantId={tenantId} />
        <aside
          aria-labelledby="privacy-about"
          className="flex flex-col gap-3 self-start rounded-xl border bg-card p-6 shadow-card"
        >
          <h2 id="privacy-about" className="flex items-center gap-2 text-base font-semibold text-heading">
            <InfoIcon className="size-5 text-primary" aria-hidden="true" />
            {t("about.title")}
          </h2>
          <ul className="flex list-disc flex-col gap-2 pl-5 text-sm text-foreground">
            <li>{t("about.notice")}</li>
            <li>{t("about.requests")}</li>
            <li>{t("about.board")}</li>
          </ul>
        </aside>
      </div>
    </>
  );
}
