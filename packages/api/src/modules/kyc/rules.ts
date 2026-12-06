// KYC rules (spec 0017). No server dependencies: the person sheet imports this file too, so the browser checks a number
// with the same rules the server enforces, and shows the same masks and missing items.

export const KYC_DOCUMENT_TYPES = ["aadhaar_front", "aadhaar_back", "pan", "form60", "photo"] as const;
export type KycDocumentType = (typeof KYC_DOCUMENT_TYPES)[number];

export const KYC_PERSONS = ["buyer", "co_applicant"] as const;
export type KycPerson = (typeof KYC_PERSONS)[number];

/** A co applicant's or nominee's relation to the buyer (the database's `Relation` enum). */
export const RELATIONS = ["spouse", "father", "mother", "son", "daughter", "brother", "sister", "other"] as const;
export type Relation = (typeof RELATIONS)[number];

/** A booking has at most this many live nominees (AC-13). */
export const NOMINEES_MAX = 4;
export const PERSON_NAME_MAX_LENGTH = 120;

/** The date someone turns 18, as `YYYY-MM-DD` (a 29 February birthday turns 18 on 1 March in other years). */
function eighteenthBirthdayKey(dateOfBirth: string) {
  return `${Number(dateOfBirth.slice(0, 4)) + 18}${dateOfBirth.slice(4)}`;
}

/** True when a nominee born on `dateOfBirth` is under 18 on `today` (India dates), so they need a guardian (AC-13). */
export function isMinorOn(dateOfBirth: string, today: string) {
  return eighteenthBirthdayKey(dateOfBirth) > today;
}

/** Whole years from `dateOfBirth` to `today` (India dates), for a nominee's age on screen. */
export function ageOn(dateOfBirth: string, today: string) {
  const years = Number(today.slice(0, 4)) - Number(dateOfBirth.slice(0, 4));
  return today.slice(4) < dateOfBirth.slice(4) ? years - 1 : years;
}

/** One nominee as a save checks them; dates are `YYYY-MM-DD`. */
export type NomineeDraft = { dateOfBirth: string; sharePercent: number; guardianName?: string | null };

/** What stops a nominee list from saving, first problem first (AC-13), or null. */
export type NomineeProblem =
  | { kind: "future_birth"; index: number }
  | { kind: "guardian_required"; index: number }
  | { kind: "shares_not_100"; total: number };

/**
 * Checks a booking's nominee list (AC-13): no date of birth after today, a guardian for every nominee under 18 on the
 * day it is saved, and whole percent shares adding up to exactly 100 when there are any. The server and the Nominees
 * sheet run the same check; `booking_nominee_totals` stays the backstop at commit.
 */
export function nomineeProblem(nominees: readonly NomineeDraft[], today: string): NomineeProblem | null {
  const future = nominees.findIndex((nominee) => nominee.dateOfBirth > today);
  if (future >= 0) return { kind: "future_birth", index: future };
  const unguarded = nominees.findIndex(
    (nominee) => isMinorOn(nominee.dateOfBirth, today) && !nominee.guardianName?.trim(),
  );
  if (unguarded >= 0) return { kind: "guardian_required", index: unguarded };
  const total = nominees.reduce((sum, nominee) => sum + nominee.sharePercent, 0);
  if (nominees.length > 0 && total !== 100) return { kind: "shares_not_100", total };
  return null;
}

/** What a person's KYC still needs, in the order the screen lists it (AC-10). */
export const MISSING_ITEMS = [
  "address",
  "aadhaar",
  "aadhaar_front",
  "aadhaar_back",
  "pan_or_form60",
  "pan_photo",
  "form60_photo",
  "photo",
  "consent",
] as const;
export type MissingItem = (typeof MISSING_ITEMS)[number];

export const KYC_STATUSES = ["incomplete", "complete", "verified"] as const;
export type KycStatus = (typeof KYC_STATUSES)[number];

export const OCCUPATION_MAX_LENGTH = 100;
export const ADDRESS_MAX_LENGTH = 500;

/** 12 digits, the first 2 to 9 (AC-1); the check digit is tested separately. */
export const AADHAAR_PATTERN = /^[2-9][0-9]{11}$/;
/** 5 letters, 4 digits, 1 letter, upper case (AC-1). */
export const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

// Verhoeff's dihedral group tables: multiplication, position permutation, and inverse.
const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
] as const;
const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
] as const;
const VERHOEFF_INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9] as const;

function verhoeffFold(digits: string, offset: number) {
  let check = 0;
  const reversed = [...digits].reverse();
  for (const [index, char] of reversed.entries()) {
    check = VERHOEFF_D[check]![VERHOEFF_P[(index + offset) % 8]![Number(char)]!]!;
  }
  return check;
}

/** True when the last digit of `digits` is the Verhoeff check digit of the rest (Aadhaar's check, AC-1). */
export function verhoeffValid(digits: string) {
  return /^[0-9]+$/.test(digits) && verhoeffFold(digits, 0) === 0;
}

/** The Verhoeff check digit for `digits`; the seed and tests make valid looking numbers with it. */
export function verhoeffCheckDigit(digits: string) {
  return String(VERHOEFF_INV[verhoeffFold(digits, 1)]);
}

/** An Aadhaar as typed, with the spaces people put between the groups removed. */
export function normalizeAadhaar(value: string) {
  return value.replace(/\s+/g, "");
}

/** True for 12 digits, the first 2 to 9, with a valid Verhoeff check digit (AC-1). */
export function isValidAadhaar(value: string) {
  const digits = normalizeAadhaar(value);
  return AADHAAR_PATTERN.test(digits) && verhoeffValid(digits);
}

/** A PAN as typed, trimmed and upper cased, the way it is stored and fingerprinted. */
export function normalizePan(value: string) {
  return value.trim().toUpperCase();
}

export function isValidPan(value: string) {
  return PAN_PATTERN.test(normalizePan(value));
}

/** The last 4 characters kept for the masked display: Aadhaar digits, or PAN's 3 digits and final letter. */
export function lastFourOf(normalized: string) {
  return normalized.slice(-4);
}

/** `XXXX XXXX 1234`: the only form an Aadhaar takes on any screen or API answer (AC-1, the Aadhaar Act). */
export function maskAadhaar(last4: string) {
  return `XXXX XXXX ${last4}`;
}

/** `XXXXXX234F`: the only form a PAN takes on any screen or API answer (AC-1). */
export function maskPan(last4: string) {
  return `XXXXXX${last4}`;
}

/**
 * Whether a photo slot takes an upload (AC-5): the Aadhaar and person slots always, the PAN slot once a PAN is saved,
 * and the Form 60 slot once Form 60 is chosen.
 */
export function slotOpen(type: KycDocumentType, record: { hasPan: boolean; noPanForm60: boolean }) {
  if (type === "pan") return record.hasPan;
  if (type === "form60") return record.noPanForm60;
  return true;
}

/** The photo slots a person's sheet shows, in order: the PAN or Form 60 slot only once its choice is saved (AC-5). */
export function slotsOf(record: { hasPan: boolean; noPanForm60: boolean }): KycDocumentType[] {
  return KYC_DOCUMENT_TYPES.filter((type) => slotOpen(type, record));
}

/** The largest KYC file the server takes (AC-5), before encryption. */
export const KYC_FILE_MAX_BYTES = 10 * 1024 * 1024;

/** The longest side the browser shrinks a KYC photo to before upload, and its JPEG quality (AC-5). */
export const KYC_IMAGE_MAX_SIDE = 2000;
export const KYC_IMAGE_QUALITY = 0.85;

/** The facts a person's completeness reads (AC-10); every one comes from their record, documents, consent, or address. */
export type PersonKycFacts = {
  hasAddress: boolean;
  hasAadhaar: boolean;
  hasPan: boolean;
  noPanForm60: boolean;
  documents: ReadonlySet<KycDocumentType>;
  hasActiveConsent: boolean;
  verified: boolean;
};

/**
 * A person's KYC status and what is missing (AC-10, AC-11): complete with an address, an Aadhaar and both its photos,
 * a PAN with its photo or Form 60 with its photo, a photo of the person, and an active consent; verified only when
 * also stamped. Never stored: computed on every read.
 */
export function personKycStatus(facts: PersonKycFacts): { status: KycStatus; missing: MissingItem[] } {
  const missing: MissingItem[] = [];
  if (!facts.hasAddress) missing.push("address");
  if (!facts.hasAadhaar) missing.push("aadhaar");
  if (!facts.documents.has("aadhaar_front")) missing.push("aadhaar_front");
  if (!facts.documents.has("aadhaar_back")) missing.push("aadhaar_back");
  if (facts.hasPan) {
    if (!facts.documents.has("pan")) missing.push("pan_photo");
  } else if (facts.noPanForm60) {
    if (!facts.documents.has("form60")) missing.push("form60_photo");
  } else {
    missing.push("pan_or_form60");
  }
  if (!facts.documents.has("photo")) missing.push("photo");
  if (!facts.hasActiveConsent) missing.push("consent");
  const status: KycStatus = missing.length > 0 ? "incomplete" : facts.verified ? "verified" : "complete";
  return { status, missing };
}

const STATUS_RANK: Record<KycStatus, number> = { incomplete: 0, complete: 1, verified: 2 };

/**
 * A booking's KYC (AC-10, AC-11): the lowest of its buyer's and its live co applicant's states. A buyer with no record
 * yet is incomplete; `coApplicant` is undefined when the booking has no live co applicant.
 */
export function bookingKycStatus(buyer: KycStatus | null, coApplicant?: KycStatus | null): KycStatus {
  const states = [buyer ?? "incomplete", ...(coApplicant === undefined ? [] : [coApplicant ?? "incomplete"])];
  return states.reduce((lowest, next) => (STATUS_RANK[next] < STATUS_RANK[lowest] ? next : lowest));
}
