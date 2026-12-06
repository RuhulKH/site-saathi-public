import { Badge } from "@site-saathi/ui/components/badge";
import { Wordmark } from "@site-saathi/ui/components/wordmark";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { ActionsSection } from "./_parts/actions-section";
import { DataViewsSection } from "./_parts/data-views-section";
import { FoundationsSection } from "./_parts/foundations-section";
import { InputsSection } from "./_parts/inputs-section";
import { LiveFormSection } from "./_parts/live-form-section";
import { OverlaysSection } from "./_parts/overlays-section";
import { ShellSection } from "./_parts/shell-section";
import { StatusSection } from "./_parts/status-section";
import { TilesSection } from "./_parts/tiles-section";

const CONTENTS = [
  { id: "foundations", key: "sections.foundations" },
  { id: "actions", key: "sections.actions" },
  { id: "inputs", key: "sections.inputs" },
  { id: "live-form", key: "sections.liveForm" },
  { id: "data-views", key: "sections.dataViews" },
  { id: "overlays", key: "sections.overlays" },
  { id: "shell", key: "sections.shell" },
  { id: "status", key: "sections.status" },
  { id: "tiles", key: "sections.tiles" },
] as const;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("dev.gallery");
  return { title: t("metaTitle") };
}

/** Every foundation component in every state (spec 0002, AC-8). Development only. */
export default async function GalleryPage() {
  const t = await getTranslations("dev.gallery");

  return (
    <div className="mx-auto flex w-full max-w-[100rem] gap-10 px-4 py-8 md:px-8">
      <nav aria-label={t("contents")} className="sticky top-8 hidden h-fit w-52 shrink-0 flex-col gap-3 xl:flex">
        <Wordmark />
        <p className="text-sm font-semibold text-muted-foreground">{t("contents")}</p>
        <ul className="flex flex-col gap-1">
          {CONTENTS.map((item) => (
            <li key={item.id}>
              <a
                href={`#${item.id}`}
                className="focus-ring flex h-hit items-center rounded-lg px-3 text-base text-foreground hover:bg-muted hover:text-heading"
              >
                {t(item.key)}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <main id="main" className="flex min-w-0 flex-1 flex-col gap-16">
        <header className="flex flex-col gap-3">
          <Wordmark className="xl:hidden" />
          <Badge variant="warning" className="w-fit">
            {t("eyebrow")}
          </Badge>
          <h1 className="text-3xl font-bold tracking-tight">{t("title")}</h1>
          <p className="max-w-3xl text-lg text-muted-foreground">{t("description")}</p>
        </header>

        <FoundationsSection />
        <ActionsSection />
        <InputsSection />
        <LiveFormSection />
        <DataViewsSection />
        <OverlaysSection />
        <ShellSection />
        <StatusSection />
        <TilesSection />
      </main>
    </div>
  );
}
