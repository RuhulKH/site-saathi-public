// Input rules for launches and their registrations (spec 0018, API surface). The site procedure adds `siteId`.
// No server dependencies: the Launch screen's forms import this file too.
import { z } from "zod";

import { buyerInput } from "../bookings/schema";
import { SITE_SLUG_MAX, SITE_SLUG_PATTERN } from "../sites/rules";
import {
  CANCEL_REASON_MAX_LENGTH,
  FEE_MAX_PAISE,
  FEE_MIN_PAISE,
  MAX_SELECTIONS_LIMIT,
  OFFICE_MOBILE_PATTERN,
  VENUE_ADDRESS_MAX_LENGTH,
  VENUE_NAME_MAX_LENGTH,
} from "./rules";

/** Optional text that may be cleared: trimmed, and blank means none. */
const clearableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((value) => value || null);

/** A fee per selection in whole rupees, ₹1 to ₹1,00,000, as paise. */
export const feePerSelectionSchema = z
  .bigint()
  .min(FEE_MIN_PAISE)
  .max(FEE_MAX_PAISE)
  .refine((paise) => paise % 100n === 0n, { message: "The fee is in whole rupees" });

/**
 * A launch setup as the form holds it (AC-1): every field, a missing or blank one saved as none. A draft may lack
 * any of the times, the fee, and the office mobile; publish needs them all.
 */
export const launchValuesInput = z.object({
  startsAt: z.date().nullable().optional().default(null),
  onlineClosesAt: z.date().nullable().optional().default(null),
  cashDeadlineAt: z.date().nullable().optional().default(null),
  feePerSelectionPaise: feePerSelectionSchema.nullable().optional().default(null),
  maxSelections: z.int().min(1).max(MAX_SELECTIONS_LIMIT),
  venueName: clearableText(VENUE_NAME_MAX_LENGTH),
  venueAddress: clearableText(VENUE_ADDRESS_MAX_LENGTH),
  officeMobile: z.string().regex(OFFICE_MOBILE_PATTERN).nullable().optional().default(null),
});

export type LaunchValuesInput = z.infer<typeof launchValuesInput>;

/** `launches.save` (AC-1, AC-3): a new draft (`launchId` null), or a change at the version the screen read. */
export const saveLaunchInput = z
  .object({
    launchId: z.uuid().nullable(),
    expectedVersion: z.int().positive().nullable(),
    values: launchValuesInput,
  })
  .refine((input) => (input.launchId === null) === (input.expectedVersion === null), {
    message: "A new launch has no version; a saved one needs the version it was read at",
    path: ["expectedVersion"],
  });

/** `launches.publish` (AC-2). */
export const publishLaunchInput = z.object({ launchId: z.uuid(), expectedVersion: z.int().positive() });

/** `launches.cancel` (AC-4): the reason is required, 1 to 500 characters. */
export const cancelLaunchInput = z.object({
  launchId: z.uuid(),
  expectedVersion: z.int().positive(),
  reason: z.string().trim().min(1).max(CANCEL_REASON_MAX_LENGTH),
});

/** `registrations.registerBuyer` (AC-10): spec 0005's walk in buyer, by mobile; the address fills only a blank one. */
export const registerBuyerInput = z.object({
  buyer: buyerInput.pick({ mobile: true, name: true, address: true }),
});

/** A public launch page's slug (spec 0012's pattern); the page checks it before calling, so a malformed one costs no call. */
export const launchSlugInput = z.object({ slug: z.string().max(SITE_SLUG_MAX).regex(SITE_SLUG_PATTERN) });

/**
 * `launches.register` (AC-7): the slug, and the name and mobile typed on the form. An account already linked to a
 * customer of the builder registers that row; the typed ones are then ignored.
 */
export const registerOnlineInput = launchSlugInput.extend({
  name: z.string().trim().min(1).max(120),
  mobile: z.string().regex(OFFICE_MOBILE_PATTERN),
});

/** One registration of the call's site. */
export const registrationInput = z.object({ registrationId: z.uuid() });

/**
 * `registrations.recordFee` (AC-12): how many selections the cash buys, the fee per selection the screen showed, and
 * the `clientRef` the screen made once for this cash.
 */
export const recordFeeInput = z.object({
  registrationId: z.uuid(),
  selections: z.int().min(1).max(MAX_SELECTIONS_LIMIT),
  expectedFeePerSelectionPaise: feePerSelectionSchema,
  clientRef: z.uuid(),
});

/** `registrations.list` (AC-15): a launch's registrations, newest first, 50 a page unless asked. */
export const listRegistrationsInput = z.object({
  launchId: z.uuid(),
  q: z.string().trim().max(120).optional(),
  cursor: z.object({ createdAt: z.date(), id: z.uuid() }).optional(),
  limit: z.int().min(1).max(100).default(50),
});

export type SaveLaunchInput = z.infer<typeof saveLaunchInput>;
export type RecordFeeInput = z.infer<typeof recordFeeInput>;
