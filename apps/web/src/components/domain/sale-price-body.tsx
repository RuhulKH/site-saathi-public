"use client";

import type { SalePrice } from "@site-saathi/api/modules/bookings/sale-price";
import { useTranslations } from "next-intl";

import { MoneyText } from "./money-text";
import { PriceBreakup } from "./price-breakup";

/**
 * A booking's sale price (spec 0010, AC-11), read only from its own snapshot: the frozen breakup with any
 * discount and the sale total, or the total alone for a booking from before price lists. The plot panel and the
 * booking page (spec 0011, AC-11) both show it.
 */
export function SalePriceBody({ sale }: { sale: SalePrice }) {
  const t = useTranslations("prices");
  if (sale.listPricePaise === null) {
    return (
      <>
        <p className="text-sm text-muted-foreground">{t("sale.older")}</p>
        <dl className="flex items-baseline justify-between gap-4 pt-1 text-base">
          <dt className="font-semibold text-heading">{t("breakup.total")}</dt>
          <dd className="text-lg font-bold text-heading">
            <MoneyText paise={sale.totalPaise} />
          </dd>
        </dl>
      </>
    );
  }
  return (
    <>
      <p className="text-sm text-muted-foreground">{t("sale.detail")}</p>
      <PriceBreakup
        lines={sale.lines}
        totalPaise={sale.listPricePaise}
        sale={{ discountPaise: sale.discountPaise, discountReason: sale.discountReason, totalPaise: sale.totalPaise }}
      />
    </>
  );
}
