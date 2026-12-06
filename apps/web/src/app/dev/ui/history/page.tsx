import { PageHeader } from "@site-saathi/ui/components/app-shell";
import { getTranslations } from "next-intl/server";

import { AuditHistoryAbout } from "@/components/domain/audit-history-about";

import { ShellDemo } from "../shell/shell-demo";
import { HistoryPreview, type PreviewState } from "./history-preview";

const STATES: readonly PreviewState[] = ["ready", "loading", "empty", "error"];

/** The History page (spec 0006) on sample entries, inside the real shell. `?state=` shows loading, empty, or error. */
export default async function HistoryPreviewPage({ searchParams }: { searchParams: Promise<{ state?: string }> }) {
  const { state } = await searchParams;
  const t = await getTranslations("audit");
  return (
    <ShellDemo role={null}>
      <PageHeader title={t("page.plot.title")} description={t("page.plot.description")} />
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <HistoryPreview state={STATES.find((candidate) => candidate === state) ?? "ready"} />
        <AuditHistoryAbout />
      </div>
    </ShellDemo>
  );
}
