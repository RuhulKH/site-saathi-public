import { PLOT_STATUSES, type PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { cn } from "@site-saathi/ui/lib/utils";
import { useId } from "react";
import { useTranslations } from "next-intl";

import { STATUS_MESSAGE_KEYS } from "@/i18n/status-keys";

import { StatusSwatch } from "./status-badge";

/**
 * Every status with its pattern, letter, and word; optional plot counts per status. `compact` leaves
 * out, below 768px, the statuses no plot has, so a phone keeps the plots near the top (spec 0009).
 */
export function StatusLegend({
  statuses = PLOT_STATUSES,
  counts,
  compact = false,
  className,
}: {
  statuses?: readonly PlotStatus[];
  counts?: Partial<Record<PlotStatus, number>>;
  compact?: boolean;
  className?: string;
}) {
  const t = useTranslations();
  const titleId = useId();

  return (
    <div data-slot="status-legend" className={cn("flex flex-col gap-3", className)}>
      <p id={titleId} className="text-sm font-semibold text-muted-foreground">
        {t("status.legendTitle")}
      </p>
      <ul aria-labelledby={titleId} className="flex flex-wrap gap-x-5 gap-y-3">
        {statuses.map((status) => {
          const count = counts?.[status];
          return (
            <li
              key={status}
              className={cn("flex items-center gap-2 text-base", compact && count === 0 && "max-md:hidden")}
            >
              <StatusSwatch status={status} className="size-7" />
              <span className="font-medium text-heading">{t(STATUS_MESSAGE_KEYS[status])}</span>
              {count !== undefined ? (
                <span className="text-sm text-muted-foreground tabular-nums">{t("status.legendCount", { count })}</span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
