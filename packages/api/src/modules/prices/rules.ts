// Limits for price lists (spec 0010). No server dependencies: the web app imports this file too.

/** ₹1,00,000 per sq.ft in paise: the largest base rate, premium, or per sq.ft charge. */
export const MAX_RATE_PAISE_PER_SQFT = 10_000_000n;

/** Premiums and charges one version may carry (AC-3). */
export const MAX_PREMIUMS = 20;
export const MAX_CHARGES = 20;

/** Longest note on a version, label on a custom charge, and tag a Tag premium names. */
export const NOTE_MAX_LENGTH = 120;
export const CHARGE_LABEL_MAX_LENGTH = 60;
export const PREMIUM_TAG_MAX_LENGTH = 40;

/** Longest reason an admin gives for a discount at booking (AC-13). */
export const DISCOUNT_REASON_MAX_LENGTH = 200;

/** A scheduled version takes effect at least this long after publish, and at most this many days after (AC-6). */
export const SCHEDULE_MIN_LEAD_SECONDS = 60;
export const SCHEDULE_MAX_DAYS = 365;

/** Past, withdrawn, and discarded versions per page of the Prices page's history. */
export const HISTORY_PAGE_SIZE = 20;

/** Plot statuses that show a price under the list in force (AC-9). Booked plots show their sale price instead. */
export const PRICED_STATUSES = ["available", "held", "reserved", "owner_share"] as const;

export const PREMIUM_CONDITIONS = ["corner", "garden_facing", "main_road", "facing", "tag"] as const;
export type PremiumCondition = (typeof PREMIUM_CONDITIONS)[number];

export const CHARGE_CODES = ["development", "legal", "registration", "maintenance_deposit", "custom"] as const;
export type ChargeCode = (typeof CHARGE_CODES)[number];

export const CHARGE_BASES = ["flat", "per_sqft"] as const;
export type ChargeBasis = (typeof CHARGE_BASES)[number];

/** The charges a blank first draft lists, with no amounts yet (AC-2). */
export const STANDARD_CHARGES: readonly { code: Exclude<ChargeCode, "custom">; basis: ChargeBasis }[] = [
  { code: "development", basis: "per_sqft" },
  { code: "legal", basis: "flat" },
  { code: "registration", basis: "flat" },
  { code: "maintenance_deposit", basis: "flat" },
];
