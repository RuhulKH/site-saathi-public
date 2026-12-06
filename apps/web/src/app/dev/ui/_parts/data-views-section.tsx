"use client";

import { Alert, AlertDescription, AlertTitle } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { DataTable, dataTableColumns } from "@site-saathi/ui/components/data-table";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@site-saathi/ui/components/empty";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { CircleAlertIcon, InboxIcon, LandPlotIcon, UsersIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";

import { BuyerListItem } from "@/components/domain/buyer-list-item";
import { DateTimeText } from "@/components/domain/date-time-text";
import { MoneyText } from "@/components/domain/money-text";
import { PlotTile } from "@/components/domain/plot-tile";
import { StatusBadge } from "@/components/domain/status-badge";
import { StatusLegend } from "@/components/domain/status-legend";

import { SAMPLE_BOOKINGS, SAMPLE_BUYERS, SAMPLE_COUNTS, SAMPLE_PLOTS, type SampleBooking } from "../sample-data";
import { GallerySection, Specimen, StateLabel } from "./gallery-section";

const helper = dataTableColumns<SampleBooking>();

function ErrorState() {
  const t = useTranslations("dev.dataViews");
  return (
    <Alert variant="destructive">
      <CircleAlertIcon aria-hidden="true" />
      <AlertTitle>{t("errorTitle")}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-3">
        {t("errorDescription")}
        <Button variant="outline" size="sm">
          {t("retry")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function EmptyState({
  icon: Icon,
  title,
  description,
}: {
  icon: typeof InboxIcon;
  title: string;
  description: string;
}) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** Loading, empty, populated, and error, side by side. */
function FourStates({
  loading,
  empty,
  populated,
}: {
  loading: React.ReactNode;
  empty: React.ReactNode;
  populated: React.ReactNode;
}) {
  const g = useTranslations("dev.gallery");
  return (
    <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-4">
      {(
        [
          ["states.loading", loading],
          ["states.empty", empty],
          ["states.populated", populated],
          ["states.error", <ErrorState key="error" />],
        ] as const
      ).map(([key, node]) => (
        <div key={key} className="flex min-w-0 flex-col gap-2">
          <StateLabel>{g(key)}</StateLabel>
          {node}
        </div>
      ))}
    </div>
  );
}

export function DataViewsSection() {
  const t = useTranslations("dev.dataViews");
  const g = useTranslations("dev.gallery");
  const [selectedBuyer, setSelectedBuyer] = useState("u1");

  const columns = useMemo(
    () =>
      helper.columns([
        helper.accessor("plot", {
          header: t("columns.plot"),
          sortFn: "alphanumeric",
          meta: { label: t("columns.plot"), mobile: "meta" },
          cell: (info) => <span className="font-semibold text-heading tabular-nums">{info.getValue()}</span>,
        }),
        helper.accessor("buyer", {
          header: t("columns.buyer"),
          sortFn: "text",
          meta: { label: t("columns.buyer"), mobile: "title" },
          cell: (info) => <span className="block max-w-56 truncate">{info.getValue()}</span>,
        }),
        helper.accessor("status", {
          header: t("columns.status"),
          enableSorting: false,
          meta: { label: t("columns.status"), mobile: "meta" },
          cell: (info) => <StatusBadge status={info.getValue()} />,
        }),
        helper.accessor("totalPaise", {
          header: t("columns.total"),
          sortFn: "basic",
          meta: { label: t("columns.total"), mobile: "meta", numeric: true },
          cell: (info) => <MoneyText paise={info.getValue()} />,
        }),
        helper.accessor("paidPaise", {
          header: t("columns.paid"),
          sortFn: "basic",
          meta: { label: t("columns.paid"), mobile: "meta", numeric: true },
          cell: (info) => <MoneyText paise={info.getValue()} />,
        }),
        helper.accessor("bookedAt", {
          header: t("columns.bookedOn"),
          sortFn: "text",
          meta: { label: t("columns.bookedOn"), mobile: "hidden" },
          cell: (info) => <DateTimeText value={info.getValue()} variant="date" />,
        }),
      ]),
    [t],
  );

  const tableProps = {
    columns,
    getRowId: (row: SampleBooking) => row.id,
    caption: t("tableCaption"),
    sortLabel: t("sortBy"),
    sortOptionLabel: (column: string, direction: "asc" | "desc") => t("sortOption", { column, direction }),
    empty: <EmptyState icon={InboxIcon} title={t("emptyTitle")} description={t("emptyDescription")} />,
    error: <ErrorState />,
  };

  return (
    <GallerySection id="data-views" title={g("sections.dataViews")}>
      <Specimen title={t("table")}>
        <StateLabel>{g("states.populated")}</StateLabel>
        <DataTable {...tableProps} data={SAMPLE_BOOKINGS} initialSorting={[{ id: "plot", desc: false }]} />
        <div className="grid gap-4 md:grid-cols-3">
          {(
            [
              ["loading", "states.loading"],
              ["empty", "states.empty"],
              ["error", "states.error"],
            ] as const
          ).map(([status, labelKey]) => (
            <div key={status} className="flex min-w-0 flex-col gap-2">
              <StateLabel>{g(labelKey)}</StateLabel>
              <DataTable
                {...tableProps}
                data={status === "empty" ? [] : SAMPLE_BOOKINGS}
                status={status === "empty" ? "ready" : status}
              />
            </div>
          ))}
        </div>
      </Specimen>

      <Specimen title={t("buyers")}>
        <FourStates
          loading={
            <div className="flex flex-col gap-3">
              {[0, 1, 2].map((index) => (
                <div key={index} className="flex items-center gap-3 px-3">
                  <Skeleton className="size-10 rounded-full" />
                  <div className="flex flex-1 flex-col gap-2">
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-3 w-1/3" />
                  </div>
                </div>
              ))}
            </div>
          }
          empty={
            <EmptyState icon={UsersIcon} title={t("emptyBuyersTitle")} description={t("emptyBuyersDescription")} />
          }
          populated={
            <ul className="flex flex-col gap-1 rounded-xl border bg-card p-2">
              {SAMPLE_BUYERS.map((buyer) => (
                <li key={buyer.id}>
                  <BuyerListItem
                    name={buyer.name}
                    phone={buyer.phone}
                    plot={buyer.plot}
                    selected={selectedBuyer === buyer.id}
                    onSelect={() => setSelectedBuyer(buyer.id)}
                  />
                </li>
              ))}
            </ul>
          }
        />
      </Specimen>

      <Specimen title={t("legend")}>
        <FourStates
          loading={
            <div className="flex flex-wrap gap-3">
              {[0, 1, 2, 3, 4].map((index) => (
                <Skeleton key={index} className="h-7 w-28" />
              ))}
            </div>
          }
          empty={
            <EmptyState icon={LandPlotIcon} title={t("emptyLegendTitle")} description={t("emptyLegendDescription")} />
          }
          populated={<StatusLegend counts={SAMPLE_COUNTS} className="rounded-xl border bg-card p-4" />}
        />
      </Specimen>

      <Specimen title={t("tileGrid")}>
        <FourStates
          loading={
            <div className="grid grid-cols-4 gap-2">
              {Array.from({ length: 8 }, (_, index) => (
                <Skeleton key={index} className="aspect-square" />
              ))}
            </div>
          }
          empty={
            <EmptyState icon={LandPlotIcon} title={t("emptyLegendTitle")} description={t("emptyLegendDescription")} />
          }
          populated={
            <div className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2">
              {SAMPLE_PLOTS.map((plot) => (
                <PlotTile
                  key={plot.number}
                  number={plot.number}
                  status={plot.status}
                  areaSqFt={plot.areaSqFt}
                  pricePaise={plot.pricePaise}
                />
              ))}
            </div>
          }
        />
      </Specimen>
    </GallerySection>
  );
}
