import { PageHeader } from "@site-saathi/ui/components/app-shell";
import { getTranslations } from "next-intl/server";

import { ReceiptLayout } from "@/components/domain/receipt-layout";

import { SAMPLE_RECEIPT } from "../sample-data";
import { ShellDemo } from "../shell/shell-demo";
import { PrintButton } from "./print-button";

/** The A5 print check (AC-9): the receipt inside the real shell, which must not print. */
export default async function ReceiptPrintPage() {
  const t = await getTranslations("receipt");
  return (
    <ShellDemo role={null}>
      <PageHeader title={t("title")} actions={<PrintButton label={t("print")} />} className="print:hidden" />
      <ReceiptLayout {...SAMPLE_RECEIPT} />
    </ShellDemo>
  );
}
