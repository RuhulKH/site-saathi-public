// Limits and fixed lists for payment plans and installments (spec 0011). No server dependencies: the web
// app imports this file too. Percentages are basis points everywhere (25% is 2500), never floats.

/** 100% in basis points. */
export const WHOLE_BP = 10_000;

/** A full payment discount is at most 30% (AC-1). */
export const MAX_PLAN_DISCOUNT_BP = 3000;
/** A down payment is at most 90% (AC-1). */
export const MAX_DOWN_PAYMENT_BP = 9000;
export const MAX_MONTHLY_COUNT = 240;
/** Rows of a milestone or custom plan template. */
export const MAX_PLAN_ROWS = 60;
/** Rows of Custom for this booking (AC-9). */
export const MAX_CUSTOM_ROWS = 240;
/** Days to pay a full payment, a down payment, or a stage. */
export const MAX_DUE_DAYS = 365;
/** Days after the start for a plan row. */
export const MAX_ROW_DAYS = 3650;
export const MAX_START_GAP_MONTHS = 12;
/** A custom row is due at most this many years ahead (AC-9). */
export const CUSTOM_HORIZON_YEARS = 10;

export const PLAN_NAME_MAX = 80;
/** A development stage's name (AC-2). */
export const STAGE_NAME_MAX = 80;
export const ROW_LABEL_MAX = 60;
/** A plan change, stage correction, or undo reason. Never logged. */
export const REASON_MAX = 200;

/** The Dues page's "Due in 7 days": today to today + 6. */
export const DUE_SOON_DAYS = 7;
/** The Collect payment tab's search results. */
export const SEARCH_LIMIT = 20;
/** A booking search (the Collect payment tab, the Dues page) is 1 to 60 characters. */
export const SEARCH_MAX = 60;
export const DUES_DEFAULT_LIMIT = 50;
export const DUES_MAX_LIMIT = 100;

/** The Dues page's filters (AC-14): due before today, today to today + 6, every dated row, and no date yet. */
export const DUES_FILTERS = ["overdue", "next_7_days", "dated", "awaiting_stage"] as const;
export type DuesFilter = (typeof DUES_FILTERS)[number];

/** The calendar every due date and "today" is counted in (spec 0011, Value sourcing). */
export const PLAN_TIME_ZONE = "Asia/Kolkata";

/** Must match the PaymentPlanType enum in packages/db. */
export const PAYMENT_PLAN_TYPES = ["full_payment", "down_payment_emi", "milestone", "custom"] as const;
export type PaymentPlanType = (typeof PAYMENT_PLAN_TYPES)[number];

/** Must match the InstallmentKind enum in packages/db. */
export const INSTALLMENT_KINDS = ["full_payment", "down_payment", "monthly", "plan_row", "custom"] as const;
export type InstallmentKind = (typeof INSTALLMENT_KINDS)[number];

/** Must match the InstallmentStatus enum in packages/db. `waived` is reserved for #32. */
export const INSTALLMENT_STATUSES = ["due", "partially_paid", "paid", "waived", "superseded"] as const;
export type InstallmentStatus = (typeof INSTALLMENT_STATUSES)[number];
