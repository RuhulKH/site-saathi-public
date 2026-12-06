"use client";

import type { RowName } from "@site-saathi/api/modules/payments/schema";
import { useTranslations } from "next-intl";

/**
 * What a schedule row is called on screen and on paper (spec 0011, AC-20): generated rows are worded from the
 * messages by kind and number ("Installment 3 of 24"); plan and custom rows keep the label an admin typed.
 */
export function useRowName(): (row: RowName) => string {
  const t = useTranslations("schedule.rowName");
  return (row) => {
    switch (row.kind) {
      case "full_payment":
        return t("full_payment");
      case "down_payment":
        return t("down_payment");
      case "monthly":
        return row.count === undefined
          ? t("monthlyNoCount", { number: row.number ?? 0 })
          : t("monthly", { number: row.number ?? 0, count: row.count });
      case "plan_row":
      case "custom":
        return row.label ?? "";
    }
  };
}
