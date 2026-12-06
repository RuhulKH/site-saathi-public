import { formatMoney, type MoneyMode } from "@site-saathi/i18n/format";
import { cn } from "@site-saathi/ui/lib/utils";

/**
 * Money from whole paise. `full` by default. `short` (`₹12.5 L`) only in plot tiles, tooltips,
 * and dashboard tiles; screen readers still hear the full amount. `receipt` on receipts and ledgers.
 */
export function MoneyText({
  paise,
  mode = "full",
  className,
}: {
  paise: bigint | number;
  mode?: MoneyMode;
  className?: string;
}) {
  const text = formatMoney(paise, { mode });
  const full = mode === "short" ? formatMoney(paise) : text;

  return (
    <span className={cn("whitespace-nowrap tabular-nums", className)}>
      {full === text ? (
        text
      ) : (
        <>
          <span aria-hidden="true">{text}</span>
          <span className="sr-only">{full}</span>
        </>
      )}
    </span>
  );
}
