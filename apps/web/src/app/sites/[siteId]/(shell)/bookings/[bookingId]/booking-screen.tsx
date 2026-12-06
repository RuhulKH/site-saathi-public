"use client";

import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatDate, formatMoney, formatPhone } from "@site-saathi/i18n/format";
import { Alert, AlertDescription, AlertTitle } from "@site-saathi/ui/components/alert";
import { PageHeader } from "@site-saathi/ui/components/app-shell";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@site-saathi/ui/components/table";
import { useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CalendarSyncIcon, CircleAlertIcon, HistoryIcon, InfoIcon } from "lucide-react";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useId, useState } from "react";

import { CollectForm } from "@/components/domain/collect-form";
import { DateTimeText } from "@/components/domain/date-time-text";
import { KycStatusText } from "@/components/domain/kyc-status";
import { MoneyText } from "@/components/domain/money-text";
import { SalePriceBody } from "@/components/domain/sale-price-body";
import { useRowName } from "@/components/domain/schedule-names";
import { ScheduleTable } from "@/components/domain/schedule-table";
import { BOOKING_STATUS_KEYS, PAYMENT_PURPOSE_KEYS, PLAN_TYPE_KEYS } from "@/i18n/schedule-keys";
import { useTRPC } from "@/utils/trpc";

import { ChangePlanSheet } from "./change-plan-sheet";
import { KycSection, type KycPermissions } from "./kyc-section";

export type BookingDetail = inferRouterOutputs<AppRouter>["bookings"]["detail"];

type BookingScreenProps = {
  siteId: string;
  bookingId: string;
  canCollect: boolean;
  canChangePlan: boolean;
  canViewHistory: boolean;
  /** Spec 0017: what the caller may do with KYC; with no `canView`, the booking shows the KYC status alone. */
  kyc?: KycAccess;
};

/** The KYC section is for `customer.view_kyc` mode `all` (builder admins and site staff). */
export type KycAccess = KycPermissions & { canView: boolean };

const NO_KYC: KycAccess = {
  canView: false,
  canEdit: false,
  canVerify: false,
  canViewDocuments: false,
  canEditParties: false,
  builderSettingsHref: null,
};

export function BookingScreen({
  siteId,
  bookingId,
  canCollect,
  canChangePlan,
  canViewHistory,
  kyc = NO_KYC,
}: BookingScreenProps) {
  const t = useTranslations("schedule.booking");
  const trpc = useTRPC();
  const detail = useQuery(trpc.bookings.detail.queryOptions({ siteId, bookingId }));

  if (detail.isPending) {
    return (
      <div className="flex flex-col gap-6">
        <p role="status" className="sr-only">
          {t("loading")}
        </p>
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-40 rounded-xl" />
        <Skeleton className="h-80 rounded-xl" />
      </div>
    );
  }
  if (detail.isError) {
    return (
      <Alert variant="destructive">
        <CircleAlertIcon aria-hidden="true" />
        <AlertDescription className="flex flex-col items-start gap-3">
          {t("failed")}
          <Button variant="outline" onClick={() => void detail.refetch()}>
            {t("retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <LoadedBooking
      siteId={siteId}
      detail={detail.data}
      canCollect={canCollect}
      canChangePlan={canChangePlan}
      canViewHistory={canViewHistory}
      kyc={kyc}
    />
  );
}

/** One label and value of a card's description list. */
function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-1.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right text-heading">{children}</dd>
    </div>
  );
}

/**
 * The booking page (spec 0011, AC-11): totals and Collect payment first, then the plan, summary, and sale price,
 * the schedule, the payments with their receipts, and the plan history. Cards stack on a phone; the tables
 * scroll sideways in their own regions. Builder admins change an active booking's plan (or set a first one) in
 * a sheet (AC-8 to AC-10).
 */
function LoadedBooking({
  siteId,
  detail,
  canCollect,
  canChangePlan,
  canViewHistory,
  kyc,
}: {
  siteId: string;
  detail: BookingDetail;
  canCollect: boolean;
  canChangePlan: boolean;
  canViewHistory: boolean;
  kyc: KycAccess;
}) {
  const t = useTranslations("schedule.booking");
  const tp = useTranslations("plans");
  const tc = useTranslations("schedule.collect");
  const ts = useTranslations("schedule");
  const rowName = useRowName();
  const tx = useTranslations("schedule.changePlan");
  const tk = useTranslations("kyc");
  const id = useId();
  const [changing, setChanging] = useState(false);
  const { booking, plan, totals, nextDue } = detail;
  const collectable = booking.status === "active" && plan !== null;
  const changeable = canChangePlan && booking.status === "active";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("title", { number: booking.number })}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>{t("description", { plot: booking.plot.number, buyer: booking.buyer.name })}</span>
            <KycStatusText status={detail.kycStatus} />
            {kyc.canView ? (
              <a href="#kyc" className="focus-ring rounded-sm text-sm text-primary underline underline-offset-4">
                {tk("header.goTo")}
              </a>
            ) : null}
          </span>
        }
        actions={
          changeable || canViewHistory ? (
            <div className="flex flex-wrap gap-2">
              {changeable ? (
                <Button variant="outline" onClick={() => setChanging(true)}>
                  <CalendarSyncIcon data-icon="inline-start" aria-hidden="true" />
                  {plan ? tx("open") : tx("openFirst")}
                </Button>
              ) : null}
              {canViewHistory ? (
                <Link
                  href={`/sites/${siteId}/history/booking/${booking.id}` as Route}
                  className={buttonVariants({ variant: "outline" })}
                >
                  <HistoryIcon data-icon="inline-start" aria-hidden="true" />
                  {t("history")}
                </Link>
              ) : null}
            </div>
          ) : null
        }
      />
      {changeable ? (
        <ChangePlanSheet siteId={siteId} detail={detail} open={changing} onOpenChange={setChanging} />
      ) : null}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>
              <h2 id={`${id}-totals`}>{t("totals.title")}</h2>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <dl aria-labelledby={`${id}-totals`} className="flex flex-col divide-y">
              <Item label={t("totals.payable")}>
                <MoneyText paise={totals.payablePaise} />
              </Item>
              <Item label={t("totals.paid")}>
                <MoneyText paise={totals.paidPaise} />
              </Item>
              <Item label={t("totals.balance")}>
                <MoneyText paise={totals.balancePaise} className="text-lg font-bold" />
              </Item>
              <Item label={t("totals.overdue")}>
                <MoneyText
                  paise={totals.overduePaise}
                  className={totals.overduePaise > 0n ? "font-semibold" : undefined}
                />
              </Item>
              {plan ? (
                <Item label={t("totals.nextDue")}>
                  {nextDue === null ? (
                    t("totals.fullyPaid")
                  ) : (
                    <>
                      {nextDue.dueDate
                        ? t("totals.nextDueValue", {
                            amount: formatMoney(nextDue.leftPaise),
                            date: formatDate(new Date(nextDue.dueDate)),
                          })
                        : t("totals.nextDueAwaiting", {
                            amount: formatMoney(nextDue.leftPaise),
                            stage: nextDue.stageName ?? "",
                          })}
                      <span className="block text-sm text-muted-foreground">{rowName(nextDue)}</span>
                    </>
                  )}
                </Item>
              ) : null}
            </dl>
          </CardContent>
        </Card>

        {canCollect ? (
          <Card>
            <CardHeader>
              <CardTitle>
                <h2>{tc("title")}</h2>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <CollectForm
                siteId={siteId}
                bookingId={booking.id}
                balancePaise={totals.balancePaise}
                unavailable={
                  collectable
                    ? null
                    : plan === null
                      ? tc("noPlan")
                      : tc("notActive", { status: t(BOOKING_STATUS_KEYS[booking.status]) })
                }
              />
            </CardContent>
          </Card>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>
              <h2 id={`${id}-plan`}>{t("plan.title")}</h2>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {plan ? (
              <dl aria-labelledby={`${id}-plan`} className="flex flex-col divide-y">
                <Item label={t("plan.name")}>{plan.name ?? tp("customBooking")}</Item>
                {plan.type ? <Item label={t("plan.type")}>{tp(PLAN_TYPE_KEYS[plan.type])}</Item> : null}
                {plan.discountPaise > 0n ? (
                  <Item label={t("plan.discount")}>
                    <MoneyText paise={-plan.discountPaise} />
                  </Item>
                ) : null}
                <Item label={t("plan.payable")}>
                  <MoneyText paise={plan.payablePaise} className="font-semibold" />
                </Item>
                <Item label={t("plan.startsOn")}>
                  <DateTimeText value={plan.startsOn} variant="date" />
                </Item>
              </dl>
            ) : (
              <Alert variant="info">
                <InfoIcon aria-hidden="true" />
                <AlertTitle>{t("plan.none")}</AlertTitle>
                <AlertDescription>{t("plan.noneDetail")}</AlertDescription>
              </Alert>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <h2 id={`${id}-summary`}>{t("summary.title")}</h2>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <dl aria-labelledby={`${id}-summary`} className="flex flex-col divide-y">
              <Item label={t("summary.number")}>
                <span className="tabular-nums">{booking.number}</span>
              </Item>
              <Item label={t("summary.status")}>
                <Badge variant="outline">{t(BOOKING_STATUS_KEYS[booking.status])}</Badge>
              </Item>
              <Item label={t("summary.plot")}>
                <span className="tabular-nums">{booking.plot.number}</span>
              </Item>
              <Item label={t("summary.buyer")}>{booking.buyer.name}</Item>
              <Item label={t("summary.mobile")}>
                <span className="tabular-nums">{formatPhone(booking.buyer.mobile)}</span>
              </Item>
              <Item label={t("summary.bookedAt")}>
                <DateTimeText value={booking.bookedAt} />
              </Item>
            </dl>
          </CardContent>
        </Card>

        <SalePriceCard sale={detail.salePrice} />
      </div>

      {kyc.canView ? <KycSection siteId={siteId} bookingId={booking.id} {...kyc} /> : null}

      {detail.rows.length > 0 ? (
        <section aria-labelledby={`${id}-schedule`} className="flex flex-col gap-3">
          <h2 id={`${id}-schedule`} className="text-lg font-semibold text-heading">
            {ts("table.caption")}
          </h2>
          <ScheduleTable rows={detail.rows} />
        </section>
      ) : null}

      <PaymentsSection siteId={siteId} payments={detail.payments} />
      {detail.planHistory.length > 0 ? <PlanHistorySection history={detail.planHistory} /> : null}
    </div>
  );
}

function SalePriceCard({ sale }: { sale: BookingDetail["salePrice"] }) {
  const t = useTranslations("prices");
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{t("sale.title")}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-1">
        <SalePriceBody sale={sale} />
      </CardContent>
    </Card>
  );
}

/** Every payment on the booking, each linking to its receipt (AC-11). */
function PaymentsSection({ siteId, payments }: { siteId: string; payments: BookingDetail["payments"] }) {
  const t = useTranslations("schedule.booking.payments");
  const id = useId();
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-3">
      <h2 id={`${id}-title`} className="text-lg font-semibold text-heading">
        {t("title")}
      </h2>
      {payments.length === 0 ? (
        <p className="text-muted-foreground">{t("empty")}</p>
      ) : (
        <Table
          className="min-w-[40rem]"
          containerProps={{ role: "region", "aria-labelledby": `${id}-title`, tabIndex: 0 }}
        >
          <TableCaption className="sr-only">{t("title")}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t("receipt")}</TableHead>
              <TableHead scope="col">{t("when")}</TableHead>
              <TableHead scope="col">{t("purpose")}</TableHead>
              <TableHead scope="col" className="text-right">
                {t("amount")}
              </TableHead>
              <TableHead scope="col">{t("receivedBy")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {payments.map((payment) => (
              <TableRow key={payment.id}>
                <TableHead scope="row" className="font-semibold tabular-nums">
                  {payment.receiptNumber ? (
                    <Link
                      href={`/sites/${siteId}/receipts/${payment.id}` as Route}
                      className="underline underline-offset-4"
                      aria-label={t("openReceipt", { number: payment.receiptNumber })}
                    >
                      {payment.receiptNumber}
                    </Link>
                  ) : null}
                </TableHead>
                <TableCell>
                  <DateTimeText value={payment.receivedAt} />
                </TableCell>
                <TableCell>{t(PAYMENT_PURPOSE_KEYS[payment.purpose])}</TableCell>
                <TableCell className="text-right">
                  <MoneyText paise={payment.direction === "outgoing" ? -payment.amountPaise : payment.amountPaise} />
                </TableCell>
                <TableCell>{payment.receivedBy ?? t("receivedByUnknown")}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

/** Each plan the booking was given, newest last, with who, when, and (for those who see every booking) why. */
function PlanHistorySection({ history }: { history: BookingDetail["planHistory"] }) {
  const t = useTranslations("schedule.booking.planHistory");
  const tp = useTranslations("plans");
  const id = useId();
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-3">
      <h2 id={`${id}-title`} className="text-lg font-semibold text-heading">
        {t("title")}
      </h2>
      <ol className="flex flex-col divide-y rounded-xl border bg-card">
        {history.map((entry) => (
          <li key={entry.seq} className="flex flex-col gap-1 px-4 py-3">
            <p className="flex flex-wrap items-center gap-2 font-semibold text-heading">
              {entry.name ?? tp("customBooking")}
              {entry.status === "current" ? <Badge variant="outline">{t("current")}</Badge> : null}
            </p>
            <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
              <span>{entry.assignedBy ?? t("unknown")}</span>
              <DateTimeText value={entry.assignedAt} />
            </p>
            <p className="text-sm text-heading">{entry.reason ?? (entry.seq === 1 ? t("atBooking") : null)}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
