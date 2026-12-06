import { describe, expect, it } from "vitest";

import {
  cancelLaunchInput,
  feePerSelectionSchema,
  launchSlugInput,
  launchValuesInput,
  listRegistrationsInput,
  recordFeeInput,
  registerOnlineInput,
  saveLaunchInput,
} from "./schema";

// Spec 0018: the input rules every launch and registration call checks before it reaches the database.

const LAUNCH_ID = "01a17293-46c8-7292-99f1-495712c0a001";
const REGISTRATION_ID = "01a17293-46c8-7292-99f1-495712c0a101";
const CLIENT_REF = "01a17293-46c8-7292-99f1-495712c0a201";

const accepts = (schema: { safeParse: (input: unknown) => { success: boolean } }, input: unknown) =>
  schema.safeParse(input).success;

describe("feePerSelectionSchema (AC-1)", () => {
  it("takes whole rupees from ₹1 to ₹1,00,000", () => {
    expect(accepts(feePerSelectionSchema, 100n)).toBe(true);
    expect(accepts(feePerSelectionSchema, 10_000_000n)).toBe(true);
  });

  it("refuses less than ₹1, more than ₹1,00,000, and part rupees", () => {
    expect(accepts(feePerSelectionSchema, 0n)).toBe(false);
    expect(accepts(feePerSelectionSchema, 99n)).toBe(false);
    expect(accepts(feePerSelectionSchema, 10_000_100n)).toBe(false);
    expect(accepts(feePerSelectionSchema, 10_050n)).toBe(false);
  });
});

describe("launchValuesInput (AC-1)", () => {
  it("lets a draft leave the times, the fee, and the office mobile unset, and saves a blank venue as none", () => {
    expect(launchValuesInput.parse({ maxSelections: 5, venueName: "   ", venueAddress: "" })).toEqual({
      startsAt: null,
      onlineClosesAt: null,
      cashDeadlineAt: null,
      feePerSelectionPaise: null,
      maxSelections: 5,
      venueName: null,
      venueAddress: null,
      officeMobile: null,
    });
  });

  it("keeps the most selections one customer may buy between 1 and 20", () => {
    expect(accepts(launchValuesInput, { maxSelections: 1 })).toBe(true);
    expect(accepts(launchValuesInput, { maxSelections: 20 })).toBe(true);
    expect(accepts(launchValuesInput, { maxSelections: 0 })).toBe(false);
    expect(accepts(launchValuesInput, { maxSelections: 21 })).toBe(false);
    expect(accepts(launchValuesInput, { maxSelections: 2.5 })).toBe(false);
  });

  it("takes a 10 digit Indian mobile for the office, and nothing else", () => {
    expect(accepts(launchValuesInput, { maxSelections: 5, officeMobile: "9876500000" })).toBe(true);
    expect(accepts(launchValuesInput, { maxSelections: 5, officeMobile: "987650000" })).toBe(false);
    expect(accepts(launchValuesInput, { maxSelections: 5, officeMobile: "98765000001" })).toBe(false);
    expect(accepts(launchValuesInput, { maxSelections: 5, officeMobile: "5876500000" })).toBe(false);
    expect(accepts(launchValuesInput, { maxSelections: 5, officeMobile: "+919876500000" })).toBe(false);
  });

  it("refuses a venue name past 120 characters", () => {
    expect(accepts(launchValuesInput, { maxSelections: 5, venueName: "a".repeat(120) })).toBe(true);
    expect(accepts(launchValuesInput, { maxSelections: 5, venueName: "a".repeat(121) })).toBe(false);
  });
});

describe("saveLaunchInput (AC-1, AC-3)", () => {
  it("saves a new draft with no version, and a saved launch only at the version the screen read", () => {
    const values = { maxSelections: 5 };
    expect(accepts(saveLaunchInput, { launchId: null, expectedVersion: null, values })).toBe(true);
    expect(accepts(saveLaunchInput, { launchId: LAUNCH_ID, expectedVersion: 2, values })).toBe(true);
    expect(accepts(saveLaunchInput, { launchId: null, expectedVersion: 2, values })).toBe(false);
    expect(accepts(saveLaunchInput, { launchId: LAUNCH_ID, expectedVersion: null, values })).toBe(false);
  });
});

describe("cancelLaunchInput (AC-4)", () => {
  const cancel = (reason: string) => ({ launchId: LAUNCH_ID, expectedVersion: 3, reason });

  it("needs a reason of 1 to 500 characters, trimmed", () => {
    expect(cancelLaunchInput.parse(cancel("  Postponed to next month  ")).reason).toBe("Postponed to next month");
    expect(accepts(cancelLaunchInput, cancel("a".repeat(500)))).toBe(true);
  });

  it("refuses a blank reason or one past 500 characters", () => {
    expect(accepts(cancelLaunchInput, cancel(""))).toBe(false);
    expect(accepts(cancelLaunchInput, cancel("   "))).toBe(false);
    expect(accepts(cancelLaunchInput, cancel("a".repeat(501)))).toBe(false);
  });
});

describe("recordFeeInput (AC-12)", () => {
  const fee = (overrides: Record<string, unknown> = {}) => ({
    registrationId: REGISTRATION_ID,
    selections: 3,
    expectedFeePerSelectionPaise: 10_000n,
    clientRef: CLIENT_REF,
    ...overrides,
  });

  it("takes 1 to 20 selections at the fee the screen showed, with a clientRef", () => {
    expect(accepts(recordFeeInput, fee())).toBe(true);
    expect(accepts(recordFeeInput, fee({ selections: 20 }))).toBe(true);
  });

  it("refuses no selections, more than 20, a part rupee fee, and a missing or malformed clientRef", () => {
    expect(accepts(recordFeeInput, fee({ selections: 0 }))).toBe(false);
    expect(accepts(recordFeeInput, fee({ selections: 21 }))).toBe(false);
    expect(accepts(recordFeeInput, fee({ expectedFeePerSelectionPaise: 10_050n }))).toBe(false);
    expect(accepts(recordFeeInput, fee({ clientRef: undefined }))).toBe(false);
    expect(accepts(recordFeeInput, fee({ clientRef: "resend-1" }))).toBe(false);
  });
});

describe("launchSlugInput and registerOnlineInput (AC-7, AC-18)", () => {
  it("takes a site slug and refuses a malformed one, so the page never calls the API for it", () => {
    expect(accepts(launchSlugInput, { slug: "aladdin-park" })).toBe(true);
    for (const slug of ["Aladdin-Park", "aladdin--park", "-aladdin", "aladdin park", "../admin", "", "a".repeat(141)]) {
      expect(accepts(launchSlugInput, { slug }), slug).toBe(false);
    }
  });

  it("needs a name and a 10 digit Indian mobile to register online", () => {
    const form = (name: string, mobile: string) => ({ slug: "aladdin-park", name, mobile });
    expect(registerOnlineInput.parse(form("  Neha Joshi ", "9123400011")).name).toBe("Neha Joshi");
    expect(accepts(registerOnlineInput, form("   ", "9123400011"))).toBe(false);
    expect(accepts(registerOnlineInput, form("Neha", "912340001"))).toBe(false);
    expect(accepts(registerOnlineInput, form("Neha", "0123400011"))).toBe(false);
  });
});

describe("listRegistrationsInput (AC-15)", () => {
  it("pages 50 at a time unless asked, never more than 100", () => {
    expect(listRegistrationsInput.parse({ launchId: LAUNCH_ID }).limit).toBe(50);
    expect(accepts(listRegistrationsInput, { launchId: LAUNCH_ID, limit: 100 })).toBe(true);
    expect(accepts(listRegistrationsInput, { launchId: LAUNCH_ID, limit: 101 })).toBe(false);
    expect(accepts(listRegistrationsInput, { launchId: LAUNCH_ID, limit: 0 })).toBe(false);
  });
});
