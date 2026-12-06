// Shapes of a price list's content and a booking's price snapshot (spec 0010), shared by the procedures,
// the stored JSONB columns, and the Prices page's editor. No server dependencies: the web app imports this file too.
import { z } from "zod";

import { MOBILE_PATTERN } from "../../access/customers";
import { MAX_TOTAL_PAISE } from "../bookings/rules";
import { FACINGS } from "../maps/doc";
import {
  CHARGE_BASES,
  CHARGE_CODES,
  CHARGE_LABEL_MAX_LENGTH,
  HISTORY_PAGE_SIZE,
  MAX_CHARGES,
  MAX_PREMIUMS,
  MAX_RATE_PAISE_PER_SQFT,
  NOTE_MAX_LENGTH,
  PREMIUM_CONDITIONS,
  PREMIUM_TAG_MAX_LENGTH,
  type ChargeCode,
} from "./rules";

/**
 * Whole paise: a bigint in the app and on the wire, a JSON number in the stored `premiums`, `charges`,
 * and `price_snapshot` columns. Every amount stays far below 2^53, so the number is exact.
 */
const paiseValue = z.union([z.bigint(), z.int().transform((value) => BigInt(value))]);

/** A base rate: above zero, at most MAX_RATE_PAISE_PER_SQFT. */
const baseRate = paiseValue.pipe(z.bigint().positive().max(MAX_RATE_PAISE_PER_SQFT));

/** A premium's rate: Adds is positive, Takes off negative, never zero. */
const premiumRate = paiseValue.pipe(
  z
    .bigint()
    .min(-MAX_RATE_PAISE_PER_SQFT)
    .max(MAX_RATE_PAISE_PER_SQFT)
    .refine((value) => value !== 0n),
);

const premiumId = z.uuid();

/** One premium (AC-3). Facing names its directions and Tag its tag; the other conditions are plot flags. */
export const premiumSchema = z.discriminatedUnion("when", [
  z.object({ id: premiumId, when: z.literal("corner"), ratePaisePerSqft: premiumRate }),
  z.object({ id: premiumId, when: z.literal("garden_facing"), ratePaisePerSqft: premiumRate }),
  z.object({ id: premiumId, when: z.literal("main_road"), ratePaisePerSqft: premiumRate }),
  z.object({
    id: premiumId,
    when: z.literal("facing"),
    facings: z
      .array(z.enum(FACINGS))
      .min(1)
      .max(FACINGS.length)
      .refine((facings) => new Set(facings).size === facings.length),
    ratePaisePerSqft: premiumRate,
  }),
  z.object({
    id: premiumId,
    when: z.literal("tag"),
    tag: z.string().trim().min(1).max(PREMIUM_TAG_MAX_LENGTH),
    ratePaisePerSqft: premiumRate,
  }),
]);

export type Premium = z.infer<typeof premiumSchema>;

const chargeAmount = paiseValue.pipe(z.bigint().positive());

const chargeFields = {
  id: z.uuid(),
  code: z.enum(CHARGE_CODES),
  label: z.string().trim().min(1).max(CHARGE_LABEL_MAX_LENGTH).optional(),
  basis: z.enum(CHARGE_BASES),
};

/**
 * The rules every charge keeps. A custom charge carries its own label and the standard ones none; a
 * flat amount is whole rupees. Caps keep every stored number exact: a per sq.ft amount at most
 * MAX_RATE_PAISE_PER_SQFT, a flat one at most MAX_TOTAL_PAISE.
 */
const chargeRules = (
  charge: { code: ChargeCode; label?: string | undefined; basis: string; amountPaise: bigint | null },
  issues: z.RefinementCtx,
) => {
  if ((charge.code === "custom") !== (charge.label !== undefined)) {
    issues.addIssue({ code: "custom", path: ["label"], message: "Only a custom charge has a label, and it must." });
  }
  const amount = charge.amountPaise;
  if (amount === null) return;
  if (charge.basis === "flat" && (amount % 100n !== 0n || amount > MAX_TOTAL_PAISE)) {
    issues.addIssue({ code: "custom", path: ["amountPaise"], message: "A flat charge is whole rupees." });
  }
  if (charge.basis === "per_sqft" && amount > MAX_RATE_PAISE_PER_SQFT) {
    issues.addIssue({ code: "custom", path: ["amountPaise"], message: "The rate is too large." });
  }
};

export const chargeSchema = z.object({ ...chargeFields, amountPaise: chargeAmount }).superRefine(chargeRules);
/** A draft's charge may have no amount yet; publish needs every one (AC-6). */
export const draftChargeSchema = z
  .object({ ...chargeFields, amountPaise: chargeAmount.nullable() })
  .superRefine(chargeRules);

export type Charge = z.infer<typeof chargeSchema>;
export type DraftCharge = z.infer<typeof draftChargeSchema>;

/** A version's note: trimmed, and blank means none. */
const noteSchema = z
  .string()
  .trim()
  .max(NOTE_MAX_LENGTH)
  .nullish()
  .transform((note) => note || null);

/**
 * The shape of a draft as the editor saves it, before the uniqueness rules. `prices.saveDraft` takes
 * this and answers `duplicate_premium` or `duplicate_charge` as outcomes, not as a bad request.
 */
export const draftContentShape = z.object({
  note: noteSchema,
  baseRatePaisePerSqft: baseRate.nullable(),
  premiums: z.array(premiumSchema).max(MAX_PREMIUMS),
  charges: z.array(draftChargeSchema).max(MAX_CHARGES),
});

export type DraftContent = z.infer<typeof draftContentShape>;

/**
 * The rule AC-3 names: two premiums may not share a condition (a Facing direction, a Tag's tag, or one
 * of the plot flags), and a standard charge appears at most once. Custom charges may repeat.
 */
export function duplicateIn(content: {
  premiums: readonly Premium[];
  charges: readonly { code: ChargeCode }[];
}): "duplicate_premium" | "duplicate_charge" | null {
  const conditions = content.premiums.flatMap((premium) => {
    if (premium.when === "facing") return premium.facings.map((facing) => `facing:${facing}`);
    if (premium.when === "tag") return [`tag:${premium.tag}`];
    return [premium.when];
  });
  if (new Set(conditions).size !== conditions.length) return "duplicate_premium";
  const standard = content.charges.map((charge) => charge.code).filter((code) => code !== "custom");
  if (new Set(standard).size !== standard.length) return "duplicate_charge";
  return null;
}

const noDuplicates = (content: Parameters<typeof duplicateIn>[0], issues: z.RefinementCtx) => {
  const duplicate = duplicateIn(content);
  if (duplicate !== null) issues.addIssue({ code: "custom", message: duplicate });
};

/** A draft: the base rate and charge amounts may still be missing (AC-3). */
export const draftContentSchema = draftContentShape.superRefine(noDuplicates);

/** What publish needs: every amount set, no duplicates (AC-6). */
export const publishableContentSchema = z
  .object({
    note: noteSchema,
    baseRatePaisePerSqft: baseRate,
    premiums: z.array(premiumSchema).max(MAX_PREMIUMS),
    charges: z.array(chargeSchema).max(MAX_CHARGES),
  })
  .superRefine(noDuplicates);

export type PriceContent = z.infer<typeof publishableContentSchema>;

/**
 * One line of a price breakup, in the order base, premiums, charges. A per sq.ft line carries its
 * rate; Tag and custom lines carry their own text, the rest are worded from the message files.
 */
export const priceLineSchema = z.discriminatedUnion("group", [
  z.object({
    group: z.literal("base"),
    basis: z.literal("per_sqft"),
    ratePaisePerSqft: paiseValue,
    amountPaise: paiseValue,
  }),
  z.object({
    group: z.literal("premium"),
    when: z.enum(PREMIUM_CONDITIONS),
    facings: z.array(z.enum(FACINGS)).optional(),
    tag: z.string().optional(),
    basis: z.literal("per_sqft"),
    ratePaisePerSqft: paiseValue,
    amountPaise: paiseValue,
  }),
  z.object({
    group: z.literal("charge"),
    code: z.enum(CHARGE_CODES),
    label: z.string().optional(),
    basis: z.enum(CHARGE_BASES),
    ratePaisePerSqft: paiseValue.optional(),
    amountPaise: paiseValue,
  }),
]);

export type PriceLine = z.infer<typeof priceLineSchema>;

/** A booking's frozen price (`booking.price_snapshot`, version 1). It is never computed again (AC-15). */
export const priceSnapshotSchema = z.object({
  v: z.literal(1),
  priceListId: z.uuid(),
  version: z.int().positive(),
  pricedAt: z.union([z.date(), z.iso.datetime().transform((text) => new Date(text))]),
  /** The plot's area when it was sold, two decimals. */
  areaSqft: z.string().regex(/^\d+\.\d{2}$/),
  lines: z.array(priceLineSchema),
  listPricePaise: paiseValue,
  discountPaise: paiseValue,
  totalPaise: paiseValue,
});

export type PriceSnapshot = z.infer<typeof priceSnapshotSchema>;

/**
 * A value as JSONB text for raw SQL (`${jsonText(value)}::jsonb`): bigints become JSON numbers (exact
 * below 2^53), dates ISO text. The schemas above read them back as bigints.
 */
export function jsonText(value: unknown): string {
  return JSON.stringify(value, (_, inner: unknown) => (typeof inner === "bigint" ? Number(inner) : inner));
}

// Procedure inputs. The site procedure adds `siteId`.

const priceListId = z.uuid();

/** The counter's quote: the selected hold, or the Book now plot (AC-13). */
export const quoteInput = z.object({
  source: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("hold"), holdId: z.uuid() }),
    // Spec 0016, AC-10: the Book now buyer's mobile, once typed, so the quote lists the tokens they have on the site.
    z.object({ kind: z.literal("plot"), plotId: z.uuid(), buyerMobile: z.string().regex(MOBILE_PATTERN).optional() }),
  ]),
});

export const versionInput = z.object({ priceListId });

export const historyInput = z.object({
  /** The last row's version from the previous page. */
  cursor: z.int().positive().optional(),
  limit: z.int().min(1).max(HISTORY_PAGE_SIZE).default(HISTORY_PAGE_SIZE),
});

export const saveDraftInput = draftContentShape.extend({
  priceListId,
  /** The draft's `updatedAt` the editor loaded: the save token (AC-3). */
  updatedAt: z.date(),
});

export type SaveDraftInput = z.infer<typeof saveDraftInput>;

export const publishInput = z.object({
  priceListId,
  updatedAt: z.date(),
  /** Now, or a time at least a minute and at most a year ahead (AC-6); the browser reads it in India time. */
  when: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("now") }),
    z.object({ kind: z.literal("at"), at: z.date() }),
  ]),
});

export type PublishInput = z.infer<typeof publishInput>;
