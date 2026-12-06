import type { ReceiptSummary } from "@site-saathi/api/modules/payments/schema";
import { siteAddressParts, type SiteAddress } from "@site-saathi/api/modules/sites/rules";
import { formatDate, formatDateTime, formatMoney, formatPhone } from "@site-saathi/i18n/format";
import { Separator } from "@site-saathi/ui/components/separator";
import { Wordmark } from "@site-saathi/ui/components/wordmark";
import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { cn } from "@site-saathi/ui/lib/utils";
import { useTranslations } from "next-intl";

import { STATE_MESSAGE_KEYS } from "@/i18n/site-profile-keys";

import { AreaText } from "./area-text";
import { DateTimeText } from "./date-time-text";
import { MoneyText } from "./money-text";
import { useRowName } from "./schedule-names";
import { StatusBadge } from "./status-badge";

export type ReceiptLayoutProps = {
  /**
   * `original` only for the first print of a new booking; every later print says "Duplicate copy"
   * in the header (spec 0005, AC-11).
   */
  copy: "original" | "duplicate";
  /** From #7's receipt numbering: `AP/2026-27/00045`. */
  receiptNumber: string;
  /** `AP-B-0012`; null for a token, which belongs to no booking (spec 0016). */
  bookingNumber: string | null;
  issuedAt: Date | string;
  amountPaise: bigint;
  buyer: { name: string; phone: string };
  /** Missing for a launch registration fee, which belongs to no plot (spec 0018). */
  plot?: {
    number: string;
    status?: PlotStatus;
    areaSqFt?: number;
    size?: { widthFt: number; depthFt: number };
    description?: string;
  };
  /** The staff member who took the cash; null only if their account no longer exists. */
  receivedBy: string | null;
  /**
   * The site profile's address parts, printed as one line with the state's name, and its live RERA number (spec
   * 0012, AC-4, AC-7); either may be missing.
   */
  site: { name: string; address?: SiteAddress | null; rera?: string | null };
  /**
   * The booking's price (spec 0010, AC-16). A booking from before price lists has no list price and
   * prints its total alone.
   */
  price?: { listPricePaise: bigint | null; discountPaise: bigint; totalPaise: bigint };
  /** Spec 0011: an installment's amount reads "Installment received". Spec 0016: a token's reads "Token". */
  purpose?: "booking_amount" | "installment" | "token" | "refund" | "registration_fee";
  /** Spec 0016, AC-4: a token's receipt prints how long it held the plot when it was taken. */
  token?: { holdUntil: Date | string };
  /** Spec 0016, AC-9: a refund's receipt names the token receipt it paid back; staff paid it, not received it. */
  refund?: { tokenReceiptNumber: string };
  /**
   * Spec 0011, AC-13: the rows this payment went to, paid to date, payable, balance, and the next due, from the
   * payment's frozen summary. Receipts from before #12 have none and print as before.
   */
  schedule?: ReceiptSummary | null;
  /**
   * Spec 0018, AC-13: a launch registration fee prints its registration, the selections it bought at what fee each,
   * the launch start, and when selected plots must be paid for in cash.
   */
  registrationFee?: {
    registrationNumber: string;
    selections: number;
    feePerSelectionPaise: bigint;
    launchStartsAt: Date | string;
    cashDeadlineAt: Date | string | null;
  };
  className?: string;
};

/** Settled rows listed one by one on screen before the rest fold into one line. */
const LISTED_ROWS = 4;
/**
 * On paper only the first two are listed (three when that is all of them: a fold never stands for one row), so the
 * longest receipt stays one A5 page (AC-13).
 */
const PRINTED_ROWS = 2;

/** The schedule block (AC-13): what the payment settled, then the booking's totals and next due. */
function ScheduleBlock({ schedule }: { schedule: ReceiptSummary }) {
  const t = useTranslations("receipt.schedule");
  const rowName = useRowName();
  const listed = schedule.settled.slice(0, LISTED_ROWS);
  const printed = schedule.settled.length === PRINTED_ROWS + 1 ? PRINTED_ROWS + 1 : PRINTED_ROWS;
  const next = schedule.nextDue;
  const nextAmount = next ? formatMoney(next.leftPaise, { mode: "receipt" }) : "";
  const tokens = schedule.tokens ?? [];
  /** One line for the rows past `from`: how many, Paid in full only when every one is, and their sum. */
  const fold = (from: number, className: string) => {
    const rest = schedule.settled.slice(from);
    return rest.length > 0 ? (
      <li className={cn("flex-wrap items-baseline justify-between gap-x-3", className)}>
        <span className="text-heading">
          {t("settledRow", {
            name: t("moreRows", { count: rest.length }),
            state: rest.every((row) => row.nowPaid) ? t("paidInFull") : t("partPaid"),
          })}
        </span>
        <MoneyText
          paise={rest.reduce((sum, row) => sum + row.appliedPaise, 0n)}
          mode="receipt"
          className="text-heading"
        />
      </li>
    ) : null;
  };

  return (
    <section aria-label={t("title")} className="flex flex-col gap-2 text-sm print:gap-[1.5mm] print:text-[9pt]">
      {tokens.length > 0 ? (
        // Spec 0016, AC-10: tokens the booking applied ahead of this cash; paid to date below counts them.
        <ul className="flex flex-col gap-1 print:gap-[0.5mm]">
          {tokens.map((token) => (
            <li key={token.receiptNumber} className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="text-heading tabular-nums">{t("tokenApplied", { receipt: token.receiptNumber })}</span>
              <MoneyText paise={token.amountPaise} mode="receipt" className="text-heading" />
            </li>
          ))}
        </ul>
      ) : null}
      <p className="font-semibold text-heading">{t("appliedTo")}</p>
      <ul className="flex flex-col gap-1 print:gap-[0.5mm]">
        {listed.map((row, index) => (
          <li
            key={row.installmentId}
            className={cn("flex flex-wrap items-baseline justify-between gap-x-3", index >= printed && "print:hidden")}
          >
            <span className="text-heading">
              {t("settledRow", { name: rowName(row), state: row.nowPaid ? t("paidInFull") : t("partPaid") })}
            </span>
            <MoneyText paise={row.appliedPaise} mode="receipt" className="text-heading" />
          </li>
        ))}
        {fold(LISTED_ROWS, "flex print:hidden")}
        {fold(printed, "hidden print:flex")}
      </ul>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t pt-2 print:grid-cols-[auto_1fr_auto_1fr] print:gap-y-[0.5mm]">
        <dt className="text-muted-foreground">{t("paidToDate")}</dt>
        <dd className="text-right text-heading">
          <MoneyText paise={schedule.paidToDatePaise} mode="receipt" />
        </dd>
        <dt className="text-muted-foreground">{t("payable")}</dt>
        <dd className="text-right text-heading">
          <MoneyText paise={schedule.payablePaise} mode="receipt" />
        </dd>
        <dt className="text-muted-foreground">{t("balance")}</dt>
        <dd className="text-right font-semibold text-heading">
          <MoneyText paise={schedule.balancePaise} mode="receipt" />
        </dd>
        <dt className="text-muted-foreground">{t("nextDue")}</dt>
        <dd className="text-right text-heading">
          {next === null
            ? t("fullyPaid")
            : next.dueDate
              ? t("nextDueValue", { amount: nextAmount, date: formatDate(new Date(next.dueDate)) })
              : t("nextDueAwaiting", { amount: nextAmount, stage: next.stageName ?? "" })}
          {next ? <span className="block text-muted-foreground">{rowName(next)}</span> : null}
        </dd>
      </dl>
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_1fr] items-start gap-3 py-1.5 print:grid-cols-[30mm_1fr] print:py-[0.5mm]">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-heading">{children}</dd>
    </div>
  );
}

/**
 * A cash receipt that prints from the browser on one A5 portrait page (10mm margins, 11pt body)
 * with no app chrome. Long fields wrap to two lines, then truncate. The status chip keeps its
 * colors and pattern in print. The booking's List price, Discount (only above zero), and Total sit
 * above the payment lines (spec 0010, AC-16); the schedule block sits below the amount (spec 0011, AC-13).
 * On paper the spacing tightens and the amount takes one line, so the receipt with the longest block still fits.
 */
export function ReceiptLayout({
  copy,
  receiptNumber,
  bookingNumber,
  issuedAt,
  amountPaise,
  buyer,
  plot,
  receivedBy,
  site,
  price,
  purpose = "booking_amount",
  token,
  refund,
  schedule = null,
  registrationFee,
  className,
}: ReceiptLayoutProps) {
  const t = useTranslations("receipt");
  const booking = useTranslations("booking");
  const profile = useTranslations("siteProfile");
  const address = site.address
    ? siteAddressParts(site.address, (state) => profile(STATE_MESSAGE_KEYS[state])).join(", ")
    : "";

  return (
    <article
      data-slot="receipt"
      className={cn(
        "mx-auto flex w-full max-w-[148mm] flex-col gap-5 rounded-xl border bg-card p-6 text-base text-card-foreground shadow-card [page:receipt]",
        "print:max-w-none print:gap-[3mm] print:rounded-none print:border-0 print:p-0 print:text-[11pt] print:shadow-none",
        className,
      )}
    >
      <header className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="line-clamp-2 text-lg font-bold text-heading print:text-[13pt]">{site.name}</p>
          {address ? <p className="line-clamp-2 text-sm text-muted-foreground print:text-[9pt]">{address}</p> : null}
          {site.rera ? (
            <p className="text-sm wrap-anywhere text-muted-foreground tabular-nums print:text-[9pt]">
              {t("reraLine", { number: site.rera })}
            </p>
          ) : null}
        </div>
        <Wordmark className="shrink-0 text-base print:text-[11pt] [&>span]:size-6" />
      </header>

      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="flex flex-col items-start gap-1.5">
          {copy === "duplicate" ? (
            <p className="rounded-md border-2 border-heading px-2 py-0.5 text-sm font-bold tracking-wide text-heading uppercase print:text-[9pt]">
              {t("duplicateCopy")}
            </p>
          ) : null}
          <h2 className="text-xl font-bold tracking-tight print:text-[15pt]">
            {refund ? t("refundTitle") : t("title")}
          </h2>
        </div>
        <dl className="text-right text-sm print:text-[9pt]">
          <div className="flex justify-end gap-2">
            <dt className="text-muted-foreground">{t("receiptNumber")}</dt>
            <dd className="font-semibold text-heading tabular-nums">{receiptNumber}</dd>
          </div>
          {bookingNumber === null ? null : (
            <div className="flex justify-end gap-2">
              <dt className="text-muted-foreground">{t("bookingNumber")}</dt>
              <dd className="font-semibold text-heading tabular-nums">{bookingNumber}</dd>
            </div>
          )}
          {registrationFee ? (
            <div className="flex justify-end gap-2">
              <dt className="text-muted-foreground">{t("registrationNumber")}</dt>
              <dd className="font-semibold text-heading tabular-nums">{registrationFee.registrationNumber}</dd>
            </div>
          ) : null}
          <div className="flex justify-end gap-2">
            <dt className="text-muted-foreground">{t("issuedAt")}</dt>
            <dd className="text-heading">
              <DateTimeText value={issuedAt} />
            </dd>
          </div>
        </dl>
      </div>

      <Separator />

      <dl className="flex flex-col">
        <Row label={t("buyer")}>
          <span className="line-clamp-2 font-semibold">{buyer.name}</span>
        </Row>
        <Row label={t("mobile")}>
          <span className="tabular-nums">{formatPhone(buyer.phone)}</span>
        </Row>
        {plot ? (
          <Row label={t("plot")}>
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-semibold tabular-nums">{booking("plotNumber", { number: plot.number })}</span>
              {plot.status ? <StatusBadge status={plot.status} /> : null}
            </span>
            {plot.description ? (
              <span className="mt-1 line-clamp-2 block text-sm text-muted-foreground">{plot.description}</span>
            ) : null}
          </Row>
        ) : null}
        {registrationFee ? (
          <>
            <Row label={t("registrationFee")}>
              <span className="font-semibold tabular-nums">
                {t("registrationFeeLine", {
                  selections: registrationFee.selections,
                  fee: formatMoney(registrationFee.feePerSelectionPaise),
                })}
              </span>
            </Row>
            <Row label={t("launch")}>
              <DateTimeText value={registrationFee.launchStartsAt} className="font-semibold" />
            </Row>
          </>
        ) : null}
        {plot?.size ? (
          <Row label={t("size")}>
            <span className="tabular-nums">
              {booking("plotSize", { width: plot.size.widthFt, depth: plot.size.depthFt })}
            </span>
          </Row>
        ) : null}
        {plot?.areaSqFt !== undefined ? (
          <Row label={t("area")}>
            <AreaText sqFt={plot.areaSqFt} />
          </Row>
        ) : null}
        {price?.listPricePaise != null ? (
          <Row label={t("listPrice")}>
            <MoneyText paise={price.listPricePaise} mode="receipt" />
          </Row>
        ) : null}
        {price?.listPricePaise != null && price.discountPaise > 0n ? (
          <Row label={t("discount")}>
            <MoneyText paise={-price.discountPaise} mode="receipt" />
          </Row>
        ) : null}
        {price ? (
          <Row label={t("total")}>
            <MoneyText paise={price.totalPaise} mode="receipt" className="font-semibold" />
          </Row>
        ) : null}
        {refund ? (
          <Row label={t("refundOf")}>
            <span className="font-semibold tabular-nums">{refund.tokenReceiptNumber}</span>
          </Row>
        ) : null}
        {token ? (
          <Row label={t("heldUntil")}>
            <DateTimeText value={token.holdUntil} className="font-semibold" />
          </Row>
        ) : null}
        <Row label={t("paymentMode")}>{t("cash")}</Row>
      </dl>

      <div className="flex flex-col items-center gap-1 rounded-lg bg-muted px-4 py-4 text-center print:flex-row print:items-baseline print:justify-between print:py-[2mm] print:[print-color-adjust:exact]">
        <p className="text-sm text-muted-foreground">
          {purpose === "installment"
            ? t("installmentReceived")
            : purpose === "token"
              ? t("tokenReceived")
              : purpose === "refund"
                ? t("refundPaid")
                : purpose === "registration_fee"
                  ? t("registrationFeeReceived")
                  : t("amountReceived")}
        </p>
        <MoneyText paise={amountPaise} mode="receipt" className="text-3xl font-bold text-heading print:text-[16pt]" />
      </div>

      {schedule ? <ScheduleBlock schedule={schedule} /> : null}

      {registrationFee?.cashDeadlineAt ? (
        <p className="text-sm font-semibold text-heading print:text-[10pt]">
          {t("cashDeadline", { when: formatDateTime(registrationFee.cashDeadlineAt) })}
        </p>
      ) : null}

      <div className="flex items-end justify-between gap-6 pt-4 print:pt-[1mm]">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-sm text-muted-foreground">{refund ? t("paidBy") : t("receivedBy")}</p>
          <p className="line-clamp-2 font-semibold text-heading">{receivedBy ?? t("receivedByUnknown")}</p>
        </div>
        <div className="flex w-40 flex-col items-center gap-1 print:w-[40mm]">
          <div className="h-10 w-full border-b border-input print:h-[7mm]" />
          <p className="text-sm text-muted-foreground">{t("signature")}</p>
        </div>
      </div>

      <p className="text-xs text-muted-foreground print:text-[8pt]">{t("computerGenerated")}</p>
    </article>
  );
}
