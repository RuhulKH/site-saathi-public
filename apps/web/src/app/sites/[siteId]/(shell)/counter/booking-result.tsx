"use client";

import { Alert, AlertDescription, AlertTitle } from "@site-saathi/ui/components/alert";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import { CircleCheckIcon, HistoryIcon, IdCardIcon, InfoIcon } from "lucide-react";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useEffect, useRef } from "react";

import { ReceiptLayout } from "@/components/domain/receipt-layout";
import { PrintReceiptButton, receiptLayoutProps, useReceiptPrint } from "@/components/domain/receipt-view";

import type { Booked } from "./cash-entry";

/**
 * A booking's result (spec 0005, AC-5, AC-11): the receipt as the response gives it. The first
 * print of a new booking is the original and flips the view to a duplicate; a replay's is a
 * duplicate from the start, and every duplicate print is recorded before it prints.
 */
export function BookingResult({
  siteId,
  result,
  canViewHistory,
  onNext,
}: {
  siteId: string;
  result: Booked;
  canViewHistory: boolean;
  onNext: () => void;
}) {
  const t = useTranslations("counter");
  const printing = useReceiptPrint({ siteId, paymentId: result.payment.id, initialCopy: result.receipt.copy });
  const heading = useRef<HTMLHeadingElement>(null);

  // The outcome is the next thing to read: move focus to it.
  useEffect(() => {
    heading.current?.focus();
  }, []);

  return (
    <div className="flex flex-col gap-5">
      <Alert variant="success" role="status" className="print:hidden">
        <CircleCheckIcon aria-hidden="true" />
        <AlertTitle>
          <h2 ref={heading} tabIndex={-1} className="outline-none">
            {t("result.title", { number: result.receipt.plot?.number ?? "" })}
          </h2>
        </AlertTitle>
        <AlertDescription>
          {t("result.detail", { booking: result.booking.number, receipt: result.payment.receiptNumber })}
        </AlertDescription>
      </Alert>
      {result.replayed ? (
        <Alert variant="info" className="print:hidden">
          <InfoIcon aria-hidden="true" />
          <AlertDescription>{t("result.replayed")}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-3 print:hidden">
        <PrintReceiptButton onPrint={printing.print} pending={printing.pending} />
        <Button variant="outline" onClick={onNext}>
          {t("result.next")}
        </Button>
        {/* Spec 0017: KYC never holds up the queue, but the papers are best captured the same day. */}
        <Link
          href={`/sites/${siteId}/bookings/${result.booking.id}#kyc` as Route}
          className={buttonVariants({ variant: "outline" })}
        >
          <IdCardIcon data-icon="inline-start" aria-hidden="true" />
          {t("result.addKyc")}
        </Link>
        {canViewHistory ? (
          <Link
            href={`/sites/${siteId}/history/booking/${result.booking.id}` as Route}
            className={buttonVariants({ variant: "ghost" })}
          >
            <HistoryIcon data-icon="inline-start" aria-hidden="true" />
            {t("result.history")}
          </Link>
        ) : null}
      </div>
      <ReceiptLayout {...receiptLayoutProps(result.receipt, printing.copy)} />
    </div>
  );
}
