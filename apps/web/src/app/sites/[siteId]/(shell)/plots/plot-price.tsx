"use client";

import type { BoardPlot } from "@site-saathi/api/modules/plots/service";
import { centiOf, isPriced, priceOf } from "@site-saathi/api/modules/prices/pricing";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";
import type { inferRouterOutputs } from "@trpc/server";
import { useTranslations } from "next-intl";
import { useId } from "react";

import { PriceBreakup } from "@/components/domain/price-breakup";

/** The list in force, as `prices.current` sends it; undefined while it loads. */
export type CurrentList = inferRouterOutputs<AppRouter>["prices"]["current"]["list"] | undefined;

/**
 * The plot panel's Price section (spec 0010, AC-9): for an Available, Held, or Reserved plot, its
 * breakup under the list in force, priced in the browser with the server's own `priceOf`. Owner share,
 * Not for sale, and Blocked plots show none; a booked plot's sale price comes from its booking.
 */
export function PlotPrice({ plot, status, list }: { plot: BoardPlot; status: PlotStatus; list: CurrentList }) {
  const t = useTranslations("prices");
  const titleId = useId();
  if (!isPriced(status)) return null;

  let body: React.ReactNode;
  if (list === undefined) {
    body = <Skeleton className="h-24 rounded-lg" />;
  } else if (list === null) {
    body = <p className="text-muted-foreground">{t("breakup.notSet")}</p>;
  } else {
    const price = priceOf(list, { ...plot, areaCenti: centiOf(plot.areaSqft) });
    body = price.ok ? (
      <PriceBreakup lines={price.lines} totalPaise={price.listPricePaise} />
    ) : (
      <p className="text-muted-foreground">{t("breakup.unavailable")}</p>
    );
  }

  return (
    <section aria-labelledby={titleId} className="mt-5 flex flex-col gap-1">
      <h3 id={titleId} className="text-base font-semibold text-heading">
        {t("breakup.title")}
      </h3>
      {body}
    </section>
  );
}
