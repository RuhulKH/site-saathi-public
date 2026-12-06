import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { Wordmark } from "@site-saathi/ui/components/wordmark";
import { MapPinnedIcon, ShieldCheckIcon, WalletIcon } from "lucide-react";
import { getTranslations } from "next-intl/server";

const POINTS = [
  { key: "points.map", icon: MapPinnedIcon },
  { key: "points.launch", icon: ShieldCheckIcon },
  { key: "points.money", icon: WalletIcon },
] as const;

// A decorative slice of a launch map in the real status fills and patterns.
const ART: PlotStatus[] = [
  "booked",
  "booked",
  "held",
  "available",
  "available",
  "reserved",
  "booked",
  "held",
  "available",
  "available",
  "owner_share",
  "reserved",
  "available",
  "available",
  "available",
  "booked",
  "owner_share",
  "not_for_sale",
  "available",
  "booked",
  "held",
  "available",
  "blocked",
  "not_for_sale",
];

export async function BrandPanel() {
  const t = await getTranslations("auth.brand");

  return (
    <aside
      data-surface="navy"
      className="relative hidden flex-col justify-between gap-12 overflow-hidden p-10 md:flex xl:p-14"
    >
      <Wordmark />

      <div className="flex flex-col gap-8">
        <p className="max-w-md text-3xl leading-tight font-bold text-heading">{t("headline")}</p>
        <ul className="flex max-w-md flex-col gap-4">
          {POINTS.map(({ key, icon: Icon }) => (
            <li key={key} className="flex items-start gap-3">
              <span
                aria-hidden="true"
                className="inline-flex size-10 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-sidebar-accent-foreground"
              >
                <Icon className="size-5" />
              </span>
              <span className="pt-2 text-base">{t(key)}</span>
            </li>
          ))}
        </ul>
      </div>

      <div aria-hidden="true" className="grid max-w-sm grid-cols-6 gap-1.5 opacity-90">
        {ART.map((status, index) => (
          <span key={index} data-plot-status={status} className="plot-surface aspect-square rounded-md" />
        ))}
      </div>
    </aside>
  );
}
