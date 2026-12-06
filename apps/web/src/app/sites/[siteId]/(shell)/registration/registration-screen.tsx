"use client";

import { passClosedReason } from "@site-saathi/api/modules/launches/rules";
import { siteAddressParts } from "@site-saathi/api/modules/sites/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatDateTime, formatMoney, formatPhone } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@site-saathi/ui/components/empty";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CalendarXIcon, CircleAlertIcon, CircleCheckIcon, PhoneIcon, PrinterIcon, ReceiptTextIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { LaunchPass } from "@/components/domain/launch-pass";
import { MoneyText } from "@/components/domain/money-text";
import { KYC_BASIC_KEYS, PAGE_STATE_KEYS } from "@/i18n/launch-keys";
import { STATE_MESSAGE_KEYS } from "@/i18n/site-profile-keys";
import { useSiteEvents } from "@/lib/site-events";
import { useTRPC } from "@/utils/trpc";

import { MyKyc } from "./my-kyc";

type Mine = inferRouterOutputs<AppRouter>["registrations"]["mine"];
type KycMine = inferRouterOutputs<AppRouter>["kyc"]["mine"];

/** The server render's data is fresh; the live stream keeps it so after. */
const HYDRATED_STALE_MS = 60_000;

/**
 * My registration (spec 0018, AC-9): a customer's latest registration on the site, its launch time and venue, and
 * three steps, each with its status: KYC basics, the fee at the site office, and the QR pass once a fee is paid. Once
 * that launch is cancelled or closed, one notice replaces the fee and pass steps. A fee staff record shows here within
 * seconds through `registrations.changed`, and a cancel through `launch.changed`.
 */
export function RegistrationScreen({ siteId, slug }: { siteId: string; slug: string }) {
  const t = useTranslations("launch.mine");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const mine = useQuery({ ...trpc.registrations.mine.queryOptions({ siteId }), staleTime: HYDRATED_STALE_MS });
  const kyc = useQuery({ ...trpc.kyc.mine.queryOptions({ siteId }), staleTime: HYDRATED_STALE_MS });
  const registrationId = mine.data?.registration?.id;

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: trpc.registrations.mine.queryKey({ siteId }) });
    void queryClient.invalidateQueries({ queryKey: trpc.kyc.mine.queryKey({ siteId }) });
  };
  useSiteEvents(siteId, {
    onEvent: (event) => {
      // Only this customer's own registration, so a crowd of customers never refetches on every fee.
      if (event.type === "registrations.changed" && event.registrationId === registrationId) refresh();
      if (event.type === "launch.changed") refresh();
    },
    onSync: refresh,
  });

  if (mine.isPending || kyc.isPending) {
    return (
      <div className="flex flex-col gap-6">
        <p role="status" className="sr-only">
          {t("loading")}
        </p>
        <Skeleton className="h-32 rounded-xl" />
        <Skeleton className="h-96 rounded-xl" />
      </div>
    );
  }
  if (mine.isError || kyc.isError) {
    return (
      <Alert variant="destructive">
        <CircleAlertIcon aria-hidden="true" />
        <AlertDescription className="flex flex-col items-start gap-3">
          {t("failed")}
          <Button type="button" variant="outline" onClick={refresh}>
            {t("retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  const { registration, launch, newerLaunchOpen, kycMissing, pass, fees, site } = mine.data;
  // With no registration on the site, only this notice, whatever the site's launches (never the ended notice).
  if (!registration || !launch) {
    return (
      <Empty className="rounded-xl border bg-card">
        <EmptyHeader>
          <EmptyTitle>{t("notRegistered")}</EmptyTitle>
          <EmptyDescription>{t("notRegisteredHint")}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Link href={`/launch/${slug}` as Route} className={buttonVariants()}>
            {t("openLaunchPage")}
          </Link>
        </EmptyContent>
      </Empty>
    );
  }
  return (
    <Registered
      siteId={siteId}
      slug={slug}
      registration={registration}
      launch={launch}
      newerLaunchOpen={newerLaunchOpen}
      kycMissing={kycMissing}
      pass={pass}
      fees={fees}
      site={site}
      kyc={kyc.data}
      onChanged={refresh}
    />
  );
}

function Registered({
  siteId,
  slug,
  registration,
  launch,
  newerLaunchOpen,
  kycMissing,
  pass,
  fees,
  site,
  kyc,
  onChanged,
}: {
  siteId: string;
  slug: string;
  registration: NonNullable<Mine["registration"]>;
  launch: NonNullable<Mine["launch"]>;
  newerLaunchOpen: boolean;
  kycMissing: Mine["kycMissing"];
  pass: Mine["pass"];
  fees: Mine["fees"];
  site: Mine["site"];
  kyc: KycMine;
  onChanged: () => void;
}) {
  const t = useTranslations("launch.mine");
  const tl = useTranslations("launch");
  const profile = useTranslations("siteProfile");
  const siteAddress = siteAddressParts(site.address, (state) => profile(STATE_MESSAGE_KEYS[state])).join(", ");
  const venue = launch.venue ? [launch.venue.name, launch.venue.address].filter(Boolean).join(", ") : siteAddress;
  const kycDone = kycMissing.length === 0;
  const paid = registration.selectionsAllowed > 0;
  // The registration's own launch status, whatever the site's status (AC-9, AC-14).
  const closed = passClosedReason(launch.status);
  const step = (n: number, done: boolean) => (
    <CardAction>
      <Badge variant={done ? "success" : "outline"}>
        {done ? <CircleCheckIcon data-icon="inline-start" aria-hidden="true" /> : null}
        {t("stepStatus", { step: n, state: done ? t("done") : t("todo") })}
      </Badge>
    </CardAction>
  );

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="text-2xl font-bold tabular-nums">{t("number", { number: registration.number })}</h2>
          </CardTitle>
          <CardDescription className="flex flex-col gap-1">
            {launch.startsAt ? <span>{t("launchAt", { when: formatDateTime(launch.startsAt) })}</span> : null}
            <span>{t("venue", { venue })}</span>
          </CardDescription>
        </CardHeader>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="text-xl font-semibold">{t("kycTitle")}</h2>
          </CardTitle>
          <CardDescription>{t("kycHint")}</CardDescription>
          {step(1, kycDone)}
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          {kycDone ? (
            <p className="flex items-center gap-2 text-success-text">
              <CircleCheckIcon aria-hidden="true" className="size-5" />
              {t("kycComplete")}
            </p>
          ) : (
            <p className="flex items-center gap-2 text-warning-text">
              <CircleAlertIcon aria-hidden="true" className="size-5" />
              {t("kycMissing", { items: kycMissing.map((item) => tl(KYC_BASIC_KEYS[item])).join(", ") })}
            </p>
          )}
          {kyc.kyc ? <MyKyc siteId={siteId} kyc={kyc.kyc} notice={kyc.notice} onChanged={onChanged} /> : null}
        </CardContent>
      </Card>

      {closed ? (
        <EndedNotice
          siteId={siteId}
          slug={slug}
          reason={closed}
          paid={paid}
          fees={fees}
          officeMobile={launch.officeMobile}
          newerLaunchOpen={newerLaunchOpen}
        />
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>
                <h2 className="text-xl font-semibold">{t("payTitle")}</h2>
              </CardTitle>
              {launch.feePerSelectionPaise !== null ? (
                <CardDescription>
                  {t("pay", { fee: formatMoney(launch.feePerSelectionPaise), cap: launch.maxSelections })}
                </CardDescription>
              ) : null}
              {step(2, paid)}
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {paid ? (
                <p className="font-semibold text-heading">{t("paid", { allowed: registration.selectionsAllowed })}</p>
              ) : null}
              <FeeReceipts siteId={siteId} fees={fees} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>
                <h2 className="text-xl font-semibold">{t("passTitle")}</h2>
              </CardTitle>
              {step(3, pass !== null)}
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {pass ? (
                <>
                  <div>
                    <Link
                      href={`/sites/${siteId}/launch/registrations/${registration.id}/pass` as Route}
                      className={buttonVariants({ variant: "outline" })}
                    >
                      <PrinterIcon data-icon="inline-start" aria-hidden="true" />
                      {t("printPass")}
                    </Link>
                  </div>
                  <LaunchPass
                    token={pass.token}
                    number={registration.number}
                    name={pass.name}
                    mobileLast4={pass.mobileLast4}
                    startsAt={launch.startsAt}
                    cashDeadlineAt={launch.cashDeadlineAt}
                    venue={launch.venue ?? { name: null, address: null }}
                    selectionsAllowed={registration.selectionsAllowed}
                    site={site}
                    className="shadow-none"
                  />
                </>
              ) : (
                <p className="text-muted-foreground">{t("passLater")}</p>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

/**
 * In place of the fee and pass steps once the registration's own launch is cancelled or closed (spec 0018, AC-9): the
 * title in words, that a paid pass no longer works, on a cancelled launch with fees whom to call and the receipts, and
 * a link to the launch page while a newer launch is published.
 */
function EndedNotice({
  siteId,
  slug,
  reason,
  paid,
  fees,
  officeMobile,
  newerLaunchOpen,
}: {
  siteId: string;
  slug: string;
  reason: "cancelled" | "ended";
  paid: boolean;
  fees: Mine["fees"];
  officeMobile: string | null;
  newerLaunchOpen: boolean;
}) {
  const t = useTranslations("launch.mine");
  const tl = useTranslations("launch");
  const refundable = reason === "cancelled" && fees.length > 0;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 className="flex items-center gap-2 text-xl font-semibold">
            <CalendarXIcon aria-hidden="true" className="size-5 shrink-0" />
            {tl(PAGE_STATE_KEYS[reason])}
          </h2>
        </CardTitle>
        {paid ? <CardDescription>{tl("pass.void")}</CardDescription> : null}
      </CardHeader>
      {refundable || newerLaunchOpen ? (
        <CardContent className="flex flex-col gap-4">
          {refundable ? (
            <>
              <p className="text-heading">{tl("public.stateDetail.cancelled")}</p>
              {officeMobile ? (
                <div>
                  <a href={`tel:+91${officeMobile}`} className={buttonVariants({ variant: "outline" })}>
                    <PhoneIcon data-icon="inline-start" aria-hidden="true" />
                    <span className="tabular-nums">{tl("public.call", { mobile: formatPhone(officeMobile) })}</span>
                  </a>
                </div>
              ) : null}
              <FeeReceipts siteId={siteId} fees={fees} />
            </>
          ) : null}
          {newerLaunchOpen ? (
            <div>
              <Link href={`/launch/${slug}` as Route} className={buttonVariants()}>
                {t("openLaunchPage")}
              </Link>
            </div>
          ) : null}
        </CardContent>
      ) : null}
    </Card>
  );
}

/** A registration's fee receipts, each linking to its receipt page. Nothing while no fee is paid. */
function FeeReceipts({ siteId, fees }: { siteId: string; fees: Mine["fees"] }) {
  const t = useTranslations("launch.mine");
  if (fees.length === 0) return null;
  return (
    <ul className="flex flex-col divide-y rounded-lg border">
      {fees.map((fee) => (
        <li key={fee.paymentId} className="flex flex-wrap items-center justify-between gap-3 p-3">
          <MoneyText paise={fee.amountPaise} className="font-semibold text-heading" />
          <Link
            href={`/sites/${siteId}/receipts/${fee.paymentId}` as Route}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            <ReceiptTextIcon data-icon="inline-start" aria-hidden="true" />
            {t("receipt", { number: fee.receiptNumber })}
          </Link>
        </li>
      ))}
    </ul>
  );
}
