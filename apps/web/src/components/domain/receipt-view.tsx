"use client";

import type { AppRouter } from "@site-saathi/api/routers/index";
import { Button } from "@site-saathi/ui/components/button";
import { toast } from "@site-saathi/ui/components/sonner";
import { useMutation } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { PrinterIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { useTRPC } from "@/utils/trpc";

export type ReceiptData = inferRouterOutputs<AppRouter>["payments"]["receipt"];

/** The A5 layout's props from a receipt the API returned. */
export function receiptLayoutProps(receipt: ReceiptData, copy: ReceiptData["copy"]) {
  const { plot } = receipt;
  return {
    copy,
    receiptNumber: receipt.receiptNumber,
    bookingNumber: receipt.bookingNumber,
    issuedAt: receipt.issuedAt,
    amountPaise: receipt.amountPaise,
    buyer: { name: receipt.buyer.name, phone: receipt.buyer.mobile },
    // Spec 0018: a launch registration fee belongs to no plot.
    plot: plot
      ? {
          number: plot.number,
          // Spec 0016: a token holds the plot; a refund's plot may be anything by now, so it shows no status.
          status:
            receipt.purpose === "token"
              ? ("held" as const)
              : receipt.purpose === "refund"
                ? undefined
                : ("booked" as const),
          areaSqFt: plot.areaSqft,
          size:
            plot.widthFt !== null && plot.depthFt !== null
              ? { widthFt: plot.widthFt, depthFt: plot.depthFt }
              : undefined,
        }
      : undefined,
    receivedBy: receipt.receivedBy,
    site: receipt.site,
    price:
      receipt.totalPaise === null
        ? undefined
        : {
            listPricePaise: receipt.listPricePaise,
            discountPaise: receipt.discountPaise ?? 0n,
            totalPaise: receipt.totalPaise,
          },
    purpose: receipt.purpose,
    token: receipt.token,
    refund: receipt.refund,
    schedule: receipt.schedule,
    registrationFee: receipt.registrationFee,
  };
}

/**
 * The print rule (spec 0005, AC-11): a press while the view shows the original prints it and flips
 * the view to a duplicate, with no log; a press on a duplicate records `receipt.reprinted` first,
 * then prints. A failed log does not print.
 */
export function useReceiptPrint({
  siteId,
  paymentId,
  initialCopy,
}: {
  siteId: string;
  paymentId: string;
  initialCopy: ReceiptData["copy"];
}) {
  const t = useTranslations("receipt");
  const trpc = useTRPC();
  const [copy, setCopy] = useState(initialCopy);
  const logReprint = useMutation(trpc.payments.logReprint.mutationOptions());

  const print = () => {
    if (copy === "original") {
      window.print();
      setCopy("duplicate");
      return;
    }
    logReprint.mutate(
      { siteId, paymentId },
      {
        onSuccess: () => window.print(),
        onError: () => toast.error(t("reprintFailed"), { action: { label: t("retry"), onClick: print } }),
      },
    );
  };

  return { copy, print, pending: logReprint.isPending };
}

/** The Print button; hidden on paper. */
export function PrintReceiptButton({ onPrint, pending }: { onPrint: () => void; pending: boolean }) {
  const t = useTranslations("receipt");
  return (
    <Button className="print:hidden" loading={pending} onClick={onPrint}>
      {pending ? (
        t("recordingReprint")
      ) : (
        <>
          <PrinterIcon data-icon="inline-start" aria-hidden="true" />
          {t("print")}
        </>
      )}
    </Button>
  );
}
