"use client";

import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatDateTime } from "@site-saathi/i18n/format";
import { Button } from "@site-saathi/ui/components/button";
import type { inferRouterOutputs } from "@trpc/server";
import { CalendarClockIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { TimeLeftText } from "@/components/domain/time-left";
import { useServerNow, type ServerClock } from "@/lib/use-server-now";

import { ExtendDialog } from "./extend-dialog";

type Extension = NonNullable<
  inferRouterOutputs<AppRouter>["holds"]["listActive"]["holds"][number]["extensions"]
>[number];

/**
 * A hold's deadline on the counter's hold view (spec 0016, AC-6, AC-13): "Held until" in India time, the time left on
 * the server's clock with Expiring soon near the end, Extend for builder admins (`extendMinutes`, the site's token
 * length, bounds the latest), and every extension, oldest first. It ticks on its own, so the cash entry beside it does
 * not re-render every second.
 */
export function HoldDeadline({
  siteId,
  hold,
  clock,
  extensions,
  extendMinutes,
}: {
  siteId: string;
  hold: { id: string; plotNumber: string; expiresAt: Date };
  clock: ServerClock | null;
  extensions: readonly Extension[];
  /** The site's token length, for builder admins who may extend; null hides Extend. */
  extendMinutes: number | null;
}) {
  const t = useTranslations("counter");
  const tHolds = useTranslations("holds");
  const id = useId();
  const now = useServerNow(clock);
  // The latest allowed deadline, fixed when Extend opens: now plus the site's token length.
  const [latest, setLatest] = useState<Date | null>(null);

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-3 rounded-xl border px-4 py-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h3 id={`${id}-title`} className="flex items-center gap-2 text-base font-semibold text-heading">
            <CalendarClockIcon aria-hidden="true" className="size-5 shrink-0" />
            {tHolds("heldUntil", { time: formatDateTime(hold.expiresAt) })}
          </h3>
          <TimeLeftText expiresAt={hold.expiresAt} now={now} className="text-base text-heading" />
        </div>
        {extendMinutes !== null ? (
          <Button
            variant="outline"
            onClick={() => setLatest(new Date(now.getTime() + extendMinutes * 60_000))}
            aria-label={t("hold.extendLabel", { number: hold.plotNumber })}
          >
            {t("hold.extend")}
          </Button>
        ) : null}
      </div>
      {extensions.length > 0 ? (
        <div className="flex flex-col gap-1.5 border-t pt-3">
          <h4 className="text-sm font-semibold text-heading">{t("hold.extensions")}</h4>
          <ul className="flex flex-col gap-2">
            {extensions.map((extension) => (
              <li key={extension.at.toISOString()} className="flex flex-col text-sm">
                <span className="text-heading tabular-nums">
                  {t("hold.extensionRow", {
                    from: formatDateTime(extension.fromExpiresAt),
                    to: formatDateTime(extension.toExpiresAt),
                  })}
                </span>
                <span className="text-muted-foreground">
                  {t("hold.extensionBy", {
                    name: extension.by.name ?? t("hold.heldByUnknown"),
                    when: formatDateTime(extension.at),
                  })}
                </span>
                <span className="break-words text-heading">{extension.note}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {latest ? (
        <ExtendDialog
          siteId={siteId}
          hold={hold}
          latest={latest}
          open
          onOpenChange={(open) => (open ? null : setLatest(null))}
        />
      ) : null}
    </section>
  );
}
