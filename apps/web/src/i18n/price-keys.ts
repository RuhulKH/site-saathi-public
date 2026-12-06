import type { Facing } from "@site-saathi/api/modules/maps/doc";
import type { ChargeCode, PremiumCondition } from "@site-saathi/api/modules/prices/rules";
import type { PriceLine } from "@site-saathi/api/modules/prices/schema";
import { formatMoney } from "@site-saathi/i18n/format";
import type { useTranslations } from "next-intl";

/**
 * Message keys for price lists (namespace `prices`, spec 0010): typed maps of literal keys, never
 * template strings, so a missing word fails `check-types`.
 */
type PricesKey = Parameters<ReturnType<typeof useTranslations<"prices">>>[0];
type PricesT = ReturnType<typeof useTranslations<"prices">>;

/** A premium's condition, without its directions or tag. */
export const CONDITION_MESSAGE_KEYS = {
  corner: "conditions.corner",
  garden_facing: "conditions.gardenFacing",
  main_road: "conditions.mainRoad",
  facing: "conditions.facingAny",
  tag: "conditions.tagAny",
} as const satisfies Record<PremiumCondition, PricesKey>;

export const CHARGE_MESSAGE_KEYS = {
  development: "charges.development",
  legal: "charges.legal",
  registration: "charges.registration",
  maintenance_deposit: "charges.maintenanceDeposit",
  custom: "charges.custom",
} as const satisfies Record<ChargeCode, PricesKey>;

/** The short compass letters a Facing premium names (`Facing E, NE`). */
export const DIRECTION_MESSAGE_KEYS = {
  n: "directions.n",
  ne: "directions.ne",
  e: "directions.e",
  se: "directions.se",
  s: "directions.s",
  sw: "directions.sw",
  w: "directions.w",
  nw: "directions.nw",
} as const satisfies Record<Facing, PricesKey>;

/** What a premium applies to, in words: `Corner`, `Facing E, NE`, `Tag Transformer side`. */
export function conditionText(
  t: PricesT,
  premium: { when: PremiumCondition; facings?: readonly Facing[] | undefined; tag?: string | undefined },
): string {
  if (premium.when === "facing" && premium.facings?.length) {
    return t("conditions.facing", {
      directions: premium.facings.map((facing) => t(DIRECTION_MESSAGE_KEYS[facing])).join(", "),
    });
  }
  if (premium.when === "tag" && premium.tag) return t("conditions.tag", { tag: premium.tag });
  return t(CONDITION_MESSAGE_KEYS[premium.when]);
}

/** A charge's name: a custom charge's own label, else the standard charge's word. */
export function chargeText(t: PricesT, charge: { code: ChargeCode; label?: string | undefined }): string {
  return charge.code === "custom" && charge.label ? charge.label : t(CHARGE_MESSAGE_KEYS[charge.code]);
}

/** A premium's rate in words: `adds ₹100 per sq.ft`, `takes off ₹50 per sq.ft`. */
export function premiumRateText(t: PricesT, ratePaisePerSqft: bigint): string {
  const adds = ratePaisePerSqft > 0n;
  return t("rateCard.premium", {
    direction: adds ? "adds" : "takes_off",
    amount: formatMoney(adds ? ratePaisePerSqft : -ratePaisePerSqft),
  });
}

/** One breakup line's name and its rate detail, as the panel, the counter, and the sale price show it. */
export function priceLineText(t: PricesT, line: PriceLine): { name: string; detail: string } {
  switch (line.group) {
    case "base":
      return { name: t("breakup.base"), detail: t("rateCard.perSqft", { amount: formatMoney(line.ratePaisePerSqft) }) };
    case "premium":
      return { name: conditionText(t, line), detail: premiumRateText(t, line.ratePaisePerSqft) };
    case "charge":
      return {
        name: chargeText(t, line),
        detail:
          line.basis === "per_sqft" && line.ratePaisePerSqft !== undefined
            ? t("rateCard.perSqft", { amount: formatMoney(line.ratePaisePerSqft) })
            : t("breakup.perPlot"),
      };
  }
}
