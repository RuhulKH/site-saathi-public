import { formatMoney } from "@site-saathi/i18n/format";
import { cn } from "@site-saathi/ui/lib/utils";

/** The counter's big amount: 40px, bold, tabular, full form, with a caption under it. */
export function AmountDisplay({
  paise,
  caption,
  className,
}: {
  paise: bigint | number;
  caption: string;
  className?: string;
}) {
  return (
    <div data-slot="amount-display" className={cn("flex flex-col items-center gap-1 text-center", className)}>
      <p className="text-amount text-heading tabular-nums">{formatMoney(paise)}</p>
      <p className="text-base text-muted-foreground">{caption}</p>
    </div>
  );
}
