"use client";

import { Button } from "@site-saathi/ui/components/button";
import { HandIcon, HourglassIcon, LayoutGridIcon, MapPinIcon, ReceiptIndianRupeeIcon, XIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { deadlineText, TimeLeftText } from "@/components/domain/time-left";
import { useServerNow, type ServerClock } from "@/lib/use-server-now";

/**
 * A customer's own active hold, above the plots: the plot, its time left on the server's clock and the deadline to pay
 * by (spec 0016, AC-13), Show on map (or Show in List when the plot has no shape on a published map, spec 0009 AC-10),
 * and Release (spec 0005, AC-17).
 */
export function HoldBanner({
  plotNumber,
  expiresAt,
  clock,
  tokenPaid = false,
  showOn,
  onShow,
  onRelease,
}: {
  plotNumber: string;
  expiresAt: Date;
  /** Postgres's clock as the hold list reported it; the banner ticks on it, so the page around it does not. */
  clock: ServerClock | null;
  /** Spec 0016, AC-7: staff took a token on it, so the buyer releases it only at the counter. */
  tokenPaid?: boolean;
  showOn: "map" | "list";
  onShow: () => void;
  onRelease: () => void;
}) {
  const t = useTranslations("booking");
  const tHolds = useTranslations("holds");
  const tPlots = useTranslations("plots");
  const now = useServerNow(clock);

  return (
    <section
      role="status"
      aria-label={t("banner.title", { number: plotNumber })}
      className="flex flex-col gap-4 rounded-xl border border-info/30 bg-info-surface px-4 py-3.5 shadow-card md:flex-row md:items-center"
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-lg bg-info text-info-foreground">
          <HandIcon aria-hidden="true" className="size-5" />
        </span>
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-lg font-semibold text-heading">{t("banner.title", { number: plotNumber })}</p>
          <TimeLeftText expiresAt={expiresAt} now={now} className="text-base font-medium text-heading" />
          <p className="text-base text-info-text">
            {tHolds("banner.payBefore", { time: deadlineText(expiresAt, now) })}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2 md:shrink-0">
        <Button variant="outline" onClick={onShow}>
          {showOn === "map" ? (
            <MapPinIcon data-icon="inline-start" aria-hidden="true" />
          ) : (
            <LayoutGridIcon data-icon="inline-start" aria-hidden="true" />
          )}
          {showOn === "map" ? tPlots("banner.showOnMap") : tPlots("banner.showInList")}
        </Button>
        {tokenPaid ? (
          <p className="flex items-center gap-2 text-base font-medium text-heading">
            <ReceiptIndianRupeeIcon aria-hidden="true" className="size-5 shrink-0" />
            {t("release.tokenPaid")}
          </p>
        ) : (
          <Button variant="outline" onClick={onRelease}>
            {t("banner.release")}
          </Button>
        )}
      </div>
    </section>
  );
}

/**
 * The buyer's hold ended without them releasing it from this screen (spec 0016, AC-13): it expired, or staff released
 * it. Shown in the banner's place until they dismiss it or hold a plot again.
 */
export function HoldEndedNotice({ plotNumber, onDismiss }: { plotNumber: string; onDismiss: () => void }) {
  const t = useTranslations("holds");

  return (
    <section
      role="status"
      aria-label={t("banner.ended", { number: plotNumber })}
      className="flex items-start gap-3 rounded-xl border bg-card px-4 py-3.5 shadow-card"
    >
      <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        <HourglassIcon aria-hidden="true" className="size-5" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-lg font-semibold text-heading">{t("banner.ended", { number: plotNumber })}</p>
        <p className="text-base text-muted-foreground">{t("banner.endedDetail")}</p>
      </div>
      <Button variant="ghost" size="icon" aria-label={t("banner.dismiss")} onClick={onDismiss}>
        <XIcon aria-hidden="true" />
      </Button>
    </section>
  );
}
