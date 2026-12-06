import { SITE_SLUG_PATTERN, siteAddressParts } from "@site-saathi/api/modules/sites/rules";
import { formatArea, formatDateTime, formatMoney, formatPhone } from "@site-saathi/i18n/format";
import { Alert, AlertDescription, AlertTitle } from "@site-saathi/ui/components/alert";
import { Badge } from "@site-saathi/ui/components/badge";
import { buttonVariants } from "@site-saathi/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import { Wordmark } from "@site-saathi/ui/components/wordmark";
import {
  BadgeCheckIcon,
  CalendarClockIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  IdCardIcon,
  InfoIcon,
  LandPlotIcon,
  MapPinIcon,
  PhoneIcon,
  QrCodeIcon,
  WalletIcon,
} from "lucide-react";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { PAGE_STATE_DETAIL_KEYS, PAGE_STATE_KEYS } from "@/i18n/launch-keys";
import { APPROVAL_KIND_KEYS, STATE_MESSAGE_KEYS } from "@/i18n/site-profile-keys";
import { appUrl, getPublicLaunch, type PublicLaunch } from "@/lib/public-api";

// Spec 0018, AC-5: rendered on the server and cached for up to 60 seconds (with `expireTime` in next.config.ts). Every
// slug renders on its first visit (no build time paths), and a failed refresh keeps serving the last good copy.
export const revalidate = 60;

export function generateStaticParams(): { slug: string }[] {
  return [];
}

type Params = Promise<{ slug: string }>;

/** A text cut to `max` characters with an ellipsis, cutting only `part` (the site name) where it can. */
function fitted(whole: (part: string) => string, part: string, max: number, ellipsis: string): string {
  const full = whole(part);
  if (full.length <= max) return full;
  const room = Math.max(1, part.length - (full.length - max) - ellipsis.length);
  const cut = whole(`${part.slice(0, room).trimEnd()}${ellipsis}`);
  return cut.length <= max ? cut : `${cut.slice(0, max - ellipsis.length).trimEnd()}${ellipsis}`;
}

async function pageOf(slug: string): Promise<PublicLaunch> {
  // A malformed slug costs no API call (AC-18).
  if (!SITE_SLUG_PATTERN.test(slug)) notFound();
  const page = await getPublicLaunch(slug);
  if (!page) notFound();
  return page;
}

async function placeOf(page: PublicLaunch) {
  const profile = await getTranslations("siteProfile");
  const { locality, district, state } = page.site.location;
  const stateName =
    state && state in STATE_MESSAGE_KEYS
      ? profile(STATE_MESSAGE_KEYS[state as keyof typeof STATE_MESSAGE_KEYS])
      : state;
  return [locality, district, stateName].filter(Boolean).join(", ");
}

/**
 * The page's title, description, Open Graph, and large image Twitter card (AC-6), with absolute links from `APP_URL`
 * and `noindex, nofollow`: the page spreads by shared links only. The image is `opengraph-image.tsx` beside it.
 */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug } = await params;
  const page = await pageOf(slug);
  const t = await getTranslations("launch.public");
  const tl = await getTranslations("launch");
  const place = await placeOf(page);
  const name = page.site.name;
  const ellipsis = t("ellipsis");
  const title = page.launch
    ? fitted((site) => t("metaTitle", { site, date: formatDateTime(page.launch!.startsAt) }), name, 60, ellipsis)
    : fitted((site) => t("metaTitleNoDate", { site }), name, 60, ellipsis);
  const description = fitted(
    (site) =>
      page.state === "open" || page.state === "office_only"
        ? t("metaDescription", {
            site,
            place,
            when: formatDateTime(page.launch!.startsAt),
            fee: formatMoney(page.launch!.feePerSelectionPaise),
          })
        : t("metaDescriptionNotice", { site, place, notice: tl(PAGE_STATE_KEYS[page.state]) }),
    name,
    160,
    ellipsis,
  );
  const url = `/launch/${slug}`;
  return {
    metadataBase: appUrl(),
    title: { absolute: title },
    description,
    robots: { index: false, follow: false },
    alternates: { canonical: url },
    openGraph: { type: "website", title, description, url },
    twitter: { card: "summary_large_image", title, description },
  };
}

/**
 * The public launch page (spec 0018, AC-5): what, where, and when, the state notice, and Register while online
 * registration is open and the server allows it. It shows no prices, map, plot statuses, or personal data.
 */
export default async function PublicLaunchPage({ params }: { params: Params }) {
  const { slug } = await params;
  const page = await pageOf(slug);
  const t = await getTranslations("launch.public");
  const tl = await getTranslations("launch");
  const profile = await getTranslations("siteProfile");
  const common = await getTranslations("common");
  const place = await placeOf(page);
  const { site, launch, plots, state } = page;
  const address = siteAddressParts(site.address, (code) => profile(STATE_MESSAGE_KEYS[code])).join(", ");
  const venue = launch?.venue ? [launch.venue.name, launch.venue.address].filter(Boolean).join(", ") : address;
  const officeMobile = launch?.officeMobile ?? null;
  const unit = common("units.sqFt");
  const positive = state === "open" || state === "office_only";
  const ended = state === "cancelled" || state === "ended" || state === "site_closed" || state === "sold_out";
  const NoticeIcon = positive ? CircleCheckIcon : ended ? CircleAlertIcon : InfoIcon;

  return (
    <div className="flex min-h-svh flex-col bg-background">
      <header className="border-b bg-card">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-4 py-3">
          <Wordmark className="text-lg" />
          {officeMobile ? (
            <a href={`tel:+91${officeMobile}`} className={buttonVariants({ variant: "outline" })}>
              <PhoneIcon data-icon="inline-start" aria-hidden="true" />
              <span className="tabular-nums">{t("call", { mobile: formatPhone(officeMobile) })}</span>
            </a>
          ) : null}
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-8 px-4 py-8 md:py-12">
        <section aria-labelledby="launch-title" className="flex flex-col gap-4">
          <Badge variant="outline" className="w-fit">
            {t("launchLabel")}
          </Badge>
          <div className="flex flex-col gap-1">
            <h1 id="launch-title" className="text-3xl font-bold tracking-tight text-heading md:text-4xl">
              {site.name}
            </h1>
            {place ? (
              <p className="flex items-center gap-2 text-lg text-muted-foreground">
                <MapPinIcon aria-hidden="true" className="size-5 shrink-0" />
                {place}
              </p>
            ) : null}
          </div>
          {launch && !ended ? (
            <p className="flex items-center gap-2 text-xl font-semibold text-heading">
              <CalendarClockIcon aria-hidden="true" className="size-6 shrink-0 text-primary" />
              <time dateTime={launch.startsAt.toISOString()} className="tabular-nums">
                {formatDateTime(launch.startsAt)}
              </time>
            </p>
          ) : null}
          <Alert variant={positive ? "success" : ended ? "warning" : "info"} role="status" className="max-w-2xl">
            <NoticeIcon aria-hidden="true" />
            <AlertTitle>{tl(PAGE_STATE_KEYS[state])}</AlertTitle>
            <AlertDescription>
              {tl(PAGE_STATE_DETAIL_KEYS[state], { mobile: officeMobile ? formatPhone(officeMobile) : "" })}
            </AlertDescription>
          </Alert>
          {state === "open" ? (
            <div className="flex flex-col items-start gap-2">
              <Link
                href={`/launch/${slug}/register` as Route}
                className={buttonVariants({ size: "lg", className: "min-w-48" })}
              >
                {t("register")}
              </Link>
              <p className="text-sm text-muted-foreground">{t("registerHint")}</p>
            </div>
          ) : null}
        </section>

        <div className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="flex min-w-0 flex-col gap-6">
            {launch ? (
              <Card>
                <CardHeader>
                  <CardTitle>
                    <h2 className="text-xl font-semibold">{t("howTitle")}</h2>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <ol className="flex flex-col gap-4">
                    {[
                      { icon: IdCardIcon, text: t("how.register") },
                      { icon: WalletIcon, text: t("how.pay") },
                      { icon: QrCodeIcon, text: t("how.pass") },
                      { icon: CalendarClockIcon, text: t("how.venue") },
                    ].map((step) => (
                      <li key={step.text} className="flex items-start gap-4">
                        <span
                          aria-hidden="true"
                          className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground"
                        >
                          <step.icon className="size-5" />
                        </span>
                        <p className="pt-2 text-base">{step.text}</p>
                      </li>
                    ))}
                  </ol>
                </CardContent>
              </Card>
            ) : null}

            {plots ? (
              <Card>
                <CardHeader>
                  <CardTitle>
                    <h2 className="flex items-center gap-2 text-xl font-semibold">
                      <LandPlotIcon aria-hidden="true" className="size-5 text-primary" />
                      {t("plotsTitle")}
                    </h2>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-lg font-semibold text-heading tabular-nums">
                    {plots.minAreaSqft === plots.maxAreaSqft
                      ? t("plotsOne", { count: plots.count, area: formatArea(plots.minAreaSqft, unit) })
                      : t("plots", {
                          count: plots.count,
                          min: formatArea(plots.minAreaSqft, unit),
                          max: formatArea(plots.maxAreaSqft, unit),
                        })}
                  </p>
                </CardContent>
              </Card>
            ) : null}

            {site.approvals.length > 0 ? (
              <Card>
                <CardHeader>
                  <CardTitle>
                    <h2 className="flex items-center gap-2 text-xl font-semibold">
                      <BadgeCheckIcon aria-hidden="true" className="size-5 text-primary" />
                      {t("approvalsTitle")}
                    </h2>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <ul className="flex flex-col gap-2">
                    {site.approvals.map((approval) => (
                      <li key={`${approval.kind}:${approval.number}`} className="text-base break-words">
                        {t("approval", {
                          kind:
                            approval.kind === "other"
                              ? (approval.label ?? "")
                              : profile(APPROVAL_KIND_KEYS[approval.kind]),
                          number: approval.number,
                        })}
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            ) : null}
          </div>

          <aside className="flex flex-col gap-6" aria-label={t("launchCard")}>
            {launch && !ended ? (
              <Card>
                <CardHeader>
                  <CardTitle>
                    <h2 className="text-xl font-semibold">{t("launchCard")}</h2>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <dl className="flex flex-col gap-4">
                    <div className="flex flex-col gap-0.5">
                      <dt className="text-sm text-muted-foreground">{t("when")}</dt>
                      <dd className="font-semibold text-heading tabular-nums">{formatDateTime(launch.startsAt)}</dd>
                    </div>
                    <div className="flex flex-col gap-0.5">
                      <dt className="text-sm text-muted-foreground">{t("venue")}</dt>
                      <dd className="font-semibold text-heading">{venue}</dd>
                    </div>
                    <div className="flex flex-col gap-0.5">
                      <dt className="text-sm text-muted-foreground">{t("feeLabel")}</dt>
                      <dd className="font-semibold text-heading">
                        {t("fee", { fee: formatMoney(launch.feePerSelectionPaise), cap: launch.maxSelections })}
                      </dd>
                    </div>
                  </dl>
                  <p className="mt-4 rounded-lg bg-muted px-4 py-3 text-sm font-semibold text-heading">
                    {t("cashDeadline", { when: formatDateTime(launch.cashDeadlineAt) })}
                  </p>
                </CardContent>
              </Card>
            ) : null}

            <Card>
              <CardHeader>
                <CardTitle>
                  <h2 className="text-xl font-semibold">{t("contactTitle")}</h2>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <dl className="flex flex-col gap-4">
                  {officeMobile ? (
                    <div className="flex flex-col gap-0.5">
                      <dt className="text-sm text-muted-foreground">{t("officeMobile")}</dt>
                      <dd className="font-semibold text-heading tabular-nums">{formatPhone(officeMobile)}</dd>
                    </div>
                  ) : null}
                  {address ? (
                    <div className="flex flex-col gap-0.5">
                      <dt className="text-sm text-muted-foreground">{t("address")}</dt>
                      <dd className="text-heading">{address}</dd>
                    </div>
                  ) : null}
                </dl>
              </CardContent>
            </Card>
          </aside>
        </div>
      </main>

      <footer className="border-t bg-card">
        <p className="mx-auto w-full max-w-5xl px-4 py-6 text-sm text-muted-foreground">{t("footer")}</p>
      </footer>
    </div>
  );
}
