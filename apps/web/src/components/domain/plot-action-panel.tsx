"use client";

import type { BoardPlot } from "@site-saathi/api/modules/plots/service";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@site-saathi/ui/components/sheet";
import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { useTranslations } from "next-intl";

import { FACING_MESSAGE_KEYS } from "@/i18n/booking-keys";

import { AreaText } from "./area-text";
import { StatusBadge } from "./status-badge";

export type PanelPlot = Pick<BoardPlot, "number" | "widthFt" | "depthFt" | "areaSqft" | "facing"> & {
  status: PlotStatus;
};

type PlotActionPanelProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The plot shown; keep the last one while the panel closes, so it does not empty mid animation. */
  plot: PanelPlot | null;
  /** What this viewer sees about the plot beyond its facts: a buyer, an alert, a confirmation. */
  children?: React.ReactNode;
  /** Only the actions the viewer's role allows (spec 0005, AC-17). */
  actions?: React.ReactNode;
  /**
   * Leaves focus where it is and the page usable behind the panel: a search that opened it keeps
   * typing (spec 0009, AC-6). Otherwise opening moves focus into the panel.
   */
  keepFocus?: boolean;
  /** Puts focus somewhere else when the panel closes, instead of back where it came from (the map, AC-19). */
  returnFocus?: () => void;
};

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg bg-muted px-3 py-2.5">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-base font-semibold text-heading">{children}</dd>
    </div>
  );
}

/**
 * One plot's details and the viewer's actions (spec 0005): a bottom sheet under 768px, a side panel
 * from 768px. The status board opens it now; the map viewer (#9) reuses it.
 */
export function PlotActionPanel({
  open,
  onOpenChange,
  plot,
  children,
  actions,
  keepFocus = false,
  returnFocus,
}: PlotActionPanelProps) {
  const t = useTranslations("booking");

  return (
    <Sheet open={open} onOpenChange={onOpenChange} modal={!keepFocus}>
      <SheetContent
        closeLabel={t("panel.close")}
        initialFocus={!keepFocus}
        finalFocus={
          returnFocus
            ? () => {
                returnFocus();
                return false;
              }
            : true
        }
      >
        {plot ? (
          <>
            <SheetHeader>
              <SheetTitle>{t("plotNumber", { number: plot.number })}</SheetTitle>
              <SheetDescription>{t("panel.details")}</SheetDescription>
            </SheetHeader>
            <SheetBody>
              <dl className="grid grid-cols-2 gap-2">
                <Fact label={t("panel.status")}>
                  <StatusBadge status={plot.status} className="mt-0.5" />
                </Fact>
                <Fact label={t("panel.area")}>
                  <AreaText sqFt={plot.areaSqft} />
                </Fact>
                <Fact label={t("panel.size")}>
                  {plot.widthFt !== null && plot.depthFt !== null ? (
                    <span className="tabular-nums">{t("plotSize", { width: plot.widthFt, depth: plot.depthFt })}</span>
                  ) : (
                    <span className="font-normal text-muted-foreground">{t("panel.notSet")}</span>
                  )}
                </Fact>
                <Fact label={t("panel.facing")}>
                  {plot.facing ? (
                    t(FACING_MESSAGE_KEYS[plot.facing])
                  ) : (
                    <span className="font-normal text-muted-foreground">{t("panel.notSet")}</span>
                  )}
                </Fact>
              </dl>
              {children}
            </SheetBody>
            {/* Wraps, so a role with several actions never runs out of the side panel. */}
            {actions ? <SheetFooter className="md:flex-wrap">{actions}</SheetFooter> : null}
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
