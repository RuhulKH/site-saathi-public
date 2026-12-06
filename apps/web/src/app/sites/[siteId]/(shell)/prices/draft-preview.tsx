"use client";

import { formatMoney } from "@site-saathi/i18n/format";
import { Alert, AlertDescription, AlertTitle } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@site-saathi/ui/components/table";
import { cn } from "@site-saathi/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  CircleAlertIcon,
  InfoIcon,
  LockIcon,
  MinusIcon,
  TrendingDownIcon,
  TrendingUpIcon,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useDeferredValue, useId, useMemo, useState } from "react";

import { AreaText } from "@/components/domain/area-text";
import { MoneyText } from "@/components/domain/money-text";
import { conditionText } from "@/i18n/price-keys";
import { statusById, useLivePlots } from "@/lib/live-plots";
import { useTRPC } from "@/utils/trpc";

import type { EditorState } from "./editor-state";
import {
  changeOf,
  previewListOf,
  previewOf,
  sortRows,
  type ListTotal,
  type Preview,
  type PreviewRow,
  type PreviewSort,
  type Unpriced,
} from "./preview";

export type PricePreview =
  | { status: "loading" }
  | { status: "error"; retry: () => void }
  | { status: "no_base_rate" }
  | { status: "ready"; preview: Preview; leftOut: number };

/**
 * The draft's preview (spec 0010, AC-5): every live plot, its live status, and the list in force, priced
 * under the draft as typed. The draft is deferred, so typing stays quick on a 2000 plot site while the
 * preview catches up; `useLivePlots` keeps the statuses current and refetches the list in force when a
 * version takes effect.
 */
export function usePricePreview(siteId: string, state: EditorState): PricePreview {
  const trpc = useTRPC();
  const plots = useQuery(trpc.plots.list.queryOptions({ siteId }));
  const current = useQuery(trpc.prices.current.queryOptions({ siteId }));
  const snapshot = useLivePlots(siteId);
  const typed = useDeferredValue(state);
  const draft = useMemo(() => previewListOf(typed), [typed]);
  const preview = useMemo(() => {
    if (!draft.list || !plots.data || current.data === undefined || !snapshot.data) return null;
    const statuses = statusById(snapshot.data);
    return previewOf({
      draft: draft.list,
      inForce: current.data.list,
      plots: plots.data.plots,
      statusOf: (plotId) => statuses.get(plotId)?.status,
    });
  }, [draft.list, plots.data, current.data, snapshot.data]);

  if (!draft.list) return { status: "no_base_rate" };
  if (preview) return { status: "ready", preview, leftOut: draft.leftOut };
  const failed = [plots, current, snapshot].filter((query) => query.isError);
  if (failed.length > 0) {
    return {
      status: "error",
      retry: () => {
        for (const query of failed) void query.refetch();
      },
    };
  }
  return { status: "loading" };
}

/** The preview under the draft editor (AC-5): what each plot costs now and under the draft, and what blocks Publish. */
export function DraftPreview({ preview }: { preview: PricePreview }) {
  const t = useTranslations("prices");
  const tCommon = useTranslations("common");
  const titleId = useId();

  let body: React.ReactNode;
  switch (preview.status) {
    case "loading":
      body = (
        <div aria-busy="true">
          <span className="sr-only" role="status">
            {t("preview.loading")}
          </span>
          <Skeleton className="h-64 rounded-xl" />
        </div>
      );
      break;
    case "error":
      body = (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center gap-3">
            {tCommon("loadFailed")}
            <Button variant="outline" size="sm" onClick={preview.retry}>
              {tCommon("retry")}
            </Button>
          </AlertDescription>
        </Alert>
      );
      break;
    case "no_base_rate":
      body = <EmptyNote>{t("preview.noBaseRate")}</EmptyNote>;
      break;
    case "ready":
      body = <PreviewBody preview={preview.preview} leftOut={preview.leftOut} />;
  }

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h3 id={titleId} className="text-base font-semibold text-heading">
          {t("preview.title")}
        </h3>
        <p className="text-sm text-muted-foreground">{t("preview.description")}</p>
      </div>
      {body}
    </section>
  );
}

function EmptyNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-muted-foreground">
      {children}
    </p>
  );
}

function PreviewBody({ preview, leftOut }: { preview: Preview; leftOut: number }) {
  const t = useTranslations("prices");

  return (
    <>
      {preview.unpriced.length > 0 ? <UnpricedAlert unpriced={preview.unpriced} /> : null}
      <div className="flex flex-col gap-2 text-sm text-foreground">
        <p className="flex items-start gap-2">
          <LockIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          {t("preview.booked", { count: preview.booked })}
        </p>
        {leftOut > 0 ? (
          <p className="flex items-start gap-2">
            <InfoIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            {t("preview.leftOut")}
          </p>
        ) : null}
      </div>
      {preview.rows.length === 0 ? <EmptyNote>{t("preview.empty")}</EmptyNote> : <PreviewTable preview={preview} />}
    </>
  );
}

/** At most this many plot numbers per reason; the rest are counted. */
const LISTED_NUMBERS = 20;

/** Every live plot the draft leaves with no price, by reason (AC-5). Publish stays disabled while any exist. */
function UnpricedAlert({ unpriced }: { unpriced: readonly Unpriced[] }) {
  const t = useTranslations("prices");
  const numbersOf = (reason: Unpriced["reason"]) =>
    unpriced.filter((plot) => plot.reason === reason).map((plot) => plot.number);
  const listed = (numbers: string[]) => {
    const shown = numbers.slice(0, LISTED_NUMBERS).join(", ");
    return numbers.length > LISTED_NUMBERS
      ? t("preview.unpriced.more", { plots: shown, count: numbers.length - LISTED_NUMBERS })
      : shown;
  };
  const zero = numbersOf("rate_not_positive");
  const tooLarge = numbersOf("total_too_large");

  return (
    // Polite rather than an alert: it changes as the rates are typed.
    <Alert variant="destructive" role="status">
      <CircleAlertIcon aria-hidden="true" />
      <AlertTitle>{t("preview.unpriced.title", { count: unpriced.length })}</AlertTitle>
      <AlertDescription>
        <ul className="flex list-disc flex-col gap-1 pl-5">
          {zero.length > 0 ? (
            <li>{t("preview.unpriced.rateNotPositive", { count: zero.length, plots: listed(zero) })}</li>
          ) : null}
          {tooLarge.length > 0 ? (
            <li>{t("preview.unpriced.totalTooLarge", { count: tooLarge.length, plots: listed(tooLarge) })}</li>
          ) : null}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

/**
 * The preview table: a named, focusable region that scrolls both ways, with its header and totals kept
 * in view. Sorted by plot order, or by change from the Change header (biggest rise, then biggest fall).
 */
function PreviewTable({ preview }: { preview: Preview }) {
  const t = useTranslations("prices");
  const captionId = useId();
  const [sort, setSort] = useState<PreviewSort>("plot");
  const rows = useMemo(() => sortRows(preview.rows, sort), [preview.rows, sort]);
  const { now, draft } = preview;
  // The totals compare only when both lists price every row.
  const comparable = now.count === preview.rows.length && draft.count === preview.rows.length;

  return (
    <Table
      className="text-sm"
      containerProps={{
        role: "region",
        "aria-labelledby": captionId,
        tabIndex: 0,
        className: "focus-ring max-h-[36rem] overflow-y-auto",
      }}
    >
      <TableCaption id={captionId} className="sr-only">
        {t("preview.caption")}
      </TableCaption>
      <TableHeader className="sticky top-0 z-10">
        <TableRow className="hover:bg-transparent">
          <SortHead
            label={t("preview.plot")}
            sorted={sort === "plot" ? "ascending" : undefined}
            onSort={() => setSort("plot")}
          />
          <TableHead className="text-right">{t("preview.area")}</TableHead>
          <TableHead>{t("preview.premiums")}</TableHead>
          <TableHead className="text-right">{t("preview.now")}</TableHead>
          <TableHead className="text-right">{t("preview.draft")}</TableHead>
          <SortHead
            label={t("preview.change")}
            sorted={sort === "rise" ? "descending" : sort === "fall" ? "ascending" : undefined}
            onSort={() => setSort(sort === "rise" ? "fall" : "rise")}
          />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <PreviewTableRow key={row.id} row={row} />
        ))}
      </TableBody>
      <TableFooter className="sticky bottom-0 z-10">
        <TableRow className="hover:bg-transparent">
          <TableHead scope="row" colSpan={3} className="text-base text-heading">
            {t("preview.total", { count: preview.rows.length })}
          </TableHead>
          <TableCell className="text-right">
            <TotalText total={now} priced={preview.inForce} />
          </TableCell>
          <TableCell className="text-right">
            <TotalText total={draft} priced />
          </TableCell>
          <TableCell>
            {comparable ? <ChangeText nowPaise={now.sumPaise} draftPaise={draft.sumPaise} /> : null}
          </TableCell>
        </TableRow>
      </TableFooter>
    </Table>
  );
}

function SortHead({
  label,
  sorted,
  onSort,
}: {
  label: string;
  sorted: "ascending" | "descending" | undefined;
  onSort: () => void;
}) {
  const SortIcon = sorted === "ascending" ? ArrowUpIcon : sorted === "descending" ? ArrowDownIcon : ArrowUpDownIcon;
  return (
    <TableHead aria-sort={sorted}>
      <button
        type="button"
        onClick={onSort}
        className={cn(
          "focus-ring -mx-1 inline-flex h-hit items-center gap-1 rounded-md px-1 hover:text-heading",
          sorted && "text-heading",
        )}
      >
        {label}
        <SortIcon aria-hidden="true" className="size-3.5" />
      </button>
    </TableHead>
  );
}

function PreviewTableRow({ row }: { row: PreviewRow }) {
  const t = useTranslations("prices");

  return (
    <TableRow>
      <TableHead scope="row" className="text-base text-heading">
        {row.number}
      </TableHead>
      <TableCell className="text-right">
        <AreaText sqFt={row.areaSqft} />
      </TableCell>
      <TableCell className="min-w-40 whitespace-normal">
        {row.met.length === 0 ? (
          <span className="text-muted-foreground">{t("preview.noPremiums")}</span>
        ) : (
          row.met.map((premium) => conditionText(t, premium)).join(", ")
        )}
      </TableCell>
      <TableCell className="text-right">
        {row.nowPaise === null ? (
          <span className="text-muted-foreground">{t("preview.notPriced")}</span>
        ) : (
          <MoneyText paise={row.nowPaise} />
        )}
      </TableCell>
      <TableCell className="text-right">
        {row.draftPaise === null ? (
          <span className="inline-flex items-center gap-1.5 font-semibold text-destructive-text">
            <CircleAlertIcon aria-hidden="true" className="size-4 shrink-0" />
            {t("preview.noPrice")}
          </span>
        ) : (
          <MoneyText paise={row.draftPaise} className="font-semibold text-heading" />
        )}
      </TableCell>
      <TableCell>
        {row.draftPaise === null ? null : row.nowPaise === null ? (
          <span className="text-muted-foreground">{t("preview.newPrice")}</span>
        ) : (
          <ChangeText nowPaise={row.nowPaise} draftPaise={row.draftPaise} />
        )}
      </TableCell>
    </TableRow>
  );
}

/** A list's total in the footer: the sum and how many plots it prices, or "Not priced" with no list in force. */
function TotalText({ total, priced }: { total: ListTotal; priced: boolean }) {
  const t = useTranslations("prices");
  if (!priced) return <span className="font-normal text-muted-foreground">{t("preview.notPriced")}</span>;
  return (
    <span className="flex flex-col items-end gap-0.5">
      <MoneyText paise={total.sumPaise} />
      <span className="text-sm font-normal text-muted-foreground">{t("preview.priced", { count: total.count })}</span>
    </span>
  );
}

const CHANGE_ICONS = { up: TrendingUpIcon, down: TrendingDownIcon, same: MinusIcon } as const;

/** A change in words with its sign, never by colour alone (AC-5): "Up +₹61,728 (+3.4%)". */
function ChangeText({ nowPaise, draftPaise }: { nowPaise: bigint; draftPaise: bigint }) {
  const t = useTranslations("prices");
  const format = useFormatter();
  const change = changeOf(nowPaise, draftPaise);
  const Icon = CHANGE_ICONS[change.direction];
  const amount = formatMoney(change.amountPaise);

  return (
    <span className="inline-flex items-center gap-1.5 tabular-nums">
      <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      {change.fraction === null
        ? t("preview.differenceAmount", { direction: change.direction, amount })
        : t("preview.difference", {
            direction: change.direction,
            amount,
            percent: format.number(change.fraction, { style: "percent", maximumFractionDigits: 1 }),
          })}
    </span>
  );
}
