import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { cn } from "@site-saathi/ui/lib/utils";

import { StatusSwatch } from "./status-badge";

/**
 * A dashboard count: a label, a big number, and an optional line under it. A status count carries
 * the status swatch and letter, so it never relies on color alone.
 */
export function CountTile({
  label,
  count,
  status,
  detail,
  className,
}: {
  label: string;
  count: number;
  status?: PlotStatus;
  detail?: string;
  className?: string;
}) {
  return (
    <div
      data-slot="count-tile"
      className={cn("flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-card", className)}
    >
      <dt className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
        {status ? <StatusSwatch status={status} className="size-5 text-xs" /> : null}
        {label}
      </dt>
      <dd className="flex flex-col gap-0.5">
        <span className="text-3xl leading-none font-bold text-heading tabular-nums">{count}</span>
        {detail ? <span className="text-sm text-muted-foreground">{detail}</span> : null}
      </dd>
    </div>
  );
}
