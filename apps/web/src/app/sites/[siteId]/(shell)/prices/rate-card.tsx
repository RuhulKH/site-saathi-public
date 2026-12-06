"use client";

import type { DraftCharge, Premium } from "@site-saathi/api/modules/prices/schema";
import { formatMoney } from "@site-saathi/i18n/format";
import { useTranslations } from "next-intl";

import { chargeText, conditionText, premiumRateText } from "@/i18n/price-keys";

type RateCardProps = {
  baseRatePaisePerSqft: bigint | null;
  premiums: readonly Premium[];
  charges: readonly DraftCharge[];
};

function Row({ name, value }: { name: string; value: string }) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2">
      <span className="text-heading">{name}</span>
      <span className="text-muted-foreground tabular-nums">{value}</span>
    </li>
  );
}

/**
 * A version's rates, read only (spec 0010, AC-1): the base rate, each premium in words ("Corner: adds
 * ₹100 per sq.ft"), and each charge ("Legal: ₹15,000 per plot").
 */
export function RateCard({ baseRatePaisePerSqft, premiums, charges }: RateCardProps) {
  const t = useTranslations("prices");
  const perSqft = (paise: bigint) => t("rateCard.perSqft", { amount: formatMoney(paise) });

  return (
    <dl className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <dt className="text-sm text-muted-foreground">{t("rateCard.baseRate")}</dt>
        <dd className="text-2xl font-bold text-heading tabular-nums">
          {baseRatePaisePerSqft === null ? t("rateCard.notSet") : perSqft(baseRatePaisePerSqft)}
        </dd>
      </div>
      <div className="flex flex-col gap-1">
        <dt className="text-sm font-medium text-muted-foreground">{t("rateCard.premiums")}</dt>
        <dd>
          {premiums.length === 0 ? (
            <p className="text-muted-foreground">{t("rateCard.noPremiums")}</p>
          ) : (
            <ul className="divide-y divide-border">
              {premiums.map((premium) => (
                <Row
                  key={premium.id}
                  name={conditionText(t, premium)}
                  value={premiumRateText(t, premium.ratePaisePerSqft)}
                />
              ))}
            </ul>
          )}
        </dd>
      </div>
      <div className="flex flex-col gap-1">
        <dt className="text-sm font-medium text-muted-foreground">{t("rateCard.charges")}</dt>
        <dd>
          {charges.length === 0 ? (
            <p className="text-muted-foreground">{t("rateCard.noCharges")}</p>
          ) : (
            <ul className="divide-y divide-border">
              {charges.map((charge) => (
                <Row
                  key={charge.id}
                  name={chargeText(t, charge)}
                  value={
                    charge.amountPaise === null
                      ? t("rateCard.notSet")
                      : charge.basis === "flat"
                        ? t("rateCard.perPlot", { amount: formatMoney(charge.amountPaise) })
                        : perSqft(charge.amountPaise)
                  }
                />
              ))}
            </ul>
          )}
        </dd>
      </div>
    </dl>
  );
}
