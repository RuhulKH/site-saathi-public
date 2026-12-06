// The Site profile card saves (spec 0012, API surface). No server dependencies, like rules.ts. `values` are checked
// in full; `expected` is what the caller read, compared with the stored values and never trusted beyond that.

import { z } from "zod";

import {
  BROKER_HOLD_CAP_RANGE,
  HOLD_MINUTES_RANGE,
  TOKEN_HOLD_MINUTES_RANGE,
  TOKEN_PAISE_RANGE,
} from "../bookings/rules";
import { SITE_CODE_PATTERN, SITE_NAME_MAX } from "../maps/rules";
import { isCalendarDate } from "../payments/dates";
import {
  ADDRESS_LINE_MAX,
  ADDRESS_PART_MAX,
  APPROVAL_KINDS,
  APPROVAL_LABEL_MAX,
  APPROVAL_NUMBER_MAX,
  COORDINATE_PATTERN,
  INDIAN_STATES,
  isLatitude,
  isLongitude,
  isSharePct,
  isSiteArea,
  OWN_APPROVALS_MAX,
  OWNERS_MAX,
  PIN_PATTERN,
  SITE_SLUG_MAX,
  SITE_SLUG_PATTERN,
  surveyRepeatAt,
  SURVEY_NUMBER_MAX,
  SURVEY_NUMBERS_MAX,
} from "./rules";

/** Longer than any stored value, so a stale `expected` is compared rather than refused. */
const READ_TEXT_MAX = 1000;
const readText = z.string().max(READ_TEXT_MAX);

const calendarDate = z.string().refine(isCalendarDate, "Not a calendar date.");

/** An optional text field: trimmed, and empty means not added. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((text) => (text ? text : null));

export const detailsValues = z.object({
  name: z.string().trim().min(1).max(SITE_NAME_MAX),
  code: z.string().trim().toUpperCase().regex(SITE_CODE_PATTERN),
  slug: z.string().trim().toLowerCase().max(SITE_SLUG_MAX).regex(SITE_SLUG_PATTERN),
});

export const addressValues = z
  .object({
    line: optionalText(ADDRESS_LINE_MAX),
    locality: optionalText(ADDRESS_PART_MAX),
    taluka: optionalText(ADDRESS_PART_MAX),
    district: optionalText(ADDRESS_PART_MAX),
    state: z.enum(INDIAN_STATES).nullable(),
    pin: z.string().trim().regex(PIN_PATTERN).nullable(),
    lat: z
      .string()
      .regex(COORDINATE_PATTERN)
      .refine((lat) => isLatitude(Number(lat)))
      .nullable(),
    lng: z
      .string()
      .regex(COORDINATE_PATTERN)
      .refine((lng) => isLongitude(Number(lng)))
      .nullable(),
  })
  .refine((values) => (values.lat === null) === (values.lng === null), "Latitude and longitude go together.");

export const landValues = z.object({
  totalAreaSqft: z.string().trim().refine(isSiteArea).nullable(),
  surveyNumbers: z
    .array(z.string().trim().min(1).max(SURVEY_NUMBER_MAX))
    .max(SURVEY_NUMBERS_MAX)
    .refine((numbers) => surveyRepeatAt(numbers) === -1, "A survey number repeats."),
});

export type DetailsValues = z.infer<typeof detailsValues>;
export type AddressValues = z.infer<typeof addressValues>;
export type LandValues = z.infer<typeof landValues>;

const detailsRead = z.object({ name: readText, code: readText, slug: readText });
const addressRead = z.object({
  line: readText.nullable(),
  locality: readText.nullable(),
  taluka: readText.nullable(),
  district: readText.nullable(),
  state: readText.nullable(),
  pin: readText.nullable(),
  lat: readText.nullable(),
  lng: readText.nullable(),
});
const landRead = z.object({
  totalAreaSqft: readText.nullable(),
  surveyNumbers: z.array(readText).max(READ_TEXT_MAX),
});

/** `sites.updateProfile` (AC-2 to AC-6, AC-19): one card, what it was read at, and its new values. */
export const updateProfileInput = z.discriminatedUnion("card", [
  z.object({ card: z.literal("details"), expected: detailsRead, values: detailsValues }),
  z.object({ card: z.literal("address"), expected: addressRead, values: addressValues }),
  z.object({ card: z.literal("land"), expected: landRead, values: landValues }),
]);

export type UpdateProfileInput = z.infer<typeof updateProfileInput>;

/** One approval as the sheet sends it; a row with an id is an existing one (AC-7). */
const approvalRow = z
  .object({
    id: z.uuid().optional(),
    kind: z.enum(APPROVAL_KINDS),
    label: z.string().trim().min(1).max(APPROVAL_LABEL_MAX).nullable(),
    number: z.string().trim().min(1).max(APPROVAL_NUMBER_MAX),
    issuedOn: calendarDate.nullable(),
    expiresOn: calendarDate.nullable(),
  })
  .refine((row) => (row.kind === "other") === (row.label !== null), "Only the admin's own approvals have a label.");

const approvalRead = z.object({
  id: z.uuid(),
  kind: z.enum(APPROVAL_KINDS),
  label: readText.nullable(),
  number: readText,
  issuedOn: readText.nullable(),
  expiresOn: readText.nullable(),
});

const APPROVALS_MAX = OWN_APPROVALS_MAX + APPROVAL_KINDS.length - 1;

/** `sites.setApprovals` (AC-7, AC-19): the whole list, and the live rows it was read from. */
export const setApprovalsInput = z.object({
  expected: z.array(approvalRead).max(APPROVALS_MAX),
  approvals: z
    .array(approvalRow)
    .max(APPROVALS_MAX)
    .refine((rows) => rows.filter((row) => row.kind === "other").length <= OWN_APPROVALS_MAX, "Too many approvals.")
    .refine((rows) => {
      const ids = rows.flatMap((row) => (row.id === undefined ? [] : [row.id]));
      return new Set(ids).size === ids.length;
    }, "An approval appears twice."),
});

export type SetApprovalsInput = z.infer<typeof setApprovalsInput>;
export type ApprovalRead = z.infer<typeof approvalRead>;

/**
 * One owner as the sheet sends it (AC-9). The same person twice is answered as `duplicate_owner` with its row,
 * not refused here, so the sheet can mark it.
 */
const ownerRow = z.object({
  userId: z.string().min(1).max(READ_TEXT_MAX),
  sharePct: z.string().trim().refine(isSharePct, "A share is above 0 and at most 100, with up to 2 decimal places."),
  canApproveReserved: z.boolean(),
});

const ownerRead = z.object({
  id: z.uuid(),
  userId: readText,
  sharePct: readText,
  canApproveReserved: z.boolean(),
});

/** `sites.setOwners` (AC-9, AC-19): the whole list, and the live rows it was read from. */
export const setOwnersInput = z.object({
  expected: z.array(ownerRead).max(OWNERS_MAX),
  owners: z.array(ownerRow).max(OWNERS_MAX),
});

export type SetOwnersInput = z.infer<typeof setOwnersInput>;
export type OwnerRead = z.infer<typeof ownerRead>;

/**
 * `sites.setHoldRules` (spec 0016, AC-11): the hold lengths in minutes, the token in whole rupees as paise or none, and
 * the broker cap, each in its range; the token length is never shorter than the hold length. The site CHECKs hold the
 * same ranges.
 */
export const holdRulesInput = z
  .object({
    holdMinutes: z.int().min(HOLD_MINUTES_RANGE.min).max(HOLD_MINUTES_RANGE.max),
    tokenHoldMinutes: z.int().min(TOKEN_HOLD_MINUTES_RANGE.min).max(TOKEN_HOLD_MINUTES_RANGE.max),
    tokenPaise: z
      .bigint()
      .min(TOKEN_PAISE_RANGE.min)
      .max(TOKEN_PAISE_RANGE.max)
      .refine((paise) => paise % 100n === 0n, "A token is whole rupees.")
      .nullable(),
    brokerHoldCap: z.int().min(BROKER_HOLD_CAP_RANGE.min).max(BROKER_HOLD_CAP_RANGE.max),
  })
  .refine((rules) => rules.tokenHoldMinutes >= rules.holdMinutes, {
    path: ["tokenHoldMinutes"],
    message: "The hold length with a token is never shorter than the hold length.",
  });

export type HoldRulesInput = z.infer<typeof holdRulesInput>;
