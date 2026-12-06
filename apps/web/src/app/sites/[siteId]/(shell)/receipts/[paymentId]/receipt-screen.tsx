"use client";

import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { PageHeader } from "@site-saathi/ui/components/app-shell";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { CircleAlertIcon, HistoryIcon } from "lucide-react";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import Link from "next/link";

import { ReceiptLayout } from "@/components/domain/receipt-layout";
import {
  PrintReceiptButton,
  receiptLayoutProps,
  useReceiptPrint,
  type ReceiptData,
} from "@/components/domain/receipt-view";
import { useTRPC } from "@/utils/trpc";

type ReceiptScreenProps = { siteId: string; paymentId: string; canPrint: boolean; canViewHistory: boolean };

export function ReceiptScreen({ siteId, paymentId, canPrint, canViewHistory }: ReceiptScreenProps) {
  const t = useTranslations("receipt");
  const trpc = useTRPC();
  const receipt = useQuery(trpc.payments.receipt.queryOptions({ siteId, paymentId }));

  if (receipt.isPending) {
    return (
      <div className="flex flex-col gap-6">
        <p role="status" className="sr-only">
          {t("page.loading")}
        </p>
        <Skeleton className="h-9 w-64" />
        <Skeleton className="mx-auto h-[36rem] w-full max-w-[148mm] rounded-xl" />
      </div>
    );
  }

  if (receipt.isError) {
    return (
      <Alert variant="destructive">
        <CircleAlertIcon aria-hidden="true" />
        <AlertDescription className="flex flex-col items-start gap-3">
          {t("page.failed")}
          <Button variant="outline" onClick={() => void receipt.refetch()}>
            {t("retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <LoadedReceipt
      receipt={receipt.data}
      siteId={siteId}
      paymentId={paymentId}
      canPrint={canPrint}
      canViewHistory={canViewHistory}
    />
  );
}

function LoadedReceipt({
  receipt,
  siteId,
  paymentId,
  canPrint,
  canViewHistory,
}: ReceiptScreenProps & { receipt: ReceiptData }) {
  const t = useTranslations("receipt");
  // This page is always a duplicate: every print here is a reprint (AC-11).
  const printing = useReceiptPrint({ siteId, paymentId, initialCopy: "duplicate" });

  return (
    <>
      <PageHeader
        className="print:hidden"
        title={t("page.title", { number: receipt.receiptNumber })}
        description={
          receipt.registrationFee
            ? t("page.registrationFeeDescription", { registration: receipt.registrationFee.registrationNumber })
            : receipt.bookingNumber !== null
              ? t("page.description", { booking: receipt.bookingNumber, plot: receipt.plot?.number ?? "" })
              : receipt.purpose === "refund"
                ? t("page.refundDescription", { plot: receipt.plot?.number ?? "" })
                : t("page.tokenDescription", { plot: receipt.plot?.number ?? "" })
        }
        actions={
          <>
            {canViewHistory ? (
              <Link
                href={`/sites/${siteId}/history/payment/${paymentId}` as Route}
                className={buttonVariants({ variant: "outline" })}
              >
                <HistoryIcon data-icon="inline-start" aria-hidden="true" />
                {t("page.history")}
              </Link>
            ) : null}
            {canPrint ? <PrintReceiptButton onPrint={printing.print} pending={printing.pending} /> : null}
          </>
        }
      />
      {canPrint ? <p className="mb-4 text-sm text-muted-foreground print:hidden">{t("page.printHint")}</p> : null}
      <ReceiptLayout {...receiptLayoutProps(receipt, printing.copy)} />
    </>
  );
}
