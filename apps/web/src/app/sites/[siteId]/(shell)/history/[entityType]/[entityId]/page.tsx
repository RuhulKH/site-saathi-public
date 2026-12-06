import { isHistoryEntityType } from "@site-saathi/api/audit/entity-types";
import { PageHeader } from "@site-saathi/ui/components/app-shell";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { AuditHistory } from "@/components/domain/audit-history";
import { AuditHistoryAbout } from "@/components/domain/audit-history-about";
import { AUDIT_PAGE_KEYS } from "@/i18n/audit-keys";

/** What `audit.history` accepts as an id (z.uuid()); anything else names no record. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Params = Promise<{ siteId: string; entityType: string; entityId: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { entityType } = await params;
  if (!isHistoryEntityType(entityType)) return {};
  const t = await getTranslations("audit");
  return { title: t(AUDIT_PAGE_KEYS[entityType].metaTitle) };
}

/**
 * The history of one plot, booking, payment, or the site itself (spec 0006, AC-10; spec 0013). The
 * site layout checked the site; `audit.history` checks `audit.view`, and a refusal swaps the frame for
 * the forbidden or not found view. #7 links here from the plot panel, the booking rows, and the
 * receipt page, and the Site profile links to the site's own.
 */
export default async function HistoryPage({ params }: { params: Params }) {
  const { siteId, entityType, entityId } = await params;
  if (!isHistoryEntityType(entityType) || !UUID_PATTERN.test(entityId)) notFound();
  const t = await getTranslations("audit");
  const keys = AUDIT_PAGE_KEYS[entityType];

  return (
    <>
      <PageHeader title={t(keys.title)} description={t(keys.description)} />
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <AuditHistory siteId={siteId} entityType={entityType} entityId={entityId} />
        <AuditHistoryAbout />
      </div>
    </>
  );
}
