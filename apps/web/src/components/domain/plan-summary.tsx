"use client";

import type { ScheduleRow } from "@site-saathi/api/modules/payments/schedule";
import { formatDate, formatMoney } from "@site-saathi/i18n/format";
import { Button } from "@site-saathi/ui/components/button";
import { ChevronDownIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { DateTimeText } from "./date-time-text";
import { MoneyText } from "./money-text";
import { useRowName } from "./schedule-names";

/** One line of the preview: a row, or a run of equal monthly installments. */
type Item =
  | { kind: "row"; row: ScheduleRow }
  | { kind: "run"; count: number; amountPaise: bigint; from: string; first: ScheduleRow };

/** How many lines show before Show all. */
const FOLDED_ITEMS = 3;

/**
 * Rows as preview lines: monthly installments of one amount fold into one "N × amount monthly from date" line;
 * a run of one (the last installment taking the remainder) stays a row.
 */
function itemsOf(rows: readonly ScheduleRow[]): Item[] {
  const items: Item[] = [];
  for (const row of rows) {
    const last = items.at(-1);
    if (row.kind === "monthly" && row.dueDate !== null) {
      if (last?.kind === "run" && last.amountPaise === row.amountPaise) {
        last.count += 1;
        continue;
      }
      items.push({ kind: "run", count: 1, amountPaise: row.amountPaise, from: row.dueDate, first: row });
      continue;
    }
    items.push({ kind: "row", row });
  }
  return items.map((item) => (item.kind === "run" && item.count === 1 ? { kind: "row", row: item.first } : item));
}

/**
 * The schedule a plan will write (spec 0011, AC-4): the first rows, then the repeating part as one line, with
 * Show all for every row. Built from the same `planSchedule` the server writes with, so it is what the buyer
 * gets; a stage row with no date yet reads "Awaiting" its stage.
 */
export function PlanSummary({
  rows,
  stageNames,
}: {
  rows: readonly ScheduleRow[];
  /** Stage names by id, for rows awaiting a stage. */
  stageNames: ReadonlyMap<string, string>;
}) {
  const t = useTranslations("schedule");
  const rowName = useRowName();
  const id = useId();
  const [open, setOpen] = useState(false);
  const monthlyCount = rows.filter((row) => row.kind === "monthly").length;

  if (rows.length === 0) return <p className="text-sm text-muted-foreground">{t("preview.empty")}</p>;

  const items = itemsOf(rows);
  const folded = items.length > FOLDED_ITEMS || items.some((item) => item.kind === "run" && item.count > 1);
  const nameOf = (row: ScheduleRow) => rowName({ ...row, ...(row.kind === "monthly" ? { count: monthlyCount } : {}) });
  const dueOf = (row: ScheduleRow) =>
    row.dueDate ? (
      <DateTimeText value={row.dueDate} variant="date" />
    ) : (
      t("awaiting", { stage: (row.milestoneId && stageNames.get(row.milestoneId)) || "" })
    );

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <h4 id={`${id}-title`} className="text-base font-semibold text-heading">
        {t("preview.title")}
      </h4>
      <ul id={`${id}-list`} className="flex flex-col divide-y rounded-xl border">
        {open
          ? rows.map((row, index) => (
              <li key={index} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-2.5">
                <span className="font-semibold text-heading">{nameOf(row)}</span>
                <span className="flex items-baseline gap-3 text-sm">
                  {dueOf(row)}
                  <MoneyText paise={row.amountPaise} className="text-base text-heading" />
                </span>
              </li>
            ))
          : items.slice(0, FOLDED_ITEMS).map((item, index) => (
              <li key={index} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-2.5">
                {item.kind === "row" ? (
                  <>
                    <span className="font-semibold text-heading">{nameOf(item.row)}</span>
                    <span className="flex items-baseline gap-3 text-sm">
                      {dueOf(item.row)}
                      <MoneyText paise={item.row.amountPaise} className="text-base text-heading" />
                    </span>
                  </>
                ) : (
                  <span className="text-heading">
                    {t("preview.repeating", {
                      count: item.count,
                      amount: formatMoney(item.amountPaise),
                      date: formatDate(new Date(item.from)),
                    })}
                  </span>
                )}
              </li>
            ))}
      </ul>
      {folded ? (
        <Button
          type="button"
          variant="ghost"
          className="self-start"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          onClick={() => setOpen((shown) => !shown)}
        >
          <ChevronDownIcon
            data-icon="inline-start"
            aria-hidden="true"
            className={open ? "rotate-180 transition-transform" : "transition-transform"}
          />
          {open ? t("preview.showFewer") : t("preview.showAll", { count: rows.length })}
        </Button>
      ) : null}
    </section>
  );
}
