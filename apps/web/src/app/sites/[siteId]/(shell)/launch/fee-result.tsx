"use client";

import { Alert, AlertDescription, AlertTitle } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { ArrowLeftIcon, CircleCheckIcon, InfoIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";

import { ReceiptLayout } from "@/components/domain/receipt-layout";
import { PrintReceiptButton, receiptLayoutProps, useReceiptPrint } from "@/components/domain/receipt-view";

import type { FeeRecorded } from "./take-fee";

/**
 * A registration fee just taken (spec 0018, AC-12, AC-13), with its receipt in the page so it prints alone on one A5
 * page: the first print of a new fee is the original, every later one a recorded duplicate (spec 0005, AC-11).
 */
export function FeeResult({ siteId, result, onBack }: { siteId: string; result: FeeRecorded; onBack: () => void }) {
  const t = useTranslations("launch.fee");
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
            {t("recorded", { number: result.payment.receiptNumber })}
          </h2>
        </AlertTitle>
        <AlertDescription>{t("receiptTitle")}</AlertDescription>
      </Alert>
      {result.replayed ? (
        <Alert variant="info" className="print:hidden">
          <InfoIcon aria-hidden="true" />
          <AlertDescription>{t("replayed")}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-3 print:hidden">
        <PrintReceiptButton onPrint={printing.print} pending={printing.pending} />
        <Button variant="outline" onClick={onBack}>
          <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
          {t("done")}
        </Button>
      </div>
      <ReceiptLayout {...receiptLayoutProps(result.receipt, printing.copy)} />
    </div>
  );
}
