"use client";

import { EXPIRING_SOON_MINUTES } from "@site-saathi/api/modules/bookings/rules";
import { formatDate, formatDateTime, formatTime } from "@site-saathi/i18n/format";
import { cn } from "@site-saathi/ui/lib/utils";
import { AlarmClockIcon, HourglassIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { useServerNow, type ServerClock } from "@/lib/use-server-now";

/** What a hold's countdown shows (spec 0016, AC-13): ending at zero, else whole minutes left, rounded up. */
export type TimeLeft = { kind: "ending" } | { kind: "left"; hours: number; minutes: number; soon: boolean };

/**
 * The time left before `expiresAt` on the server's clock `now`. Minutes round up, so a hold never reads "0 min left"
 * while it is still active; under `EXPIRING_SOON_MINUTES` it is soon; at or past the deadline it is ending until the
 * expiry's live event arrives.
 */
export function timeLeftOf(expiresAt: Date, now: Date): TimeLeft {
  const ms = expiresAt.getTime() - now.getTime();
  if (ms <= 0) return { kind: "ending" };
  const total = Math.ceil(ms / 60_000);
  return {
    kind: "left",
    hours: Math.floor(total / 60),
    minutes: total % 60,
    soon: ms < EXPIRING_SOON_MINUTES * 60_000,
  };
}

/** A hold length in words, `48 h`, `2 h 30 min`, or `45 min` (spec 0016: the site's hold lengths). */
export function useHoldLengthText() {
  const t = useTranslations("holds");
  return (minutes: number) => {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours === 0) return t("length.minutes", { minutes: rest });
    return rest === 0 ? t("length.hours", { hours }) : t("length.hoursMinutes", { hours, minutes: rest });
  };
}

/** A deadline in India time: only the time when it falls on today's India date, else the date and time. */
export function deadlineText(expiresAt: Date, now: Date): string {
  return formatDate(expiresAt) === formatDate(now) ? formatTime(expiresAt) : formatDateTime(expiresAt);
}

/**
 * A hold's countdown: "{m} min left", or "{h} h {m} min left" from an hour, and "Ending…" at zero, with "Expiring soon"
 * in words and an icon under 15 minutes, never color alone. The count itself is `aria-live="off"`, so a banner that is
 * a status region does not read it out every minute; "Expiring soon" appearing once is announced.
 */
export function TimeLeftText({ expiresAt, now, className }: { expiresAt: Date; now: Date; className?: string }) {
  const t = useTranslations("holds");
  const left = timeLeftOf(expiresAt, now);

  return (
    <span className={cn("inline-flex flex-wrap items-center gap-x-2 gap-y-1", className)}>
      <span aria-live="off" className="inline-flex items-center gap-1 tabular-nums">
        <HourglassIcon aria-hidden="true" className="size-4 shrink-0" />
        {left.kind === "ending"
          ? t("timeLeft.ending")
          : left.hours > 0
            ? t("timeLeft.hours", { hours: left.hours, minutes: left.minutes })
            : t("timeLeft.minutes", { minutes: left.minutes })}
      </span>
      {left.kind === "left" && left.soon ? (
        <span className="inline-flex items-center gap-1 rounded-md bg-warning-surface px-1.5 py-0.5 font-semibold text-warning-text">
          <AlarmClockIcon aria-hidden="true" className="size-4 shrink-0" />
          {t("expiringSoon")}
        </span>
      ) : null}
    </span>
  );
}

/**
 * "Held for {buyer}" with the time left, ticking on its own on the server's clock (spec 0016, AC-13): the plot panels
 * and a broker's list of their holds, so the page around it does not re-render every second.
 */
export function HeldForLine({
  text,
  expiresAt,
  clock,
  className,
}: {
  text: string;
  expiresAt: Date;
  clock: ServerClock | null;
  className?: string;
}) {
  const now = useServerNow(clock);
  return (
    <p className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 text-base text-heading", className)}>
      <span className="font-semibold">{text}</span>
      <TimeLeftText expiresAt={expiresAt} now={now} />
    </p>
  );
}
