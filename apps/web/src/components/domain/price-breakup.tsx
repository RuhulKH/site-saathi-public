"use client";

import type { PriceLine } from "@site-saathi/api/modules/prices/schema";
import { cn } from "@site-saathi/ui/lib/utils";
import { useTranslations } from "next-intl";

import { priceLineText } from "@/i18n/price-keys";

import { MoneyText } from "./money-text";

type PriceBreakupProps = {
  lines: readonly PriceLine[];
  /** The sum of the lines (spec 0010, AC-4), shown after them. */
  totalPaise: bigint;
  /** The total's name: `List price` unless the caller says otherwise. */
  totalLabel?: string;
  /**
   * A booking's sale (AC-11): its discount, shown only above zero and with its reason when the caller
   * may see it, then the total it was sold at, last.
   */
  sale?: { discountPaise: bigint; discountReason: string | null; totalPaise: bigint };
  className?: string;
};

/**
 * A plot's price breakup (spec 0010, AC-9): the base rate, each premium met with its words and per
 * sq.ft rate, each charge, every amount in full rupees with Indian grouping, then the total. For a
 * booking's sale price, the discount and the sale total follow. A description list, so each amount is
 * read with its name.
 */
export function PriceBreakup({ lines, totalPaise, totalLabel, sale, className }: PriceBreakupProps) {
  const t = useTranslations("prices");

  return (
    <dl className={cn("flex flex-col text-base", className)}>
      {lines.map((line, index) => {
        const { name, detail } = priceLineText(t, line);
        return (
          <div key={index} className="flex items-start justify-between gap-4 border-b border-border py-2.5">
            <dt className="flex min-w-0 flex-col">
              <span className="text-heading">{name}</span>
              <span className="text-sm text-muted-foreground">{detail}</span>
            </dt>
            <dd className="text-right font-medium text-heading">
              <MoneyText paise={line.amountPaise} />
            </dd>
          </div>
        );
      })}
      {sale ? (
        <>
          <div className="flex items-baseline justify-between gap-4 border-b border-border py-2.5">
            <dt className="font-semibold text-heading">{totalLabel ?? t("breakup.listPrice")}</dt>
            <dd className="font-semibold text-heading">
              <MoneyText paise={totalPaise} />
            </dd>
          </div>
          {sale.discountPaise > 0n ? (
            <div className="flex items-start justify-between gap-4 border-b border-border py-2.5">
              <dt className="flex min-w-0 flex-col">
                <span className="text-heading">{t("breakup.discount")}</span>
                {sale.discountReason ? (
                  <span className="text-sm wrap-anywhere text-muted-foreground">{sale.discountReason}</span>
                ) : null}
              </dt>
              <dd className="text-right font-medium text-heading">
                <MoneyText paise={-sale.discountPaise} />
              </dd>
            </div>
          ) : null}
          <div className="flex items-baseline justify-between gap-4 pt-3">
            <dt className="font-semibold text-heading">{t("breakup.total")}</dt>
            <dd className="text-lg font-bold text-heading">
              <MoneyText paise={sale.totalPaise} />
            </dd>
          </div>
        </>
      ) : (
        <div className="flex items-baseline justify-between gap-4 pt-3">
          <dt className="font-semibold text-heading">{totalLabel ?? t("breakup.listPrice")}</dt>
          <dd className="text-lg font-bold text-heading">
            <MoneyText paise={totalPaise} />
          </dd>
        </div>
      )}
    </dl>
  );
}
