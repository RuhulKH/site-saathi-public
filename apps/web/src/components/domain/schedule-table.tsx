"use client";

import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatMoney } from "@site-saathi/i18n/format";
import { Button } from "@site-saathi/ui/components/button";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@site-saathi/ui/components/table";
import type { inferRouterOutputs } from "@trpc/server";
import { ChevronDownIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { DateTimeText } from "./date-time-text";
import { InstallmentStatus, shownStatusOf } from "./installment-status";
import { MoneyText } from "./money-text";
import { useRowName } from "./schedule-names";

export type ScheduleLine = inferRouterOutputs<AppRouter>["bookings"]["detail"]["rows"][number];

/**
 * A booking's schedule (spec 0011, AC-11): name, due date (or "Awaiting" the stage), amount, paid, left, and the
 * status in words with an icon. Rows a plan change replaced sit behind a toggle. The table scrolls sideways
 * inside its own named, focusable region on a phone (AC-19).
 */
export function ScheduleTable({ rows }: { rows: readonly ScheduleLine[] }) {
  const t = useTranslations("schedule");
  const rowName = useRowName();
  const id = useId();
  const [showReplaced, setShowReplaced] = useState(false);
  const replaced = rows.filter((row) => row.status === "superseded").length;
  const shown = showReplaced ? rows : rows.filter((row) => row.status !== "superseded");

  return (
    <div className="flex flex-col gap-3">
      <Table
        className="min-w-[44rem]"
        containerProps={{ role: "region", "aria-labelledby": `${id}-caption`, tabIndex: 0 }}
      >
        <TableCaption id={`${id}-caption`} className="sr-only">
          {t("table.caption")}
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{t("table.row")}</TableHead>
            <TableHead scope="col">{t("table.dueDate")}</TableHead>
            <TableHead scope="col" className="text-right">
              {t("table.amount")}
            </TableHead>
            <TableHead scope="col" className="text-right">
              {t("table.paid")}
            </TableHead>
            <TableHead scope="col" className="text-right">
              {t("table.left")}
            </TableHead>
            <TableHead scope="col">{t("table.status")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.map((row) => (
            <TableRow key={row.id} data-status={row.status}>
              <TableHead scope="row" className="font-semibold text-heading">
                {rowName(row)}
              </TableHead>
              <TableCell>
                {row.dueDate ? (
                  <DateTimeText value={row.dueDate} variant="date" />
                ) : row.stageName ? (
                  t("awaiting", { stage: row.stageName })
                ) : (
                  t("awaitingNoStage")
                )}
              </TableCell>
              <TableCell className="text-right">
                <MoneyText paise={row.amountPaise} />
                {row.originalAmountPaise !== null ? (
                  <span className="block text-sm text-muted-foreground">
                    {t("closedWas", { amount: formatMoney(row.originalAmountPaise) })}
                  </span>
                ) : null}
              </TableCell>
              <TableCell className="text-right">
                <MoneyText paise={row.paidPaise} />
              </TableCell>
              <TableCell className="text-right">
                <MoneyText paise={row.leftPaise} />
              </TableCell>
              <TableCell>
                <InstallmentStatus status={shownStatusOf(row)} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {replaced > 0 ? (
        <Button
          type="button"
          variant="ghost"
          className="self-start"
          aria-expanded={showReplaced}
          onClick={() => setShowReplaced((open) => !open)}
        >
          <ChevronDownIcon
            data-icon="inline-start"
            aria-hidden="true"
            className={showReplaced ? "rotate-180 transition-transform" : "transition-transform"}
          />
          {showReplaced ? t("table.hideReplaced") : t("table.showReplaced", { count: replaced })}
        </Button>
      ) : null}
    </div>
  );
}
