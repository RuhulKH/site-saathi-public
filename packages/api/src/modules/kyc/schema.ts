// KYC inputs (spec 0017). No server dependencies, like rules.ts. Numbers arrive once (the screen asks twice and
// compares); they are normalized here and never logged.
import { z } from "zod";

import { calendarDate } from "../payments/schema";
import {
  ADDRESS_MAX_LENGTH,
  isValidAadhaar,
  isValidPan,
  KYC_PERSONS,
  NOMINEES_MAX,
  normalizeAadhaar,
  normalizePan,
  OCCUPATION_MAX_LENGTH,
  PERSON_NAME_MAX_LENGTH,
  RELATIONS,
} from "./rules";

export const aadhaarSchema = z
  .string()
  .max(20)
  .transform(normalizeAadhaar)
  .refine(isValidAadhaar, { message: "Not a valid Aadhaar number" });

export const panSchema = z.string().max(20).transform(normalizePan).refine(isValidPan, { message: "Not a valid PAN" });

/** A PAN, or Form 60 in its place (AC-4). */
export const panChoiceSchema = z.union([z.object({ number: panSchema }), z.object({ form60: z.literal(true) })]);

const optionalText = (max: number) => z.string().trim().min(1).max(max).nullable().optional();

export const kycPersonSchema = z.enum(KYC_PERSONS);

export const forBookingInput = z.object({ bookingId: z.uuid() });

/**
 * Whose KYC a staff call is for (spec 0018, AC-11): a booking's buyer or co applicant as before, or a launch
 * registration's buyer. Exactly one of the booking and the registration; a registration has only its buyer.
 */
const subjectFields = {
  bookingId: z.uuid().optional(),
  registrationId: z.uuid().optional(),
  person: kycPersonSchema,
};

function oneSubject(input: { bookingId?: string | undefined; registrationId?: string | undefined; person: string }) {
  return (
    (input.bookingId === undefined) !== (input.registrationId === undefined) &&
    (input.registrationId === undefined || input.person === "buyer")
  );
}

const ONE_SUBJECT = { message: "Name a booking, or a launch registration with its buyer", path: ["registrationId"] };

/**
 * `kyc.savePerson` (AC-1 to AC-4, AC-14). `expectedVersion` is the person's version as last read, or null for a buyer
 * with no KYC yet. `address` is the buyer's (it edits the customer's address); a co applicant's is on their own row.
 */
export const savePersonInput = z
  .object({
    ...subjectFields,
    expectedVersion: z.number().int().min(0).nullable(),
    address: optionalText(ADDRESS_MAX_LENGTH),
    occupation: optionalText(OCCUPATION_MAX_LENGTH),
    aadhaar: aadhaarSchema.optional(),
    pan: panChoiceSchema.optional(),
  })
  .refine((input) => input.person === "buyer" || input.address === undefined, {
    message: "A co applicant's address is saved with their details",
    path: ["address"],
  })
  .refine(oneSubject, ONE_SUBJECT);

/** `kyc.viewLog` (AC-7): a person's Viewed by list, newest first; `cursor` is the last `seq` of the page before. */
export const viewLogInput = z.object({
  bookingId: z.uuid(),
  person: kycPersonSchema,
  cursor: z.bigint().positive().optional(),
  limit: z.number().int().min(1).max(50).default(20),
});

/** `kyc.recordConsent` (AC-8): the notice version the screen showed, and the tick. */
export const recordConsentInput = z
  .object({
    ...subjectFields,
    noticeVersion: z.string().regex(/^[0-9]{1,4}$/),
    agreed: z.literal(true),
  })
  .refine(oneSubject, ONE_SUBJECT);

/** `kyc.recordWithdrawal` (AC-8): the India date the withdrawal reached the builder, not after today. */
export const recordWithdrawalInput = z
  .object({
    ...subjectFields,
    receivedOn: calendarDate,
  })
  .refine(oneSubject, ONE_SUBJECT);

/** `kyc.verify` (AC-11): the version the stamp is for. */
export const verifyInput = z.object({
  bookingId: z.uuid(),
  person: kycPersonSchema,
  expectedVersion: z.number().int().min(0),
});

const mobileSchema = z.string().regex(/^[6-9][0-9]{9}$/);
const relationSchema = z.enum(RELATIONS);
const personName = z.string().trim().min(1).max(PERSON_NAME_MAX_LENGTH);

/** `kyc.saveCoApplicant` (AC-12, AC-14): adds the booking's co applicant, or changes the live one's details. */
export const saveCoApplicantInput = z.object({
  bookingId: z.uuid(),
  expectedPartiesVersion: z.number().int().min(0),
  name: personName,
  mobile: mobileSchema,
  email: z.email().max(254).nullable().optional(),
  address: optionalText(ADDRESS_MAX_LENGTH),
  relation: relationSchema,
});

/** `kyc.removeCoApplicant` (AC-12). */
export const removeCoApplicantInput = z.object({
  bookingId: z.uuid(),
  expectedPartiesVersion: z.number().int().min(0),
});

/** One nominee in display order; `id` keeps an existing one, none adds a new one (AC-13). */
export const nomineeInput = z.object({
  id: z.uuid().optional(),
  name: personName,
  relation: relationSchema,
  dateOfBirth: calendarDate,
  sharePercent: z.number().int().min(1).max(100),
  guardianName: optionalText(PERSON_NAME_MAX_LENGTH),
  mobile: mobileSchema.nullable().optional(),
  address: optionalText(ADDRESS_MAX_LENGTH),
});

/** `kyc.saveNominees` (AC-13, AC-14): the booking's whole nominee list, 0 to 4, in display order. */
export const saveNomineesInput = z.object({
  bookingId: z.uuid(),
  expectedPartiesVersion: z.number().int().min(0),
  nominees: z.array(nomineeInput).max(NOMINEES_MAX),
});

/** `kyc.saveMine` (AC-15): a customer's own fields; no person, no booking. */
export const saveMineInput = z.object({
  expectedVersion: z.number().int().min(0).nullable(),
  address: optionalText(ADDRESS_MAX_LENGTH),
  occupation: optionalText(OCCUPATION_MAX_LENGTH),
  aadhaar: aadhaarSchema.optional(),
  pan: panChoiceSchema.optional(),
});

/** `kyc.consentMine` (AC-8, AC-15): the customer's own consent, method `self`. */
export const consentMineInput = z.object({
  noticeVersion: z.string().regex(/^[0-9]{1,4}$/),
  agreed: z.literal(true),
});

export type ForBookingInput = z.infer<typeof forBookingInput>;
export type SaveMineInput = z.infer<typeof saveMineInput>;
export type ConsentMineInput = z.infer<typeof consentMineInput>;
export type SaveCoApplicantInput = z.infer<typeof saveCoApplicantInput>;
export type RemoveCoApplicantInput = z.infer<typeof removeCoApplicantInput>;
export type SaveNomineesInput = z.infer<typeof saveNomineesInput>;
export type RecordConsentInput = z.infer<typeof recordConsentInput>;
export type RecordWithdrawalInput = z.infer<typeof recordWithdrawalInput>;
export type VerifyInput = z.infer<typeof verifyInput>;
export type ViewLogInput = z.infer<typeof viewLogInput>;
export type SavePersonInput = z.infer<typeof savePersonInput>;
