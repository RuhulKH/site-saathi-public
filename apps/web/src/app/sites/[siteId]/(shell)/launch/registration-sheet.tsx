"use client";

import { selectionsLeftToBuy, windowRefusal, type LaunchStatus } from "@site-saathi/api/modules/launches/rules";
import { formatDateTime, formatPhone } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@site-saathi/ui/components/sheet";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@site-saathi/ui/components/dialog";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { toast } from "@site-saathi/ui/components/sonner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  HandCoinsIcon,
  IdCardIcon,
  PrinterIcon,
  ReceiptTextIcon,
  RefreshCwIcon,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { DateTimeText } from "@/components/domain/date-time-text";
import { MoneyText } from "@/components/domain/money-text";
import { CHANNEL_KEYS, CLOSED_REASON_KEYS, KYC_BASIC_KEYS } from "@/i18n/launch-keys";
import { useTRPC } from "@/utils/trpc";

import type { BuilderSettingsHref } from "../bookings/[bookingId]/kyc-consent";
import { KycPersonSheet } from "../bookings/[bookingId]/kyc-person-sheet";
import { TakeFeeDialog, type FeeRecorded } from "./take-fee";

/** The launch a registration sheet shows: the one `launches.get` lists, so the registration belongs to it. */
type SheetLaunch = {
  status: LaunchStatus;
  startsAt: Date | null;
  onlineClosesAt: Date | null;
  feePerSelectionPaise: bigint | null;
  maxSelections: number;
};

/**
 * One registration on the Launch screen (spec 0018, AC-11, AC-12, AC-14, AC-15): the buyer, where they registered,
 * their KYC basics in words with Enter KYC (spec 0017's person sheet aimed at the registration), the selections, the
 * fees with their receipts, Take fee, and Print pass once a fee is paid. On a cancelled or closed launch it is read
 * only: no Take fee, Reissue pass, or Print pass.
 */
export function RegistrationSheet({
  siteId,
  registrationId,
  launch,
  now,
  canTakeFee,
  canEditKyc,
  canReissue,
  builderSettingsHref,
  onOpenChange,
  onFeeRecorded,
}: {
  siteId: string;
  registrationId: string | null;
  /** The launch the registration is on, for the windows, the fee, and its cap. */
  launch: SheetLaunch;
  /** Postgres's clock as `launches.get` reported it, for the windows and refusals table. */
  now: Date;
  canTakeFee: boolean;
  canEditKyc: boolean;
  /** Staff and builder admins (`registration.create`) reissue a pass while the launch is published (AC-14). */
  canReissue: boolean;
  builderSettingsHref: BuilderSettingsHref;
  onOpenChange: (open: boolean) => void;
  onFeeRecorded: (result: FeeRecorded) => void;
}) {
  const t = useTranslations("launch.sheet");
  return (
    <Sheet open={registrationId !== null} onOpenChange={onOpenChange}>
      <SheetContent closeLabel={t("close")} className="md:max-w-lg">
        {registrationId ? (
          <RegistrationBody
            siteId={siteId}
            registrationId={registrationId}
            launch={launch}
            now={now}
            canTakeFee={canTakeFee}
            canEditKyc={canEditKyc}
            canReissue={canReissue}
            builderSettingsHref={builderSettingsHref}
            onFeeRecorded={onFeeRecorded}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function RegistrationBody({
  siteId,
  registrationId,
  launch,
  now,
  canTakeFee,
  canEditKyc,
  canReissue,
  builderSettingsHref,
  onFeeRecorded,
}: {
  siteId: string;
  registrationId: string;
  launch: SheetLaunch;
  now: Date;
  canTakeFee: boolean;
  canEditKyc: boolean;
  /** Staff and builder admins (`registration.create`) reissue a pass while the launch is published (AC-14). */
  canReissue: boolean;
  builderSettingsHref: BuilderSettingsHref;
  onFeeRecorded: (result: FeeRecorded) => void;
}) {
  const t = useTranslations("launch.sheet");
  const tl = useTranslations("launch");
  const trpc = useTRPC();
  const detail = useQuery(trpc.registrations.detail.queryOptions({ siteId, registrationId }));
  const [editingKyc, setEditingKyc] = useState(false);
  const [takingFee, setTakingFee] = useState(false);

  if (detail.isPending) {
    return (
      <>
        <SheetHeader>
          <SheetTitle>{t("loading")}</SheetTitle>
        </SheetHeader>
        <SheetBody>
          <p role="status" className="sr-only">
            {t("loading")}
          </p>
          <Skeleton className="h-64 rounded-lg" />
        </SheetBody>
      </>
    );
  }
  if (detail.isError) {
    return (
      <>
        <SheetHeader>
          <SheetTitle>{t("failed")}</SheetTitle>
        </SheetHeader>
        <SheetBody>
          <Alert variant="destructive">
            <CircleAlertIcon aria-hidden="true" />
            <AlertDescription className="flex flex-col items-start gap-3">
              {t("failed")}
              <Button type="button" variant="outline" onClick={() => void detail.refetch()}>
                {t("retry")}
              </Button>
            </AlertDescription>
          </Alert>
        </SheetBody>
      </>
    );
  }

  const registration = detail.data;
  const complete = registration.kycMissing.length === 0;
  const left = selectionsLeftToBuy(launch.maxSelections, registration.selectionsAllowed);
  // The pass shows only while the launch is published (AC-14); fees also close once selection opens (AC-12).
  const passOpen = launch.status === "published";
  const feeOpen = windowRefusal("record_fee", launch, now) === null && launch.feePerSelectionPaise !== null;
  const paid = registration.selectionsAllowed > 0;
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex flex-col gap-0.5 border-b py-3 last:border-0">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="font-medium text-heading">{value}</dd>
    </div>
  );

  return (
    <>
      <SheetHeader>
        <SheetTitle className="tabular-nums">{t("title", { number: registration.number })}</SheetTitle>
        <SheetDescription>
          {t("description", { name: registration.customer.name, mobile: formatPhone(registration.customer.mobile) })}
        </SheetDescription>
      </SheetHeader>
      <SheetBody className="flex flex-col gap-6 pb-6">
        <dl className="flex flex-col">
          {row(t("buyer"), registration.customer.name)}
          {row(t("mobile"), <span className="tabular-nums">{formatPhone(registration.customer.mobile)}</span>)}
          {row(t("channel"), tl(CHANNEL_KEYS[registration.channel]))}
          {row(t("registeredOn"), <DateTimeText value={registration.createdAt} />)}
        </dl>

        <section aria-labelledby="registration-kyc" className="flex flex-col gap-3 rounded-lg border p-4">
          <h3 id="registration-kyc" className="text-base font-semibold text-heading">
            {t("kyc")}
          </h3>
          {complete ? (
            <p className="flex items-center gap-2 text-success-text">
              <CircleCheckIcon aria-hidden="true" className="size-5" />
              {tl("kycBasics.complete")}
            </p>
          ) : (
            <p className="flex items-center gap-2 text-warning-text">
              <CircleAlertIcon aria-hidden="true" className="size-5" />
              {tl("kycBasics.missing", {
                items: registration.kycMissing.map((item) => tl(KYC_BASIC_KEYS[item])).join(", "),
              })}
            </p>
          )}
          <p className="text-sm text-muted-foreground">{t("kycHint")}</p>
          {canEditKyc ? (
            <div>
              <Button type="button" variant={complete ? "outline" : "default"} onClick={() => setEditingKyc(true)}>
                <IdCardIcon data-icon="inline-start" aria-hidden="true" />
                {t("enterKyc")}
              </Button>
            </div>
          ) : null}
        </section>

        <section aria-labelledby="registration-fees" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 id="registration-fees" className="text-base font-semibold text-heading">
              {t("fees")}
            </h3>
            <Badge variant="outline" className="tabular-nums">
              {t("selectionsValue", { allowed: registration.selectionsAllowed, used: registration.selectionsUsed })}
            </Badge>
          </div>
          {registration.fees.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("noFees")}</p>
          ) : (
            <ul className="flex flex-col divide-y rounded-lg border">
              {registration.fees.map((fee) => (
                <li key={fee.paymentId} className="flex flex-wrap items-center justify-between gap-3 p-3">
                  <div className="flex flex-col gap-0.5">
                    <MoneyText paise={fee.amountPaise} className="font-semibold text-heading" />
                    <span className="text-sm text-muted-foreground">
                      {t("feeRow", { selections: fee.selections, when: formatDateTime(fee.receivedAt) })}
                    </span>
                  </div>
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
          )}
          {feeOpen && canTakeFee && left === 0 ? <p className="text-sm text-muted-foreground">{t("atCap")}</p> : null}
        </section>
        {passOpen && !paid ? <p className="text-sm text-muted-foreground">{t("passAfterFee")}</p> : null}
      </SheetBody>
      <SheetFooter>
        {passOpen && paid ? (
          <Link
            href={`/sites/${siteId}/launch/registrations/${registration.id}/pass` as Route}
            className={buttonVariants({ variant: "outline" })}
          >
            <PrinterIcon data-icon="inline-start" aria-hidden="true" />
            {t("printPass")}
          </Link>
        ) : null}
        {passOpen && paid && canReissue ? <ReissuePass siteId={siteId} registrationId={registration.id} /> : null}
        {feeOpen && canTakeFee && left > 0 ? (
          <Button type="button" onClick={() => setTakingFee(true)}>
            <HandCoinsIcon data-icon="inline-start" aria-hidden="true" />
            {t("takeFee")}
          </Button>
        ) : null}
      </SheetFooter>

      {canEditKyc ? (
        <KycPersonSheet
          siteId={siteId}
          target={{ registrationId: registration.id }}
          person="buyer"
          kyc={registration.kyc}
          builderSettingsHref={builderSettingsHref}
          open={editingKyc}
          onOpenChange={setEditingKyc}
        />
      ) : null}
      {feeOpen && launch.feePerSelectionPaise !== null ? (
        <TakeFeeDialog
          open={takingFee}
          onOpenChange={setTakingFee}
          siteId={siteId}
          registrationId={registration.id}
          number={registration.number}
          name={registration.customer.name}
          allowed={registration.selectionsAllowed}
          cap={launch.maxSelections}
          feePerSelectionPaise={launch.feePerSelectionPaise}
          onRecorded={(result) => {
            setTakingFee(false);
            onFeeRecorded(result);
          }}
        />
      ) : null}
    </>
  );
}

/** Reissue pass (spec 0018, AC-14): after a confirm, a new code, so the old QR stops working at once. */
function ReissuePass({ siteId, registrationId }: { siteId: string; registrationId: string }) {
  const t = useTranslations("launch.sheet");
  const tl = useTranslations("launch");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const reissue = useMutation(trpc.registrations.reissuePass.mutationOptions());
  const confirm = () =>
    reissue.mutate(
      { siteId, registrationId },
      {
        onSuccess: (result) => {
          setOpen(false);
          if (result.outcome === "reissued") {
            toast.success(t("reissued"));
            void queryClient.invalidateQueries({ queryKey: trpc.registrations.detail.pathKey() });
            return;
          }
          toast.error(result.outcome === "no_selections" ? t("noSelections") : tl(CLOSED_REASON_KEYS[result.reason]));
        },
        onError: () => toast.error(t("reissueFailed")),
      },
    );
  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
        {t("reissue")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent closeLabel={t("close")}>
          <DialogHeader>
            <DialogTitle>{t("reissueTitle")}</DialogTitle>
            <DialogDescription>{t("reissueDescription")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {t("reissueKeep")}
            </Button>
            <Button type="button" loading={reissue.isPending} onClick={confirm}>
              {reissue.isPending ? t("reissuing") : t("reissueConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
