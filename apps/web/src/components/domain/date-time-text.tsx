import { type DateInput, formatDate, formatDateTime, formatTime } from "@site-saathi/i18n/format";
import { cn } from "@site-saathi/ui/lib/utils";

const FORMATS = { date: formatDate, time: formatTime, dateTime: formatDateTime } as const;

/** A date, time, or both, always in India time: `24 Oct 2026, 3:45 PM`. */
export function DateTimeText({
  value,
  variant = "dateTime",
  className,
}: {
  value: DateInput;
  variant?: keyof typeof FORMATS;
  className?: string;
}) {
  const date = value instanceof Date ? value : new Date(value);
  return (
    <time dateTime={date.toISOString()} className={cn("whitespace-nowrap tabular-nums", className)}>
      {FORMATS[variant](date)}
    </time>
  );
}
