import { formatPhone } from "@site-saathi/i18n/format";
import { Avatar, AvatarFallback } from "@site-saathi/ui/components/avatar";
import { initials } from "@site-saathi/ui/lib/initials";
import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { cn } from "@site-saathi/ui/lib/utils";
import { UserRoundIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { STATUS_MESSAGE_KEYS } from "@/i18n/status-keys";

import { StatusSwatch } from "./status-badge";

type BuyerListItemProps = {
  name: string;
  /** 10 digits or `+91` and 10 digits. */
  phone: string;
  plot?: { number: string; status: PlotStatus };
  /** One more line under the phone, such as where a held plot came from (spec 0014). */
  note?: string;
  /** A line of phrasing content under the note, such as a hold's time left (spec 0016). */
  detail?: ReactNode;
  selected?: boolean;
  /** Makes the row a button (the counter's buyer list). */
  onSelect?: () => void;
  className?: string;
};

/** A buyer row: initials, name, phone, and the plot with its status. */
export function BuyerListItem({ name, phone, plot, note, detail, selected, onSelect, className }: BuyerListItemProps) {
  const t = useTranslations();
  const letters = initials(name);

  const content = (
    <>
      <Avatar>
        <AvatarFallback>{letters || <UserRoundIcon aria-hidden="true" />}</AvatarFallback>
      </Avatar>
      <span className="flex min-w-0 flex-1 flex-col text-left">
        <span className="truncate text-base font-semibold text-heading">{name}</span>
        <span className="text-sm text-muted-foreground tabular-nums">{formatPhone(phone)}</span>
        {note ? <span className="text-sm font-medium text-heading">{note}</span> : null}
        {detail ? <span className="text-sm text-heading">{detail}</span> : null}
      </span>
      {plot ? (
        <span className="flex shrink-0 items-center gap-2 text-sm font-medium text-heading">
          <span className="tabular-nums">{t("booking.plotNumber", { number: plot.number })}</span>
          <StatusSwatch status={plot.status} />
          <span className="sr-only">{t(STATUS_MESSAGE_KEYS[plot.status])}</span>
        </span>
      ) : null}
    </>
  );

  const classes = cn(
    "flex min-h-16 w-full items-center gap-3 rounded-lg px-3 py-2",
    selected && "bg-accent",
    className,
  );

  if (onSelect) {
    return (
      <button
        type="button"
        aria-pressed={selected ?? false}
        onClick={onSelect}
        className={cn(classes, "focus-ring transition-colors hover:bg-muted", selected && "hover:bg-accent")}
      >
        {content}
      </button>
    );
  }

  return <div className={classes}>{content}</div>;
}
