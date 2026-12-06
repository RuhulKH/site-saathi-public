"use client";

import { formatMoney } from "@site-saathi/i18n/format";
import { Alert, AlertDescription, AlertTitle } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { CircleCheckIcon, InfoIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";

import type { ReleasedRefund } from "@/components/domain/release-hold-dialog";
import { ReceiptLayout } from "@/components/domain/receipt-layout";
import { PrintReceiptButton, receiptLayoutProps, useReceiptPrint } from "@/components/domain/receipt-view";

/** A refund just paid (spec 0016, AC-7, AC-9); `replayed` when the same `clientRef` came again. */
export type RefundPaid = ReleasedRefund & { replayed?: boolean };

/**
 * A refund's result: its receipt printed like any other (spec 0005, AC-11): the first print of a new refund is the
 * original, every later one a recorded duplicate. The action moves on.
 */
export function RefundResult({
  siteId,
  result,
  actionLabel,
  onAction,
}: {
  siteId: string;
  result: RefundPaid;
  actionLabel: string;
  onAction: () => void;
}) {
  const t = useTranslations("counter");
  const { receipt } = result;
  const printing = useReceiptPrint({ siteId, paymentId: result.paymentId, initialCopy: receipt.copy });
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
            {t("refundResult.title", { receipt: receipt.receiptNumber })}
          </h2>
        </AlertTitle>
        <AlertDescription>
          {t("refundResult.detail", {
            amount: formatMoney(receipt.amountPaise),
            name: receipt.buyer.name,
            token: receipt.refund?.tokenReceiptNumber ?? "",
          })}
        </AlertDescription>
      </Alert>
      {result.replayed ? (
        <Alert variant="info" className="print:hidden">
          <InfoIcon aria-hidden="true" />
          <AlertDescription>{t("refundResult.replayed")}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-3 print:hidden">
        <PrintReceiptButton onPrint={printing.print} pending={printing.pending} />
        <Button variant="outline" onClick={onAction}>
          {actionLabel}
        </Button>
      </div>
      <ReceiptLayout {...receiptLayoutProps(receipt, printing.copy)} />
    </div>
  );
}
