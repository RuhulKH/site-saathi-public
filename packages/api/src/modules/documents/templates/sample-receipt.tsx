/** @jsxImportSource react */
import { defaultLocale, timeZone } from "@site-saathi/i18n/config";
import { formatDateTime, formatMoney } from "@site-saathi/i18n/format";
import { getMessages } from "@site-saathi/i18n/messages";
import { createTranslator } from "use-intl/core";

import { DocumentShell } from "./document-shell";

export type SampleReceiptProps = {
  receiptNumber: string;
  customerName: string;
  amountPaise: bigint;
  issuedAt: Date;
};

/**
 * Working example for PDF rendering (spec 0001, AC-6): the ₹ sign plus one Devanagari
 * and one Gujarati line. Labels come from the same message files as the web app (spec 0002,
 * AC-5). Real document content and numbering belong to #33 and #7.
 */
export function SampleReceipt({ receiptNumber, customerName, amountPaise, issuedAt }: SampleReceiptProps) {
  const t = createTranslator({
    locale: defaultLocale,
    messages: getMessages(defaultLocale),
    namespace: "receipt",
    timeZone,
  });

  return (
    <DocumentShell title={t("documentTitle", { number: receiptNumber })}>
      <h1>{t("sampleTitle")}</h1>
      <table>
        <tbody>
          <tr>
            <th>{t("receiptNumber")}</th>
            <td>{receiptNumber}</td>
          </tr>
          <tr>
            <th>{t("customer")}</th>
            <td>{customerName}</td>
          </tr>
          <tr>
            <th>{t("amountReceived")}</th>
            <td>{formatMoney(amountPaise, { mode: "receipt" })}</td>
          </tr>
          <tr>
            <th>{t("issuedAt")}</th>
            <td>{formatDateTime(issuedAt)}</td>
          </tr>
        </tbody>
      </table>
      {/* Script samples that prove the Noto fonts load; not UI copy. */}
      {/* eslint-disable react/jsx-no-literals */}
      <p lang="hi">भुगतान प्राप्त हुआ, धन्यवाद।</p>
      <p lang="gu">ચુકવણી મળી, આભાર.</p>
      {/* eslint-enable react/jsx-no-literals */}
      <p className="muted">{t("sampleNote")}</p>
    </DocumentShell>
  );
}
