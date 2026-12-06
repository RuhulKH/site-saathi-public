import { PLOT_STATUS_META, type PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { cn } from "@site-saathi/ui/lib/utils";
import { useTranslations } from "next-intl";

import { STATUS_MESSAGE_KEYS } from "@/i18n/status-keys";

/** The status fill and pattern with its letter on top. Decorative: pair it with the word. */
export function StatusSwatch({ status, className }: { status: PlotStatus; className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-plot-status={status}
      className={cn(
        "plot-surface inline-flex size-6 shrink-0 items-center justify-center rounded-md text-sm leading-none font-bold",
        className,
      )}
    >
      {PLOT_STATUS_META[status].letter}
    </span>
  );
}

/** A plot status as swatch, letter, and word, so it never relies on color alone. */
export function StatusBadge({ status, className }: { status: PlotStatus; className?: string }) {
  const t = useTranslations();
  return (
    <span
      data-slot="status-badge"
      className={cn(
        "inline-flex h-8 w-fit shrink-0 items-center gap-2 rounded-lg border bg-card pr-3 pl-1 text-sm font-semibold whitespace-nowrap text-heading",
        className,
      )}
    >
      <StatusSwatch status={status} />
      {t(STATUS_MESSAGE_KEYS[status])}
    </span>
  );
}
