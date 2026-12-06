import { cn } from "@site-saathi/ui/lib/utils";
import { useTranslations } from "next-intl";

import { MoneyText } from "@/components/domain/money-text";
import { StatusLegend } from "@/components/domain/status-legend";

import { GallerySection, Specimen } from "./gallery-section";

// Token names are identifiers, not copy. The classes stay literal so Tailwind generates them.
const COLOR_GROUPS = [
  {
    key: "brand",
    swatches: [
      { token: "--primary", className: "bg-primary" },
      { token: "--background", className: "bg-background" },
      { token: "--card", className: "bg-card" },
      { token: "--foreground", className: "bg-foreground" },
      { token: "--heading", className: "bg-heading" },
      { token: "--muted-foreground", className: "bg-muted-foreground" },
      { token: "--border", className: "bg-border" },
      { token: "--input", className: "bg-input" },
    ],
  },
  {
    key: "actions",
    swatches: [
      { token: "--primary-hover", className: "bg-primary-hover" },
      { token: "--claim", className: "bg-claim" },
      { token: "--secondary", className: "bg-secondary" },
      { token: "--accent", className: "bg-accent" },
    ],
  },
  {
    key: "feedback",
    swatches: [
      { token: "--destructive", className: "bg-destructive" },
      { token: "--warning", className: "bg-warning" },
      { token: "--success", className: "bg-success" },
      { token: "--info", className: "bg-info" },
      { token: "--destructive-surface", className: "bg-destructive-surface" },
      { token: "--warning-surface", className: "bg-warning-surface" },
      { token: "--success-surface", className: "bg-success-surface" },
      { token: "--info-surface", className: "bg-info-surface" },
    ],
  },
  {
    key: "plot",
    swatches: [
      { token: "--plot-outline", className: "bg-plot-outline" },
      { token: "--sidebar", className: "bg-sidebar" },
      { token: "--sidebar-accent", className: "bg-sidebar-accent" },
    ],
  },
] as const;

const GROUP_TITLES = {
  brand: "colorGroups.brand",
  actions: "colorGroups.actions",
  feedback: "colorGroups.feedback",
  plot: "colorGroups.plot",
} as const;

export function FoundationsSection() {
  const t = useTranslations("dev.foundations");
  const g = useTranslations("dev.gallery");

  return (
    <GallerySection id="foundations" title={g("sections.foundations")}>
      <Specimen title={t("colors")}>
        <div className="flex flex-col gap-5">
          {COLOR_GROUPS.map((group) => (
            <div key={group.key} className="flex flex-col gap-2">
              <p className="text-sm font-semibold text-muted-foreground">{t(GROUP_TITLES[group.key])}</p>
              <ul className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
                {group.swatches.map((swatch) => (
                  <li key={swatch.token} className="flex flex-col gap-1.5">
                    <span className={cn("h-14 rounded-lg border", swatch.className)} />
                    <code className="truncate text-sm text-heading">{swatch.token}</code>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <StatusLegend className="rounded-xl border bg-card p-4" />
        </div>
      </Specimen>

      <Specimen title={t("type")}>
        <div className="flex flex-col gap-4 rounded-xl border bg-card p-5">
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <MoneyText paise={1_00_000_00n} className="text-amount text-heading" />
            <span className="text-sm text-muted-foreground">{t("typeSamples.amount")}</span>
          </div>
          <p className="text-3xl font-bold tracking-tight text-heading">{t("typeSamples.h1")}</p>
          <p className="text-2xl font-bold tracking-tight text-heading">{t("typeSamples.h2")}</p>
          <p className="text-lg font-semibold text-heading">{t("typeSamples.h3")}</p>
          <p className="text-base">{t("typeSamples.body")}</p>
          <p className="text-sm text-muted-foreground">{t("typeSamples.secondary")}</p>
          <p className="text-xs text-muted-foreground">{t("typeSamples.legal")}</p>
        </div>
      </Specimen>

      <Specimen title={t("shape")}>
        <div className="flex flex-wrap items-end gap-6">
          <div className="flex flex-col gap-2">
            <span className="h-hit w-40 rounded-lg border border-input bg-card" />
            <span className="text-sm text-muted-foreground">{t("shapeSamples.control")}</span>
          </div>
          <div className="flex flex-col gap-2">
            <span className="h-24 w-40 rounded-xl border bg-card shadow-card" />
            <span className="text-sm text-muted-foreground">{t("shapeSamples.card")}</span>
          </div>
          <div className="flex flex-col gap-2">
            <span className="size-hit rounded-lg border-2 border-dashed border-primary" />
            <span className="text-sm text-muted-foreground">{t("shapeSamples.hit")}</span>
          </div>
        </div>
      </Specimen>
    </GallerySection>
  );
}
