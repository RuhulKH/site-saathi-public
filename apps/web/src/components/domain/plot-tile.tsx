import { formatArea, formatMoney } from "@site-saathi/i18n/format";
import { PLOT_STATUS_META, type PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { cn } from "@site-saathi/ui/lib/utils";
import { CheckIcon, HandshakeIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { STATUS_MESSAGE_KEYS } from "@/i18n/status-keys";

import { MoneyText } from "./money-text";

type PlotTileProps = {
  /** The plot number as printed on the plan, for example `45` or `A-12`. */
  number: string;
  status: PlotStatus;
  areaSqFt?: number;
  /** Shown in the short form (`₹12.5 L`), the one place tiles may use it. */
  pricePaise?: bigint;
  selected?: boolean;
  /** Spec 0014, AC-3: picked in Select mode, shown with a check mark and "Selected" in its name. */
  picked?: boolean;
  /** Spec 0015, AC-7: live allocated to the broker viewing the board, shown with a badge and "Yours" in its name. */
  mine?: boolean;
  /** Makes the tile a button (the slice 1 status board). */
  onSelect?: () => void;
  className?: string;
};

/**
 * One plot on the status board: the number, its status fill and pattern, a size line, and its price
 * under that (spec 0010, AC-9). The label inside is the number only; the letter joins it in forced
 * colors mode, where patterns disappear. Its accessible name reads the number, the area, the price as
 * shown (`₹12.5 L`), and the status word: the visible text in its own order, then the status (WCAG
 * 2.5.3, label in name). A space before the area and before the price keeps that text
 * "5 474 sq ft ₹12.5 L", though the flex column drops them from the layout.
 */
export function PlotTile({
  number,
  status,
  areaSqFt,
  pricePaise,
  selected,
  picked,
  mine,
  onSelect,
  className,
}: PlotTileProps) {
  const t = useTranslations();
  const statusWord = t(STATUS_MESSAGE_KEYS[status]);
  const area = areaSqFt === undefined ? undefined : formatArea(areaSqFt, t("common.units.sqFt"));
  const price = pricePaise === undefined ? undefined : formatMoney(pricePaise, { mode: "short" });
  const plain =
    price !== undefined
      ? area === undefined
        ? t("booking.plotTileLabelWithPriceOnly", { number, status: statusWord, price })
        : t("booking.plotTileLabelWithPrice", { number, status: statusWord, area, price })
      : area === undefined
        ? t("booking.plotTileLabel", { number, status: statusWord })
        : t("booking.plotTileLabelWithArea", { number, status: statusWord, area });
  const named = mine ? t("allocations.tile.yours", { label: plain }) : plain;
  const label = picked ? t("booking.plotTilePicked", { label: named }) : named;

  const content = (
    <>
      <span className="text-lg leading-none font-bold tabular-nums">
        {number}
        <span data-forced-letter className="hidden forced-colors:inline">
          {" "}
          {PLOT_STATUS_META[status].letter}
        </span>
      </span>
      {area !== undefined ? (
        <>
          {" "}
          <span className="text-sm leading-tight font-medium tabular-nums">{area}</span>
        </>
      ) : null}
      {pricePaise !== undefined ? (
        <>
          {" "}
          <MoneyText paise={pricePaise} mode="short" className="text-sm leading-tight font-semibold" />
        </>
      ) : null}
      {mine ? (
        <span
          aria-hidden="true"
          data-mine
          className="absolute -top-2 -left-2 flex size-6 items-center justify-center rounded-full border-2 border-card bg-heading text-card"
        >
          <HandshakeIcon className="size-3.5" strokeWidth={2.5} />
        </span>
      ) : null}
      {picked ? (
        <span
          aria-hidden="true"
          className="absolute -top-2 -right-2 flex size-6 items-center justify-center rounded-full border-2 border-card bg-primary text-primary-foreground"
        >
          <CheckIcon className="size-3.5" strokeWidth={3} />
        </span>
      ) : null}
    </>
  );

  const classes = cn(
    "plot-surface relative flex min-h-hit min-w-hit flex-col items-center justify-center gap-1 rounded-lg p-2 text-center",
    (selected || picked) && "outline-3 outline-offset-2 outline-ring",
    className,
  );

  if (onSelect) {
    return (
      <button
        type="button"
        data-plot-status={status}
        aria-label={label}
        aria-pressed={picked ?? selected ?? false}
        onClick={onSelect}
        className={cn(classes, "focus-ring cursor-pointer transition-transform active:scale-95")}
      >
        {content}
      </button>
    );
  }

  return (
    <div data-plot-status={status} className={classes}>
      <span className="sr-only">{label}</span>
      <span aria-hidden="true" className="contents">
        {content}
      </span>
    </div>
  );
}
