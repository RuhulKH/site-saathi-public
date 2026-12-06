import { describe, expect, it } from "vitest";

import {
  bookingKycStatus,
  isMinorOn,
  isValidAadhaar,
  isValidPan,
  lastFourOf,
  maskAadhaar,
  maskPan,
  normalizeAadhaar,
  normalizePan,
  nomineeProblem,
  personKycStatus,
  verhoeffCheckDigit,
  verhoeffValid,
  type KycDocumentType,
  type PersonKycFacts,
} from "./rules";

/** A made up Aadhaar that passes the format and check digit, from 11 leading digits. */
const aadhaarFrom = (eleven: string) => `${eleven}${verhoeffCheckDigit(eleven)}`;

describe("Verhoeff (AC-1)", () => {
  it("matches the published example and catches a changed or swapped digit", () => {
    expect(verhoeffCheckDigit("236")).toBe("3");
    expect(verhoeffValid("2363")).toBe(true);
    expect(verhoeffValid("2364")).toBe(false);
    const valid = aadhaarFrom("23456789012");
    expect(verhoeffValid(valid)).toBe(true);
    const swapped = `${valid.slice(0, 3)}${valid[4]}${valid[3]}${valid.slice(5)}`;
    expect(verhoeffValid(swapped)).toBe(false);
  });
});

describe("Aadhaar and PAN formats (AC-1)", () => {
  it("accepts 12 digits starting 2 to 9 with a valid check digit, spaces allowed", () => {
    const valid = aadhaarFrom("98765432101");
    expect(isValidAadhaar(valid)).toBe(true);
    expect(isValidAadhaar(`${valid.slice(0, 4)} ${valid.slice(4, 8)} ${valid.slice(8)}`)).toBe(true);
    expect(normalizeAadhaar(" 2345 6789 0124 ")).toBe("234567890124");
  });

  it("refuses a first digit of 0 or 1, the wrong length, letters, or a bad check digit", () => {
    expect(isValidAadhaar(aadhaarFrom("13456789012"))).toBe(false);
    expect(isValidAadhaar(aadhaarFrom("03456789012"))).toBe(false);
    expect(isValidAadhaar(aadhaarFrom("2345678901"))).toBe(false);
    expect(isValidAadhaar("23456789012A")).toBe(false);
    const valid = aadhaarFrom("23456789012");
    const wrongCheck = `${valid.slice(0, 11)}${(Number(valid[11]) + 1) % 10}`;
    expect(isValidAadhaar(wrongCheck)).toBe(false);
  });

  it("accepts 5 letters, 4 digits, and a letter, upper casing what was typed", () => {
    expect(isValidPan("abcde1234f")).toBe(true);
    expect(normalizePan(" abcde1234f ")).toBe("ABCDE1234F");
    for (const bad of ["ABCD1234F", "ABCDE12345", "ABCDE1234", "1BCDE1234F", "ABCDE-1234F"]) {
      expect(isValidPan(bad), bad).toBe(false);
    }
  });

  it("masks every number the same way on every screen", () => {
    expect(maskAadhaar(lastFourOf("234567890124"))).toBe("XXXX XXXX 0124");
    expect(maskPan(lastFourOf("ABCDE1234F"))).toBe("XXXXXX234F");
  });
});

const ALL_DOCUMENTS: KycDocumentType[] = ["aadhaar_front", "aadhaar_back", "pan", "photo"];

function facts(overrides: Partial<PersonKycFacts> = {}): PersonKycFacts {
  return {
    hasAddress: true,
    hasAadhaar: true,
    hasPan: true,
    noPanForm60: false,
    documents: new Set(ALL_DOCUMENTS),
    hasActiveConsent: true,
    verified: false,
    ...overrides,
  };
}

describe("personKycStatus (AC-10, AC-11)", () => {
  it("is complete with every item, and verified only when also stamped", () => {
    expect(personKycStatus(facts())).toEqual({ status: "complete", missing: [] });
    expect(personKycStatus(facts({ verified: true }))).toEqual({ status: "verified", missing: [] });
  });

  it("lists every missing item in order, and a stamp never hides one", () => {
    const empty = facts({
      hasAddress: false,
      hasAadhaar: false,
      hasPan: false,
      documents: new Set(),
      hasActiveConsent: false,
      verified: true,
    });
    expect(personKycStatus(empty)).toEqual({
      status: "incomplete",
      missing: ["address", "aadhaar", "aadhaar_front", "aadhaar_back", "pan_or_form60", "photo", "consent"],
    });
  });

  it("asks for the PAN photo with a PAN, and the Form 60 photo with Form 60", () => {
    expect(personKycStatus(facts({ documents: new Set(["aadhaar_front", "aadhaar_back", "photo"]) })).missing).toEqual([
      "pan_photo",
    ]);
    const form60 = facts({
      hasPan: false,
      noPanForm60: true,
      documents: new Set(["aadhaar_front", "aadhaar_back", "photo"]),
    });
    expect(personKycStatus(form60).missing).toEqual(["form60_photo"]);
    expect(
      personKycStatus({ ...form60, documents: new Set(["aadhaar_front", "aadhaar_back", "photo", "form60"]) }),
    ).toEqual({ status: "complete", missing: [] });
  });

  it("is incomplete again after a consent withdrawal", () => {
    expect(personKycStatus(facts({ hasActiveConsent: false }))).toEqual({ status: "incomplete", missing: ["consent"] });
  });
});

describe("bookingKycStatus (AC-10, AC-11)", () => {
  it("is the lowest of the buyer's and the live co applicant's states", () => {
    expect(bookingKycStatus("verified")).toBe("verified");
    expect(bookingKycStatus("verified", "complete")).toBe("complete");
    expect(bookingKycStatus("complete", "incomplete")).toBe("incomplete");
    expect(bookingKycStatus("verified", "verified")).toBe("verified");
  });

  it("treats a buyer or co applicant with no KYC yet as incomplete", () => {
    expect(bookingKycStatus(null)).toBe("incomplete");
    expect(bookingKycStatus("verified", null)).toBe("incomplete");
  });
});

describe("nominees (AC-13)", () => {
  it("counts someone as under 18 until their 18th birthday, a 29 February birthday until 1 March", () => {
    expect(isMinorOn("2008-12-02", "2026-12-01")).toBe(true);
    expect(isMinorOn("2008-12-01", "2026-12-01")).toBe(false);
    expect(isMinorOn("2008-02-29", "2026-02-28")).toBe(true);
    expect(isMinorOn("2008-02-29", "2026-03-01")).toBe(false);
  });

  it("finds a future birth date first, then a minor with no guardian, then shares not adding up to 100", () => {
    const adult = { dateOfBirth: "1990-01-01", sharePercent: 50 };
    const minor = { dateOfBirth: "2015-06-01", sharePercent: 50 };
    expect(nomineeProblem([adult, { ...minor, dateOfBirth: "2027-01-01" }], "2026-12-01")).toEqual({
      kind: "future_birth",
      index: 1,
    });
    expect(nomineeProblem([adult, minor], "2026-12-01")).toEqual({ kind: "guardian_required", index: 1 });
    expect(nomineeProblem([adult, { ...minor, guardianName: "  " }], "2026-12-01")).toEqual({
      kind: "guardian_required",
      index: 1,
    });
    expect(nomineeProblem([adult, { ...minor, guardianName: "Kiran", sharePercent: 40 }], "2026-12-01")).toEqual({
      kind: "shares_not_100",
      total: 90,
    });
    expect(nomineeProblem([adult, { ...minor, guardianName: "Kiran" }], "2026-12-01")).toBeNull();
    expect(nomineeProblem([], "2026-12-01")).toBeNull();
  });
});
