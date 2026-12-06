import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor, denied, sessionFor } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { TEST_KYC_KEYS } from "../../test/kyc-keys";
import { memoryFileStore } from "../../test/memory-file-store";
import { createKycFiles } from "./files";
import { KYC_NOTICE_VERSION } from "./notice";
import { verhoeffCheckDigit, type KycDocumentType } from "./rules";

// Spec 0017, milestone 3: the builder's privacy contact, the consent notice, consent and withdrawal, the completeness
// every booking viewer sees, and the verified stamp. Against real Postgres, as the app login.
const app = createTestClient({ poolMax: 8 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

const AADHAAR = `23456789012${verhoeffCheckDigit("23456789012")}`;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 1, 2, 3, 4, 5, 6, 7, 8]);
const CONTACT = { name: "Priya Shah", mobile: "9812345678", email: "privacy@builder.example" };

let w: BookingWorld;
let booking: { id: string; customerId: string };
let kycFiles: ReturnType<typeof createKycFiles>;

const as = (userId: string) => callerFor(resolver, userId).caller;

async function bookFor(plot: number, mobile: string, name: string) {
  const booked = await as(w.staffA).bookings.create({
    siteId: w.siteA,
    clientRef: randomUUID(),
    source: { kind: "direct", plotId: w.plots[plot]!.id, buyer: { mobile, name } },
    expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
    plan: w.planA,
    amountPaise: 100_000n,
  });
  if (booked.outcome !== "booked") throw new Error(`expected booked, got ${booked.outcome}`);
  return fixtures.booking.findUniqueOrThrow({
    where: { id: booked.booking.id },
    select: { id: true, customerId: true },
  });
}

beforeEach(async () => {
  kycFiles = createKycFiles({ db: app, store: memoryFileStore().store, keys: TEST_KYC_KEYS });
  w = await createBookingWorld(fixtures);
  booking = await bookFor(0, "9123400001", "Kiran Rao");
});

const on = <T extends object>(input: T) => ({
  siteId: w.siteA,
  bookingId: booking.id,
  person: "buyer" as const,
  ...input,
});

const setContact = () => as(w.admin1).builder.setPrivacyContact({ tenantId: w.t1, ...CONTACT });
const consent = (userId = w.staffA) =>
  as(userId).kyc.recordConsent(on({ noticeVersion: KYC_NOTICE_VERSION, agreed: true as const }));

async function upload(type: KycDocumentType) {
  const access = await resolver.site(sessionFor(w.staffA), w.siteA, "customer.edit_kyc");
  return kycFiles.upload({
    resolver,
    access,
    requestId: "request-upload",
    target: { kind: "booking", bookingId: booking.id, person: "buyer" },
    type,
    bytes: JPEG,
  });
}

const versionOf = async () =>
  (
    await fixtures.$queryRaw<{ version: number; verified: boolean }[]>`
      SELECT version, verified_at IS NOT NULL AS verified FROM kyc_record WHERE customer_id = ${booking.customerId}::uuid`
  )[0];

/** Everything AC-10 asks for: the address, Aadhaar and its photos, a PAN and its photo, a photo, and consent. */
async function completeBuyer() {
  await setContact();
  const saved = await as(w.staffA).kyc.savePerson(
    on({ expectedVersion: null, address: "12 MG Road", aadhaar: AADHAAR, pan: { number: "ABCDE1234F" } }),
  );
  if (saved.outcome !== "saved") throw new Error(saved.outcome);
  for (const type of ["aadhaar_front", "aadhaar_back", "pan", "photo"] as const) {
    const result = await upload(type);
    if (result.outcome !== "uploaded") throw new Error(`${type}: ${result.outcome}`);
  }
  const consented = await consent();
  if (consented.outcome !== "consent_recorded") throw new Error(consented.outcome);
  return consented.kyc;
}

describe("the builder's privacy contact and the notice (AC-8, AC-9)", () => {
  it("is set and read by builder admins only, and fills the consent notice", async () => {
    expect(await as(w.admin1).builder.privacyContact({ tenantId: w.t1 })).toBeNull();
    expect(await as(w.staffA).kyc.notice({ siteId: w.siteA })).toMatchObject({ version: "1", contact: null });
    expect(await setContact()).toEqual({ outcome: "saved" });
    expect(await as(w.admin1).builder.privacyContact({ tenantId: w.t1 })).toEqual(CONTACT);
    expect(await as(w.superAdmin).builder.privacyContact({ tenantId: w.t1 })).toEqual(CONTACT);
    const notice = await as(w.staffA).kyc.notice({ siteId: w.siteA });
    expect(notice).toEqual({ version: "1", builderName: expect.any(String), contact: CONTACT });

    for (const userId of [w.staffA, w.multi, w.owner, w.accountant, w.customer1.userId]) {
      await denied(as(userId).builder.privacyContact({ tenantId: w.t1 }), "FORBIDDEN", "no_role_on_tenant");
    }
    await denied(
      as(w.admin2).builder.setPrivacyContact({ tenantId: w.t1, ...CONTACT }),
      "FORBIDDEN",
      "no_role_on_tenant",
    );
  });

  it("refuses a malformed mobile or email", async () => {
    await denied(
      as(w.admin1).builder.setPrivacyContact({ tenantId: w.t1, ...CONTACT, mobile: "12345" }),
      "BAD_REQUEST",
    );
    await denied(as(w.admin1).builder.setPrivacyContact({ tenantId: w.t1, ...CONTACT, email: "no-at" }), "BAD_REQUEST");
  });
});

describe("kyc.recordConsent (AC-8, AC-14)", () => {
  it("refuses consent while the builder has no privacy contact, writing nothing", async () => {
    expect(await consent()).toEqual({ outcome: "privacy_contact_missing" });
    expect(await versionOf()).toBeUndefined();
  });

  it("records staff attested consent as the first thing, creating the record, and bumps the version", async () => {
    await setContact();
    const result = await consent();
    expect(result).toMatchObject({
      outcome: "consent_recorded",
      kyc: {
        version: 1,
        consent: { noticeVersion: "1", method: "staff_attested", capturedBy: { id: w.staffA } },
      },
    });
    const rows = await fixtures.kycConsent.findMany({ where: { tenantId: w.t1 } });
    expect(rows).toEqual([
      expect.objectContaining({ method: "staff_attested", capturedBy: w.staffA, withdrawnAt: null }),
    ]);
    expect(await consent(w.admin1)).toEqual({ outcome: "already_consented" });
    expect((await versionOf())?.version).toBe(1);
  });

  it("answers notice_outdated for another notice version, and no_co_applicant for a missing co applicant", async () => {
    await setContact();
    expect(await as(w.staffA).kyc.recordConsent(on({ noticeVersion: "2", agreed: true as const }))).toEqual({
      outcome: "notice_outdated",
    });
    expect(
      await as(w.staffA).kyc.recordConsent(
        on({ person: "co_applicant", noticeVersion: KYC_NOTICE_VERSION, agreed: true as const }),
      ),
    ).toEqual({ outcome: "no_co_applicant" });
  });
});

describe("kyc.recordWithdrawal (AC-8, AC-11)", () => {
  it("records the withdrawal once, keeps the data, clears the stamp, and makes the KYC incomplete", async () => {
    const complete = await completeBuyer();
    expect(complete.status).toBe("complete");
    const verified = await as(w.staffA).kyc.verify(on({ expectedVersion: complete.version! }));
    expect(verified).toMatchObject({ outcome: "verified", kyc: { status: "verified" } });

    const withdrawn = await as(w.staffA).kyc.recordWithdrawal(on({ receivedOn: "2026-01-05" }));
    expect(withdrawn).toMatchObject({
      outcome: "withdrawal_recorded",
      kyc: {
        consent: null,
        lastWithdrawal: { receivedOn: "2026-01-05", recordedAt: expect.any(Date) },
        verified: null,
        status: "incomplete",
        missing: ["consent"],
        aadhaar: { masked: expect.any(String) },
      },
    });
    expect(await as(w.staffA).kyc.recordWithdrawal(on({ receivedOn: "2026-01-06" }))).toEqual({
      outcome: "no_active_consent",
    });
  });

  it("refuses a received date after today", async () => {
    await setContact();
    await consent();
    await denied(as(w.staffA).kyc.recordWithdrawal(on({ receivedOn: "2999-01-01" })), "BAD_REQUEST");
  });

  it("answers no_active_consent for a buyer with no KYC", async () => {
    expect(await as(w.staffA).kyc.recordWithdrawal(on({ receivedOn: "2026-01-05" }))).toEqual({
      outcome: "no_active_consent",
    });
  });
});

describe("kyc.verify (AC-11, AC-14)", () => {
  it("lists what is missing instead of stamping an incomplete KYC", async () => {
    expect(await as(w.staffA).kyc.verify(on({ expectedVersion: 0 }))).toEqual({
      outcome: "not_complete",
      missing: ["address", "aadhaar", "aadhaar_front", "aadhaar_back", "pan_or_form60", "photo", "consent"],
    });
    await setContact();
    await consent();
    const result = await as(w.staffA).kyc.verify(on({ expectedVersion: 1 }));
    expect(result).toMatchObject({ outcome: "not_complete", missing: expect.arrayContaining(["aadhaar"]) });
  });

  it("stamps a complete KYC with who and when, and refuses an old version", async () => {
    const complete = await completeBuyer();
    expect(await as(w.staffA).kyc.verify(on({ expectedVersion: complete.version! - 1 }))).toEqual({ outcome: "stale" });
    const verified = await as(w.admin1).kyc.verify(on({ expectedVersion: complete.version! }));
    expect(verified).toMatchObject({
      outcome: "verified",
      kyc: { verified: { by: { id: w.admin1 }, at: expect.any(Date) } },
    });
  });

  it("never ends verified when an upload races the stamp: one side clears it or answers stale", async () => {
    const complete = await completeBuyer();
    const [stamp, uploaded] = await Promise.all([
      as(w.staffA).kyc.verify(on({ expectedVersion: complete.version! })),
      upload("photo"),
    ]);
    expect(uploaded.outcome).toBe("uploaded");
    expect(["verified", "stale"]).toContain(stamp.outcome);
    expect((await versionOf())?.verified).toBe(false);
  });

  it("is refused to brokers, land owners, accountants, and customers", async () => {
    for (const userId of [w.multi, w.owner, w.accountant, w.customer1.userId]) {
      await denied(as(userId).kyc.verify(on({ expectedVersion: 0 })), "FORBIDDEN", "no_permission");
    }
  });
});

describe("the booking's KYC status for every viewer (AC-10)", () => {
  it("gives the status alone to land owners and accountants, and to the buyer on their own booking", async () => {
    const detailFor = (userId: string, bookingId = booking.id) =>
      as(userId).bookings.detail({ siteId: w.siteA, bookingId });
    for (const userId of [w.admin1, w.staffA, w.owner, w.accountant]) {
      expect((await detailFor(userId)).kycStatus, userId).toBe("incomplete");
    }
    await completeBuyer();
    expect((await detailFor(w.owner)).kycStatus).toBe("complete");

    const theirs = await bookFor(1, "9876543210", "Asha Patel");
    expect((await detailFor(w.customer1.userId, theirs.id)).kycStatus).toBe("incomplete");
  });

  it("keeps booking possible with no KYC at all", async () => {
    const another = await bookFor(2, "9123400003", "No KYC Buyer");
    expect(another.id).toEqual(expect.any(String));
  });
});
