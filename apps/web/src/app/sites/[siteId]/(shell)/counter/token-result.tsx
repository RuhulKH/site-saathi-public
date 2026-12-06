"use client";

import { Alert, AlertDescription, AlertTitle } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { CircleCheckIcon, InfoIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";

import { ReceiptLayout } from "@/components/domain/receipt-layout";
import { deadlineText } from "@/components/domain/time-left";
import {
  PrintReceiptButton,
  receiptLayoutProps,
  useReceiptPrint,
  type ReceiptData,
} from "@/components/domain/receipt-view";

/** A token just taken, by Take token or Hold with token (spec 0016, AC-4, AC-5), with its receipt. */
export type TokenTaken = {
  holdId: string;
  paymentId: string;
  expiresAt: Date;
  /** The same `clientRef` came again: nothing new was written, and the receipt is a duplicate. */
  replayed: boolean;
  receipt: ReceiptData;
};

/**
 * A token's result: the receipt as the response gives it, printed like a booking's (spec 0005, AC-11): the first print
 * of a new token is the original, every later one a recorded duplicate. Open the hold goes on to its cash entry.
 */
export function TokenResult({
  siteId,
  result,
  onOpenHold,
}: {
  siteId: string;
  result: TokenTaken;
  onOpenHold: (holdId: string) => void;
}) {
  const t = useTranslations("counter");
  const printing = useReceiptPrint({ siteId, paymentId: result.paymentId, initialCopy: result.receipt.copy });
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
            {t("tokenResult.title", { number: result.receipt.plot?.number ?? "" })}
          </h2>
        </AlertTitle>
        <AlertDescription>
          {t("tokenResult.detail", {
            receipt: result.receipt.receiptNumber,
            name: result.receipt.buyer.name,
            time: deadlineText(result.expiresAt, result.receipt.issuedAt),
          })}
        </AlertDescription>
      </Alert>
      {result.replayed ? (
        <Alert variant="info" className="print:hidden">
          <InfoIcon aria-hidden="true" />
          <AlertDescription>{t("tokenResult.replayed")}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-3 print:hidden">
        <PrintReceiptButton onPrint={printing.print} pending={printing.pending} />
        <Button variant="outline" onClick={() => onOpenHold(result.holdId)}>
          {t("tokenResult.openHold")}
        </Button>
      </div>
      <ReceiptLayout {...receiptLayoutProps(result.receipt, printing.copy)} />
    </div>
  );
}
