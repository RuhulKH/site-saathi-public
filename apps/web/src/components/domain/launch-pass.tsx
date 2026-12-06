"use client";

import { passQrText } from "@site-saathi/api/modules/launches/rules";
import { siteAddressParts, type SiteAddress } from "@site-saathi/api/modules/sites/rules";
import { formatDateTime } from "@site-saathi/i18n/format";
import { Separator } from "@site-saathi/ui/components/separator";
import { Wordmark } from "@site-saathi/ui/components/wordmark";
import { cn } from "@site-saathi/ui/lib/utils";
import { useTranslations } from "next-intl";
import { QRCodeSVG } from "qrcode.react";

import { STATE_MESSAGE_KEYS } from "@/i18n/site-profile-keys";

import { DateTimeText } from "./date-time-text";

export type LaunchPassProps = {
  token: string;
  number: string;
  name: string;
  mobileLast4: string;
  startsAt: Date | string | null;
  cashDeadlineAt: Date | string | null;
  venue: { name: string | null; address: string | null };
  selectionsAllowed: number;
  site: { name: string; address: SiteAddress };
  className?: string;
};

/**
 * A launch pass (spec 0018, AC-9, AC-14): the QR (`SSP1:` and the pass code, nothing else), the registration number,
 * the name, the mobile's last 4 digits, the launch time and venue, the selections bought, and the cash deadline. Like
 * a receipt (`data-slot="receipt"`), it prints alone on one A5 page.
 */
export function LaunchPass({
  token,
  number,
  name,
  mobileLast4,
  startsAt,
  cashDeadlineAt,
  venue,
  selectionsAllowed,
  site,
  className,
}: LaunchPassProps) {
  const t = useTranslations("launch.pass");
  const profile = useTranslations("siteProfile");
  const siteAddress = siteAddressParts(site.address, (state) => profile(STATE_MESSAGE_KEYS[state])).join(", ");
  const venueText = [venue.name, venue.address].filter(Boolean).join(", ") || siteAddress;
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex justify-between gap-4 border-b py-2 last:border-0 print:py-[1.5mm]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-semibold text-heading">{value}</dd>
    </div>
  );

  return (
    <article
      data-slot="receipt"
      className={cn(
        "mx-auto flex w-full max-w-[148mm] flex-col gap-5 rounded-xl border bg-card p-6 text-base text-card-foreground shadow-card [page:receipt]",
        "print:max-w-none print:gap-[3mm] print:rounded-none print:border-0 print:p-0 print:text-[11pt] print:shadow-none",
        className,
      )}
    >
      <header className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="line-clamp-2 text-lg font-bold text-heading print:text-[13pt]">{site.name}</p>
          {siteAddress ? (
            <p className="line-clamp-2 text-sm text-muted-foreground print:text-[9pt]">{siteAddress}</p>
          ) : null}
        </div>
        <Wordmark className="shrink-0 text-base print:text-[11pt] [&>span]:size-6" />
      </header>

      <h2 className="text-xl font-bold tracking-tight print:text-[15pt]">{t("title")}</h2>

      <div className="flex flex-col items-center gap-2">
        <div
          role="img"
          aria-label={t("qrLabel", { number })}
          className="rounded-lg border-2 border-heading bg-white p-3 print:[print-color-adjust:exact]"
        >
          <QRCodeSVG
            value={passQrText(token)}
            level="M"
            marginSize={0}
            aria-hidden="true"
            className="size-56 print:size-[60mm]"
          />
        </div>
        <p className="text-2xl font-bold text-heading tabular-nums print:text-[16pt]">{number}</p>
      </div>

      <Separator />

      <dl className="flex flex-col">
        {row(t("name"), <span className="line-clamp-2">{name}</span>)}
        {row(t("mobile"), <span className="tabular-nums">{t("mobileMasked", { last4: mobileLast4 })}</span>)}
        {row(t("launch"), startsAt ? <DateTimeText value={startsAt} /> : null)}
        {row(t("venue"), <span className="line-clamp-2">{venueText}</span>)}
        {row(t("selectionsLabel"), t("selections", { count: selectionsAllowed }))}
      </dl>

      {cashDeadlineAt ? (
        <p className="rounded-lg bg-muted px-4 py-3 text-sm font-semibold text-heading print:py-[2mm] print:[print-color-adjust:exact]">
          {t("cashDeadline", { when: formatDateTime(cashDeadlineAt) })}
        </p>
      ) : null}
      <p className="text-sm text-muted-foreground print:text-[9pt]">{t("gateNote")}</p>
    </article>
  );
}
