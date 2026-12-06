// Stored shapes and procedure inputs for payment plans and collections (spec 0011). No server dependencies:
// the web app imports this file too.
import { z } from "zod";

import { MAX_TOTAL_PAISE, NOTE_MAX_LENGTH } from "../bookings/rules";
import { isCalendarDate } from "./dates";
import { planRulesSchema } from "./plan-rules";
import {
  DUES_DEFAULT_LIMIT,
  DUES_FILTERS,
  DUES_MAX_LIMIT,
  INSTALLMENT_KINDS,
  MAX_CUSTOM_ROWS,
  PLAN_NAME_MAX,
  REASON_MAX,
  ROW_LABEL_MAX,
  SEARCH_MAX,
  STAGE_NAME_MAX,
} from "./rules";

/**
 * Whole paise in the `plan_snapshot` and `receipt_summary` columns: written as JSON strings (storedJson), read
 * back as bigints. A JSON number is read too.
 */
const storedPaise = z.union([
  z.bigint(),
  z
    .string()
    .regex(/^-?\d+$/)
    .transform((text) => BigInt(text)),
  z.int().transform((value) => BigInt(value)),
]);

/** A calendar date, `YYYY-MM-DD`. */
export const calendarDate = z.string().refine(isCalendarDate, "Not a calendar date.");

/** A value as JSONB text for raw SQL (`${storedJson(value)}::jsonb`), with bigints as strings. */
export function storedJson(value: unknown): string {
  return JSON.stringify(value, (_, inner: unknown) => (typeof inner === "bigint" ? inner.toString() : inner));
}

/**
 * A site plan as a booking got it (`booking_plan.plan_snapshot`, source `site_plan`): the template's name,
 * type, version, and rules at that moment, and the names of the stages its rows name. Never read from the
 * live template again, so later edits reach only later bookings.
 */
export const sitePlanSnapshotSchema = z
  .object({
    name: z.string(),
    version: z.int().positive(),
    stages: z.array(z.object({ id: z.uuid(), name: z.string() })),
  })
  .and(planRulesSchema);

export type SitePlanSnapshot = z.infer<typeof sitePlanSnapshotSchema>;

/** The typed rows of Custom for this booking (source `custom_booking`). */
export const customPlanSnapshotSchema = z.object({
  rows: z.array(z.object({ label: z.string(), dueDate: calendarDate, amountPaise: storedPaise })),
});

export type CustomPlanSnapshot = z.infer<typeof customPlanSnapshotSchema>;

/** What a row is called on screen and on paper: worded from the messages by kind and number, or its own label. */
const rowNameShape = {
  kind: z.enum(INSTALLMENT_KINDS),
  label: z.string().optional(),
  /** The monthly index, and how many there are ("Installment 3 of 24"). */
  number: z.int().optional(),
  count: z.int().optional(),
};

export type RowName = { kind: (typeof INSTALLMENT_KINDS)[number]; label?: string; number?: number; count?: number };

/**
 * What a receipt prints about the schedule (`payment.receipt_summary`, AC-13), worked out in the payment's own
 * transaction and frozen with it, so every reprint matches the original after later changes.
 */
export const scheduleSummarySchema = z.object({
  v: z.literal(1),
  /** Spec 0016, AC-10: the tokens a booking applied ahead of its cash; counted in paid to date, not in `settled`. */
  tokens: z.array(z.object({ receiptNumber: z.string(), amountPaise: storedPaise })).optional(),
  settled: z.array(
    z.object({
      installmentId: z.uuid(),
      ...rowNameShape,
      appliedPaise: storedPaise,
      /** Whether this payment finished the row. */
      nowPaid: z.boolean(),
    }),
  ),
  paidToDatePaise: storedPaise,
  payablePaise: storedPaise,
  balancePaise: storedPaise,
  /** Null when the booking is fully paid. */
  nextDue: z
    .object({
      ...rowNameShape,
      /** Null while its stage is pending ("Awaiting" the stage). */
      dueDate: calendarDate.nullable(),
      stageName: z.string().optional(),
      leftPaise: storedPaise,
    })
    .nullable(),
});

export type ReceiptSummary = z.infer<typeof scheduleSummarySchema>;

/** Spec 0016, AC-4: a token's receipt block, frozen when it was taken: its plot and how long it held the plot then. */
export const tokenSummarySchema = z.object({
  kind: z.literal("token"),
  plotNumber: z.string(),
  holdUntil: z.coerce.date(),
});

export type TokenSummary = z.infer<typeof tokenSummarySchema>;

/** Spec 0016, AC-9: a refund's receipt block: the plot and the token receipt it paid back. */
export const refundSummarySchema = z.object({
  kind: z.literal("refund"),
  plotNumber: z.string(),
  tokenReceiptNumber: z.string(),
});

export type RefundSummary = z.infer<typeof refundSummarySchema>;

/**
 * Spec 0018, AC-13: a launch registration fee's receipt block, frozen when it was taken: the registration, how many
 * selections it bought at what fee each, and the launch's start then.
 */
export const registrationFeeSummarySchema = z.object({
  kind: z.literal("registration_fee"),
  registrationNumber: z.string(),
  selections: z.int().positive(),
  feePerSelectionPaise: storedPaise,
  launchStartsAt: z.coerce.date(),
});

export type RegistrationFeeSummary = z.infer<typeof registrationFeeSummarySchema>;

/**
 * Every shape `payment.receipt_summary` holds. The token, refund, and registration fee shapes come first: they carry
 * `kind`, and stored schedule summaries have none. Readers branch on the payment's purpose and parse the one shape it
 * holds.
 */
export const receiptSummarySchema = z.union([
  tokenSummarySchema,
  refundSummarySchema,
  registrationFeeSummarySchema,
  scheduleSummarySchema,
]);

// Procedure inputs. The site procedure adds `siteId`.

/** The plan the counter showed (AC-4): a different version now is `plan_changed`. */
export const planChoiceInput = z.object({ planId: z.uuid(), expectedVersion: z.int().positive() });

/** A plan template's name (AC-1): trimmed, 1 to 80 characters. */
export const planNameSchema = z.string().trim().min(1).max(PLAN_NAME_MAX);

/** A stage's name (AC-2): trimmed, 1 to 80 characters. */
export const stageNameSchema = z.string().trim().min(1).max(STAGE_NAME_MAX);

/** A correction or undo reason (AC-2): trimmed, at most 200. Blank is `reason_required`, never a bad request. */
const stageReason = z.string().trim().max(REASON_MAX);

export const planOverviewInput = z.object({ includeArchived: z.boolean().optional() });

/** `paymentPlans.create` (AC-1): the type is chosen here and never changes. */
export const createPlanInput = z.object({ name: planNameSchema, isDefault: z.boolean() }).and(planRulesSchema);

export type CreatePlanInput = z.infer<typeof createPlanInput>;

/** `paymentPlans.update` (AC-1): the type must be the plan's own; the version is the one the editor loaded. */
export const updatePlanInput = z
  .object({ planId: z.uuid(), expectedVersion: z.int().positive(), name: planNameSchema, isDefault: z.boolean() })
  .and(planRulesSchema);

export type UpdatePlanInput = z.infer<typeof updatePlanInput>;

export const archivePlanInput = z.object({ planId: z.uuid(), archived: z.boolean() });

export const createStageInput = z.object({ name: stageNameSchema });

/** `milestones.update` (AC-2): a rename, a move, or both. */
export const updateStageInput = z.object({
  milestoneId: z.uuid(),
  name: stageNameSchema.optional(),
  move: z.enum(["up", "down"]).optional(),
});

export const stageInput = z.object({ milestoneId: z.uuid() });

/** `milestones.markReached` (AC-2): a reason is needed only when the stage is already reached. */
export const markReachedInput = z.object({
  milestoneId: z.uuid(),
  reachedOn: calendarDate,
  reason: stageReason.optional(),
});

export const undoStageInput = z.object({ milestoneId: z.uuid(), reason: stageReason });

export const bookingDetailInput = z.object({ bookingId: z.uuid() });

/** Optional free text: trimmed, and blank means not given. */
const optionalNote = z
  .string()
  .trim()
  .max(NOTE_MAX_LENGTH)
  .optional()
  .transform((value) => value || undefined);

/** A plan change reason (AC-8): trimmed, 1 to 200 characters. Never logged. */
export const planChangeReasonSchema = z.string().trim().min(1).max(REASON_MAX);

/** One typed row of Custom for this booking (AC-9). Its date is checked against today by the service. */
export const customRowInput = z.object({
  label: z.string().trim().min(1).max(ROW_LABEL_MAX),
  dueDate: calendarDate,
  amountPaise: z.bigint().min(100n).max(MAX_TOTAL_PAISE),
});

/**
 * The typed rows (AC-9): 1 to 240, each at least ₹1 in whole rupees, except the last, which takes any paise of
 * what is left.
 */
export const customRowsInput = z
  .array(customRowInput)
  .min(1)
  .max(MAX_CUSTOM_ROWS)
  .superRefine((rows, context) => {
    rows.forEach((row, index) => {
      if (index < rows.length - 1 && row.amountPaise % 100n !== 0n)
        context.addIssue({ code: "custom", path: [index, "amountPaise"], message: "whole_rupees" });
    });
  });

/** `bookings.changePlan` (AC-8 to AC-10): the target plan, or typed rows, on the plan history number the admin saw. */
export const changePlanInput = z.object({
  bookingId: z.uuid(),
  /** The current plan's number the admin saw; null for a booking with no plan yet. */
  expectedPlanSeq: z.int().positive().nullable(),
  target: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("site_plan"), planId: z.uuid(), expectedVersion: z.int().positive() }),
    z.object({ kind: z.literal("custom"), rows: customRowsInput }),
  ]),
  reason: planChangeReasonSchema,
});

export type ChangePlanInput = z.infer<typeof changePlanInput>;

/** `payments.collect` (AC-5): cash toward an active booking with a plan. */
export const collectInput = z.object({
  bookingId: z.uuid(),
  /** Made once per entry by the screen and kept across retries until it succeeds. */
  clientRef: z.uuid(),
  amountPaise: z.bigint().positive().max(MAX_TOTAL_PAISE),
  note: optionalNote,
});

export type CollectInput = z.infer<typeof collectInput>;

/** `bookings.search` (AC-12): booking number, plot number, mobile, or name, 1 to 60 characters. */
export const bookingSearchInput = z.object({ q: z.string().trim().min(1).max(SEARCH_MAX) });

/**
 * Where the next Dues page starts (AC-14): after the last row's due date and id on a dated filter, or after its
 * stage order (sort order, then name), booking date, and id on Awaiting a stage.
 */
export const duesCursorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("dated"), dueDate: calendarDate, id: z.uuid() }),
  z.object({
    kind: z.literal("stage"),
    sortOrder: z.int(),
    stageName: z.string(),
    bookedAt: z.date(),
    id: z.uuid(),
  }),
]);

export type DuesCursor = z.infer<typeof duesCursorSchema>;

/** `dues.list` (AC-14): one filter, an optional search with AC-12's rules, and a cursor of the filter's kind. */
export const duesInput = z
  .object({
    filter: z.enum(DUES_FILTERS),
    /** Blank means no search. */
    q: z
      .string()
      .trim()
      .max(SEARCH_MAX)
      .optional()
      .transform((value) => value || undefined),
    cursor: duesCursorSchema.optional(),
    limit: z.int().min(1).max(DUES_MAX_LIMIT).default(DUES_DEFAULT_LIMIT),
  })
  .refine((input) => !input.cursor || (input.cursor.kind === "stage") === (input.filter === "awaiting_stage"), {
    message: "The cursor is of another filter.",
    path: ["cursor"],
  });

export type DuesInput = z.infer<typeof duesInput>;
