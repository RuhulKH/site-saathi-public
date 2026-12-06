"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { PlotTile } from "@/components/domain/plot-tile";

import { FIVE_HUNDRED_PLOTS } from "../sample-data";
import { GallerySection } from "./gallery-section";

/** 500 tappable tiles: the low end phone scroll check (AC-11) runs against this grid. */
export function TilesSection() {
  const t = useTranslations("dev.tiles");
  const g = useTranslations("dev.gallery");
  const [selected, setSelected] = useState<string | null>(null);

  return (
    <GallerySection id="tiles" title={g("sections.tiles")} description={t("description")}>
      <p aria-live="polite" className="text-base font-semibold text-heading">
        {selected ? t("selected", { number: selected }) : t("noneSelected")}
      </p>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(3.5rem,1fr))] gap-1.5">
        {FIVE_HUNDRED_PLOTS.map((plot) => (
          <li key={plot.number}>
            <PlotTile
              number={plot.number}
              status={plot.status}
              selected={selected === plot.number}
              onSelect={() => setSelected(plot.number)}
              className="w-full"
            />
          </li>
        ))}
      </ul>
    </GallerySection>
  );
}
