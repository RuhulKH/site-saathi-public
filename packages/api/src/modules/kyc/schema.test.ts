import { describe, expect, it } from "vitest";

import { recordConsentInput, recordWithdrawalInput, savePersonInput } from "./schema";

// Spec 0018, AC-11: a staff KYC call names exactly one subject, a booking or a launch registration, and a
// registration has only its buyer.

const BOOKING_ID = "01a17293-46c8-7292-99f1-495712c0b001";
const REGISTRATION_ID = "01a17293-46c8-7292-99f1-495712c0a101";

const SUBJECTS = {
  "a booking's buyer": { bookingId: BOOKING_ID, person: "buyer" },
  "a booking's co applicant": { bookingId: BOOKING_ID, person: "co_applicant" },
  "a registration's buyer": { registrationId: REGISTRATION_ID, person: "buyer" },
};

const REFUSED = {
  "a registration's co applicant": { registrationId: REGISTRATION_ID, person: "co_applicant" },
  "both a booking and a registration": { bookingId: BOOKING_ID, registrationId: REGISTRATION_ID, person: "buyer" },
  "neither a booking nor a registration": { person: "buyer" },
};

const CALLS = {
  savePersonInput: { schema: savePersonInput, rest: { expectedVersion: null } },
  recordConsentInput: { schema: recordConsentInput, rest: { noticeVersion: "1", agreed: true } },
  recordWithdrawalInput: { schema: recordWithdrawalInput, rest: { receivedOn: "2026-12-01" } },
};

describe.each(Object.entries(CALLS))("%s", (_, { schema, rest }) => {
  it.each(Object.entries(SUBJECTS))("takes %s", (__, subject) => {
    expect(schema.safeParse({ ...subject, ...rest }).success).toBe(true);
  });

  it.each(Object.entries(REFUSED))("refuses %s", (__, subject) => {
    const parsed = schema.safeParse({ ...subject, ...rest });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join("."))).toContain("registrationId");
  });
});
