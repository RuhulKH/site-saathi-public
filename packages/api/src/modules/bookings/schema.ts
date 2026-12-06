// Input rules for holds and bookings (spec 0005), shared by the procedures and the counter's forms.
// No server dependencies: the web app imports this file too.
import { z } from "zod";

import { MOBILE_PATTERN } from "../../access/customers";
import { planChoiceInput } from "../payments/schema";
import { DISCOUNT_REASON_MAX_LENGTH } from "../prices/rules";
import { LIST_DEFAULT_LIMIT, LIST_MAX_LIMIT, MAX_TOTAL_PAISE, NOTE_MAX_LENGTH, STAFF_RELEASE_REASONS } from "./rules";

/** Optional free text: trimmed, and blank means not given. */
export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => value || undefined);

/**
 * A walk in buyer, found by mobile. A known mobile keeps its saved name (the form shows it to
 * confirm); address and email fill only blanks on the customer row (AC-4).
 */
export const buyerInput = z.object({
  mobile: z.string().regex(MOBILE_PATTERN),
  name: z.string().trim().min(1).max(120),
  address: optionalText(500),
  email: z
    .string()
    .trim()
    .max(254)
    .pipe(z.union([z.literal(""), z.email()]))
    .optional()
    .transform((value) => value || undefined),
});

export type BuyerInput = z.infer<typeof buyerInput>;

/** A buyer as a form sends it, before the rules trim and drop blanks. */
export type BuyerFields = z.input<typeof buyerInput>;

export const claimInput = z.object({ plotId: z.uuid() });

/** Spec 0015, AC-11: staff may credit one of the plot's live brokers; a broker caller is always credited themselves. */
export const brokerIdInput = z.string().min(1).max(100).optional();

/** Spec 0016, AC-5: Hold with token, with the `clientRef` the counter made once for its cash. */
export const tokenInput = z.object({ clientRef: z.uuid() });

export const createForBuyerInput = z.object({
  plotId: z.uuid(),
  buyer: buyerInput,
  brokerId: brokerIdInput,
  token: tokenInput.optional(),
});

/** Spec 0016, AC-4: Take token on an active hold. */
export const recordTokenInput = z.object({ holdId: z.uuid(), clientRef: z.uuid() });

/** Spec 0016, AC-6: a builder admin's Extend: the new deadline, and a note of 1 to 500 characters, not blank. */
export const extendInput = z.object({
  holdId: z.uuid(),
  expiresAt: z.date(),
  note: z.string().trim().min(1).max(NOTE_MAX_LENGTH),
});

/**
 * Staff name a reason from the list, and a note for `other`. A customer's release ignores both
 * (always `released_by_customer`), so the reason is optional here and the service requires it for staff.
 */
export const releaseInput = z
  .object({
    holdId: z.uuid(),
    reason: z.enum(STAFF_RELEASE_REASONS).optional(),
    note: optionalText(NOTE_MAX_LENGTH),
    /** Spec 0016, AC-7: staff on a token hold pay the token back now, with this refund's `clientRef`. */
    refundNow: tokenInput.optional(),
  })
  .refine((input) => input.reason !== "other" || input.note !== undefined, {
    path: ["note"],
    message: "A note is required when the reason is other.",
  });

/** Spec 0016, AC-13: the counter queue's order, newest held first or the soonest deadline first. */
export const HOLD_SORTS = ["newest", "ending"] as const;

export type HoldSort = (typeof HOLD_SORTS)[number];

/** The last row's pair from the previous page: its start for Newest, its deadline for Ending soonest. */
const holdCursor = z.union([
  z.object({ createdAt: z.date(), id: z.uuid() }),
  z.object({ expiresAt: z.date(), id: z.uuid() }),
]);

export type HoldCursor = z.infer<typeof holdCursor>;

export const listActiveHoldsInput = z
  .object({
    /** The plot panel's lookup of one plot's hold. */
    plotId: z.uuid().optional(),
    /** The counter's lookup of one hold opened by id (Open at counter), wherever it sits in the queue. */
    holdId: z.uuid().optional(),
    /** A plot number prefix, mobile digits prefix, or a part of the name, any case. */
    q: z.string().trim().max(120).optional(),
    sort: z.enum(HOLD_SORTS).default("newest"),
    cursor: holdCursor.optional(),
    limit: z.number().int().min(1).max(LIST_MAX_LIMIT).default(LIST_DEFAULT_LIMIT),
  })
  .refine((input) => !input.cursor || "expiresAt" in input.cursor === (input.sort === "ending"), {
    path: ["cursor"],
    message: "The cursor does not match the sort.",
  });

/** Whole paise above zero: a price and the cash received now (AC-5). */
const paise = z.bigint().positive();

/**
 * A negotiated discount (spec 0010, AC-13): whole rupees above zero, and its reason, trimmed. Left out for
 * no discount. Only `booking.discount` holders may send one; the transaction checks it is below the list price.
 */
export const discountInput = z.object({
  amountPaise: paise.max(MAX_TOTAL_PAISE).refine((value) => value % 100n === 0n, "A discount is whole rupees."),
  reason: z.string().trim().min(1).max(DISCOUNT_REASON_MAX_LENGTH),
});

export const createBookingInput = z.object({
  /** Made by the counter once per cash entry and kept across retries (AC-7). */
  clientRef: z.uuid(),
  source: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("hold"), holdId: z.uuid() }),
    z.object({ kind: z.literal("direct"), plotId: z.uuid(), buyer: buyerInput }),
  ]),
  /** The list price the counter showed (spec 0010, AC-14): a different price now is `price_changed`. */
  expectedListPricePaise: paise.max(MAX_TOTAL_PAISE),
  discount: discountInput.optional(),
  /** The payment plan and the version the counter showed (spec 0011, AC-4). */
  plan: planChoiceInput,
  amountPaise: paise,
  note: optionalText(NOTE_MAX_LENGTH),
  /** Only after staff confirm a `buyer_has_hold` answer: release that hold in the same booking (AC-6). */
  releaseOtherHold: z.boolean().optional(),
  /** Spec 0015, AC-11: a broker to credit, live on the plot, where the converted hold names none. */
  brokerId: brokerIdInput,
  /**
   * Spec 0016, AC-10: the ids of the tokens the counter showed would apply (`prices.quote.tokens`). A different set
   * now is `tokens_changed`.
   */
  expectedTokenPaymentIds: z.array(z.uuid()).max(LIST_MAX_LIMIT).default([]),
});

export type CreateBookingInput = z.infer<typeof createBookingInput>;

export const listBookingsInput = z.object({
  /** The plot panel's lookup of a booked plot's receipt. */
  plotId: z.uuid().optional(),
  /** The last row's pair from the previous page. */
  cursor: z.object({ bookedAt: z.date(), id: z.uuid() }).optional(),
  limit: z.number().int().min(1).max(LIST_MAX_LIMIT).default(LIST_DEFAULT_LIMIT),
});

export const paymentInput = z.object({ paymentId: z.uuid() });
