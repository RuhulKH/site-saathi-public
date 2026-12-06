"use client";

import { formatPhone } from "@site-saathi/i18n/format";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import { PLOT_STATUSES } from "@site-saathi/ui/lib/plot-status";
import { cn } from "@site-saathi/ui/lib/utils";
import { PrinterIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState } from "react";

import { AmountDisplay } from "@/components/domain/amount-display";
import { AreaText } from "@/components/domain/area-text";
import { DateTimeText } from "@/components/domain/date-time-text";
import { LiveAlert } from "@/components/domain/live-alert";
import { MoneyText } from "@/components/domain/money-text";
import { PlotTile } from "@/components/domain/plot-tile";
import { ReceiptLayout } from "@/components/domain/receipt-layout";
import { StatusBadge } from "@/components/domain/status-badge";

import { SAMPLE_PLOTS, SAMPLE_RECEIPT } from "../sample-data";
import { GallerySection, Specimen, StateLabel } from "./gallery-section";

// Simulates Windows high contrast inside the page: system colors, no fills or patterns, and the
// status letter beside the number. Real forced colors mode is checked with browser emulation.
const SIMULATED_FORCED_COLORS =
  "[&_[data-plot-status]]:[background:Canvas] [&_[data-plot-status]]:[color:CanvasText] [&_[data-plot-status]]:[border-color:CanvasText] [&_[data-forced-letter]]:inline";

const VIEWS = [
  { key: "states.light", props: {}, className: "bg-background" },
  { key: "states.venue", props: { "data-theme": "venue" }, className: "" },
  { key: "states.forcedColors", props: {}, className: cn("bg-[Canvas]", SIMULATED_FORCED_COLORS) },
] as const;

export function StatusSection() {
  const t = useTranslations("dev.status");
  const g = useTranslations("dev.gallery");
  const money = useTranslations("money");
  const [alertOpen, setAlertOpen] = useState(true);

  const moneyRows = [
    { key: "moneyRows.full", value: <MoneyText paise={12_50_000_00n} /> },
    { key: "moneyRows.fullPaise", value: <MoneyText paise={12_50_000_50n} /> },
    { key: "moneyRows.short", value: <MoneyText paise={1_25_00_000_00n} mode="short" /> },
    { key: "moneyRows.receipt", value: <MoneyText paise={1_200_00n} mode="receipt" /> },
    { key: "moneyRows.negative", value: <MoneyText paise={-1_25_000_00n} /> },
    { key: "moneyRows.date", value: <DateTimeText value="2026-09-05T00:00:00+05:30" /> },
    { key: "moneyRows.area", value: <AreaText sqFt={100000.5} /> },
    { key: "moneyRows.phone", value: <span className="tabular-nums">{formatPhone("+919876543210")}</span> },
  ] as const;

  return (
    <GallerySection id="status" title={g("sections.status")}>
      {VIEWS.map((view) => (
        <div key={view.key} {...view.props} className={cn("flex flex-col gap-4 rounded-xl border p-5", view.className)}>
          <StateLabel>{g(view.key)}</StateLabel>
          <div className="flex flex-col gap-2">
            <h3 className="text-lg font-semibold">{t("badges")}</h3>
            <div className="flex flex-wrap gap-2">
              {PLOT_STATUSES.map((status) => (
                <StatusBadge key={status} status={status} />
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <h3 className="text-lg font-semibold">{t("tiles")}</h3>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2">
              {SAMPLE_PLOTS.map((plot) => (
                <PlotTile key={plot.number} {...plot} className="min-h-24" />
              ))}
            </div>
          </div>
        </div>
      ))}

      <div className="grid gap-8 lg:grid-cols-2">
        <Specimen title={t("money")}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-3 rounded-xl border bg-card p-5">
            {moneyRows.map((row) => (
              <div key={row.key} className="contents">
                <dt className="text-sm text-muted-foreground">{t(row.key)}</dt>
                <dd className="text-right text-base font-semibold text-heading">{row.value}</dd>
              </div>
            ))}
          </dl>
        </Specimen>

        <div className="flex flex-col gap-8">
          <Specimen title={t("amount")}>
            <AmountDisplay
              paise={1_00_000_00n}
              caption={money("cashReceived")}
              className="rounded-xl border bg-card py-6"
            />
          </Specimen>
          <Specimen title={t("liveAlert")}>
            {alertOpen ? (
              <LiveAlert plotNumber="57" takenBy="Suresh P." onDismiss={() => setAlertOpen(false)} />
            ) : (
              <Button variant="outline" onClick={() => setAlertOpen(true)}>
                {t("liveAlert")}
              </Button>
            )}
            <LiveAlert plotNumber="104" />
          </Specimen>
        </div>
      </div>

      <Specimen title={t("receipt")}>
        <div className="flex flex-wrap items-center gap-3">
          <Link href="/dev/ui/receipt" className={buttonVariants({ variant: "outline" })}>
            <PrinterIcon data-icon="inline-start" aria-hidden="true" />
            {t("receiptPrint")}
          </Link>
          <p className="text-sm text-muted-foreground">{t("receiptHint")}</p>
        </div>
        <ReceiptLayout {...SAMPLE_RECEIPT} />
      </Specimen>
    </GallerySection>
  );
}
