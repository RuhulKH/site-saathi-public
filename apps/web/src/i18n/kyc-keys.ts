import type { RecordConsentResult, RecordWithdrawalResult } from "@site-saathi/api/modules/kyc/consent";
import type { KycDocumentType, KycStatus, MissingItem, Relation } from "@site-saathi/api/modules/kyc/rules";
import type { useTranslations } from "next-intl";

import type { KycUploadFailure } from "@/lib/kyc-upload";

/**
 * Message keys for KYC (spec 0017): typed maps of literal keys, never template strings, so a missing word fails
 * `check-types`.
 */
type KycKey = Parameters<ReturnType<typeof useTranslations<"kyc">>>[0];
type SheetKey = Parameters<ReturnType<typeof useTranslations<"kyc.sheet">>>[0];

/** The words of a number typed twice in the person sheet (AC-1): its labels, hints, and problems. */
type NumberWords = Record<
  "number" | "again" | "hint" | "againHint" | "keep" | "required" | "invalid" | "mismatch",
  SheetKey
>;

export const NUMBER_FIELD_KEYS = {
  aadhaar: {
    number: "aadhaar.number",
    again: "aadhaar.again",
    hint: "aadhaar.hint",
    againHint: "aadhaar.againHint",
    keep: "aadhaar.keep",
    required: "aadhaar.required",
    invalid: "aadhaar.invalid",
    mismatch: "aadhaar.mismatch",
  },
  pan: {
    number: "pan.number",
    again: "pan.again",
    hint: "pan.hint",
    againHint: "pan.againHint",
    keep: "pan.keep",
    required: "pan.required",
    invalid: "pan.invalid",
    mismatch: "pan.mismatch",
  },
} as const satisfies Record<"aadhaar" | "pan", NumberWords>;

/** A person's or booking's KYC status, always shown as words with an icon, never by color alone (AC-10). */
export const KYC_STATUS_KEYS = {
  incomplete: "status.incomplete",
  complete: "status.complete",
  verified: "status.verified",
} as const satisfies Record<KycStatus, KycKey>;

/** A photo slot's name (AC-5). */
export const SLOT_KEYS = {
  aadhaar_front: "slots.aadhaarFront",
  aadhaar_back: "slots.aadhaarBack",
  pan: "slots.pan",
  form60: "slots.form60",
  photo: "slots.photo",
} as const satisfies Record<KycDocumentType, KycKey>;

/** Why an upload did not land, in words the person at the counter can act on (AC-5, AC-15). */
export const UPLOAD_FAILURE_KEYS = {
  too_large: "slots.failed.too_large",
  unsupported_type: "slots.failed.unsupported_type",
  empty: "slots.failed.empty",
  slot_not_allowed: "slots.failed.slot_not_allowed",
  locked_verified: "slots.failed.locked_verified",
  no_co_applicant: "slots.failed.no_co_applicant",
  no_customer: "slots.failed.no_customer",
  rate_limited: "slots.failed.rate_limited",
  busy: "slots.failed.busy",
  failed: "slots.failed.failed",
} as const satisfies Record<KycUploadFailure, KycKey>;

/** Why a consent was not recorded (AC-8). */
export const CONSENT_OUTCOME_KEYS = {
  already_consented: "consent.outcome.already_consented",
  privacy_contact_missing: "consent.outcome.privacy_contact_missing",
  notice_outdated: "consent.outcome.notice_outdated",
  no_co_applicant: "consent.outcome.no_co_applicant",
} as const satisfies Record<Exclude<RecordConsentResult["outcome"], "consent_recorded">, KycKey>;

/** Why a withdrawal was not recorded (AC-8). */
export const WITHDRAWAL_OUTCOME_KEYS = {
  no_active_consent: "withdrawal.outcome.no_active_consent",
  no_co_applicant: "withdrawal.outcome.no_co_applicant",
} as const satisfies Record<Exclude<RecordWithdrawalResult["outcome"], "withdrawal_recorded">, KycKey>;

/** A co applicant's or nominee's relation to the buyer (AC-12, AC-13). */
export const RELATION_KEYS = {
  spouse: "relations.spouse",
  father: "relations.father",
  mother: "relations.mother",
  son: "relations.son",
  daughter: "relations.daughter",
  brother: "relations.brother",
  sister: "relations.sister",
  other: "relations.other",
} as const satisfies Record<Relation, KycKey>;

/** What a person's KYC still needs (AC-10), in the order `personKycStatus` lists it. */
export const MISSING_ITEM_KEYS = {
  address: "missing.address",
  aadhaar: "missing.aadhaar",
  aadhaar_front: "missing.aadhaarFront",
  aadhaar_back: "missing.aadhaarBack",
  pan_or_form60: "missing.panOrForm60",
  pan_photo: "missing.panPhoto",
  form60_photo: "missing.form60Photo",
  photo: "missing.photo",
  consent: "missing.consent",
} as const satisfies Record<MissingItem, KycKey>;
