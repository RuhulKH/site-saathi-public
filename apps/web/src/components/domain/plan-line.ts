"use client";

import type { PlanDefinition } from "@site-saathi/api/modules/payments/plan-rules";
import { useTranslations } from "next-intl";

/** Basis points as a person types the percent: 2500 is `25`, 1250 is `12.5`, 1 is `0.01`. */
export function percentText(bp: number): string {
  const whole = Math.floor(bp / 100);
  const part = bp % 100;
  if (part === 0) return String(whole);
  return `${whole}.${String(part).padStart(2, "0").replace(/0$/, "")}`;
}

/**
 * A plan in one line (spec 0011, Screens): "25% in 7 days, then 24 monthly on the 5th". The Payment plans list and
 * the booking page's Change plan sheet word plans the same way.
 */
export function usePlanSummary(): (plan: PlanDefinition) => string {
  const t = useTranslations("plans.summary");
  return (plan) => {
    switch (plan.type) {
      case "full_payment":
        return plan.rules.discountBp > 0
          ? t("fullDiscount", { percent: percentText(plan.rules.discountBp), days: plan.rules.dueDays })
          : t("full", { days: plan.rules.dueDays });
      case "down_payment_emi":
        return plan.rules.downPaymentBp > 0
          ? t("emi", {
              percent: percentText(plan.rules.downPaymentBp),
              days: plan.rules.downPaymentDueDays,
              count: plan.rules.count,
              day: plan.rules.dayOfMonth,
            })
          : t("emiNoDown", { count: plan.rules.count, day: plan.rules.dayOfMonth });
      case "milestone":
      case "custom":
        return t("rows", {
          count: plan.rules.rows.length,
          stages: plan.rules.rows.filter((row) => row.due.kind === "stage").length,
        });
    }
  };
}
