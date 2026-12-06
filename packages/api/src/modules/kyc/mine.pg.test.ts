import { randomUUID } from "node:crypto";

import { createScopedClient } from "@site-saathi/db";
import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { fingerprint } from "../../lib/crypto";
import { callerFor, denied, loggedText, sessionFor, type LogCall } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { TEST_KYC_KEYS } from "../../test/kyc-keys";
import { memoryFileStore } from "../../test/memory-file-store";
import { memoryLive } from "../../test/memory-live";
import { createKycFiles } from "./files";
import { verhoeffCheckDigit } from "./rules";

// Spec 0017, milestone 5: a customer's own KYC (kyc.mine, kyc.saveMine, kyc.consentMine, the self upload), the own
// rules on every KYC model, the hourly limit, and a scan of every log line for numbers and names. Against real
// Postgres, as the app login.
const app = createTestClient({ poolMax: 8 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

const AADHAAR = `23456789012${verhoeffCheckDigit("23456789012")}`;
const AADHAAR_2 = `34567890123${verhoeffCheckDigit("34567890123")}`;
const PAN = "ABCDE1234F";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 9, 9, 9, 9, 9, 9]);
const CONTACT = { name: "Priya Shah", mobile: "9812345678", email: "privacy@builder.example" };

let w: BookingWorld;
/** customer1 (Asha Patel, 9876543210) booked plot 1, so they are a customer of site A with a buyer row. */
let theirs: { id: string; customerId: string };
let live: ReturnType<typeof memoryLive>;
/** Every caller's log, kept by reference: each fills after it is created. */
const logs: LogCall[][] = [];

const as = (userId: string) => {
  const caller = callerFor(resolver, userId, live.live);
  logs.push(caller.calls);
  return { caller: caller.caller, calls: caller.calls };
};

async function bookFor(plot: number, mobile: string, name: string) {
  const booked = await as(w.staffA).caller.bookings.create({
    siteId: w.siteA,
    clientRef: randomUUID(),
    source: { kind: "direct", plotId: w.plots[plot]!.id, buyer: { mobile, name } },
    expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
    plan: w.planA,
    amountPaise: 100_000n,
  });
  if (booked.outcome !== "booked") throw new Error(booked.outcome);
  return fixtures.booking.findUniqueOrThrow({
    where: { id: booked.booking.id },
    select: { id: true, customerId: true },
  });
}

beforeEach(async () => {
  live = memoryLive();
  logs.length = 0;
  w = await createBookingWorld(fixtures);
  theirs = await bookFor(0, "9876543210", "Asha Patel");
  await as(w.admin1).caller.builder.setPrivacyContact({ tenantId: w.t1, ...CONTACT });
});

const mineAs = (userId = w.customer1.userId) => as(userId).caller.kyc;

describe("kyc.mine and kyc.saveMine (AC-15)", () => {
  it("reads and saves the customer's own masked KYC, with the notice", async () => {
    expect(await mineAs().mine({ siteId: w.siteA })).toMatchObject({
      kyc: { recordId: null, aadhaar: null },
      notice: { version: "1", contact: CONTACT },
    });
    const saved = await mineAs().saveMine({
      siteId: w.siteA,
      expectedVersion: null,
      aadhaar: AADHAAR,
      pan: { number: PAN },
      address: "7 Lake View",
    });
    expect(saved).toMatchObject({
      outcome: "saved",
      kyc: { version: 1, aadhaar: { masked: `XXXX XXXX ${AADHAAR.slice(-4)}` }, address: "7 Lake View" },
    });
    expect(JSON.stringify(saved)).not.toContain(AADHAAR);
    const record = await fixtures.kycRecord.findFirstOrThrow({ where: { customerId: theirs.customerId } });
    expect(record.kind).toBe("buyer");
  });

  it("answers a duplicate without naming the other customer", async () => {
    const other = await bookFor(1, "9123400002", "Meera Shah");
    await as(w.staffA).caller.kyc.savePerson({
      siteId: w.siteA,
      bookingId: other.id,
      person: "buyer",
      expectedVersion: null,
      aadhaar: AADHAAR,
    });
    expect(await mineAs().saveMine({ siteId: w.siteA, expectedVersion: null, aadhaar: AADHAAR })).toEqual({
      outcome: "duplicate_aadhaar",
    });
  });

  it("answers same_as_buyer against the live co applicant of any of the customer's bookings (spec 0018, AC-19)", async () => {
    // A second booking for the same customer carries the co applicant; the customer's save has no booking in hand.
    const second = await bookFor(1, "9876543210", "Asha Patel");
    const staff = as(w.staffA).caller.kyc;
    const added = await staff.saveCoApplicant({
      siteId: w.siteA,
      bookingId: second.id,
      expectedPartiesVersion: 0,
      name: "Sunita Rao",
      mobile: "9123400099",
      relation: "spouse",
    });
    if (added.outcome !== "saved") throw new Error(added.outcome);
    await staff.savePerson({
      siteId: w.siteA,
      bookingId: second.id,
      person: "co_applicant",
      expectedVersion: 0,
      aadhaar: AADHAAR,
      pan: { number: PAN },
    });

    expect(await mineAs().saveMine({ siteId: w.siteA, expectedVersion: null, aadhaar: AADHAAR })).toEqual({
      outcome: "same_as_buyer",
      field: "aadhaar",
    });
    expect(await mineAs().saveMine({ siteId: w.siteA, expectedVersion: null, pan: { number: PAN } })).toEqual({
      outcome: "same_as_buyer",
      field: "pan",
    });

    // A removed co applicant no longer counts.
    await staff.removeCoApplicant({ siteId: w.siteA, bookingId: second.id, expectedPartiesVersion: 1 });
    expect(await mineAs().saveMine({ siteId: w.siteA, expectedVersion: null, aadhaar: AADHAAR })).toMatchObject({
      outcome: "saved",
    });
  });

  it("locks the customer out once their KYC is verified, saves and uploads alike", async () => {
    const saved = await mineAs().saveMine({ siteId: w.siteA, expectedVersion: null, aadhaar: AADHAAR });
    if (saved.outcome !== "saved") throw new Error(saved.outcome);
    await fixtures.$executeRaw`UPDATE kyc_record SET verified_at = now(), verified_by = ${w.staffA}
      WHERE customer_id = ${theirs.customerId}::uuid`;
    expect(
      await mineAs().saveMine({ siteId: w.siteA, expectedVersion: saved.kyc.version, aadhaar: AADHAAR_2 }),
    ).toEqual({
      outcome: "locked_verified",
    });
    const kycFiles = createKycFiles({ db: app, store: memoryFileStore().store, keys: TEST_KYC_KEYS });
    const access = await resolver.site(sessionFor(w.customer1.userId), w.siteA, "customer.edit_kyc");
    expect(
      await kycFiles.upload({ resolver, access, requestId: "r", target: { kind: "self" }, type: "photo", bytes: JPEG }),
    ).toEqual({ outcome: "locked_verified" });
  });

  it("allows 20 KYC writes an hour, then answers rate_limited", async () => {
    const outcomes: string[] = [];
    for (let n = 0; n < 21; n += 1) {
      outcomes.push(
        (await mineAs().saveMine({ siteId: w.siteA, expectedVersion: n === 0 ? null : n, occupation: `Job ${n}` }))
          .outcome,
      );
    }
    expect(outcomes.slice(0, 20).every((outcome) => outcome === "saved")).toBe(true);
    expect(outcomes[20]).toBe("rate_limited");
    expect(await mineAs().consentMine({ siteId: w.siteA, noticeVersion: "1", agreed: true })).toEqual({
      outcome: "rate_limited",
    });
  });

  it("answers no_customer for a signed in customer with no buyer row, and refuses staff", async () => {
    expect(await mineAs(w.customer2.userId).mine({ siteId: w.siteA })).toMatchObject({ kyc: expect.anything() });
    const lonely = (
      await fixtures.user.create({
        data: { id: randomUUID(), name: "Lonely", email: `lonely-${randomUUID()}@example.test` },
      })
    ).id;
    await fixtures.siteMember.create({ data: { tenantId: w.t1, siteId: w.siteA, userId: lonely, role: "customer" } });
    expect(await mineAs(lonely).saveMine({ siteId: w.siteA, expectedVersion: null, occupation: "X" })).toEqual({
      outcome: "no_customer",
    });
    expect(await mineAs(lonely).mine({ siteId: w.siteA })).toMatchObject({ kyc: null });
    for (const userId of [w.staffA, w.admin1]) {
      await denied(mineAs(userId).mine({ siteId: w.siteA }), "FORBIDDEN", "no_permission");
      await denied(mineAs(userId).saveMine({ siteId: w.siteA, expectedVersion: null }), "FORBIDDEN", "no_permission");
    }
    await denied(mineAs(w.multi).mine({ siteId: w.siteA }), "FORBIDDEN", "no_permission");
  });
});

describe("kyc.consentMine (AC-8, AC-15)", () => {
  it("records the customer's own consent with method self, once", async () => {
    const result = await mineAs().consentMine({ siteId: w.siteA, noticeVersion: "1", agreed: true });
    expect(result).toMatchObject({
      outcome: "consent_recorded",
      kyc: { consent: { method: "self", capturedBy: { id: w.customer1.userId } } },
    });
    expect(await mineAs().consentMine({ siteId: w.siteA, noticeVersion: "1", agreed: true })).toEqual({
      outcome: "already_consented",
    });
    expect(await mineAs().consentMine({ siteId: w.siteA, noticeVersion: "9", agreed: true })).toEqual({
      outcome: "notice_outdated",
    });
  });
});

describe("the own rules on every KYC model (AC-15, spec 0017 Registration)", () => {
  it("lets a customer in mode own read only their own record, documents, and consents", async () => {
    const other = await bookFor(1, "9123400002", "Meera Shah");
    const kycFiles = createKycFiles({ db: app, store: memoryFileStore().store, keys: TEST_KYC_KEYS });
    for (const bookingId of [theirs.id, other.id]) {
      const access = await resolver.site(sessionFor(w.staffA), w.siteA, "customer.edit_kyc");
      await kycFiles.upload({
        resolver,
        access,
        requestId: "r",
        target: { kind: "booking", bookingId, person: "buyer" },
        type: "photo",
        bytes: JPEG,
      });
      await as(w.staffA).caller.kyc.recordConsent({
        siteId: w.siteA,
        bookingId,
        person: "buyer",
        noticeVersion: "1",
        agreed: true,
      });
    }
    const own = createScopedClient(app, {
      tenantId: w.t1,
      siteId: w.siteA,
      userId: w.customer1.userId,
      mode: "own",
      ownRules: ["customer_user_id"],
      siteCustomersOnly: true,
      audit: { actorType: "user", actorId: w.customer1.userId, superAdmin: false, action: "customer.view_kyc" },
    });
    const ownRecord = await fixtures.kycRecord.findFirstOrThrow({ where: { customerId: theirs.customerId } });
    expect((await own.kycRecord.findMany({ select: { id: true } })).map((row) => row.id)).toEqual([ownRecord.id]);
    expect((await own.kycDocument.findMany({ select: { kycRecordId: true } })).map((row) => row.kycRecordId)).toEqual([
      ownRecord.id,
    ]);
    expect((await own.kycConsent.findMany({ select: { kycRecordId: true } })).map((row) => row.kycRecordId)).toEqual([
      ownRecord.id,
    ]);
    expect(await own.bookingNominee.findMany()).toEqual([]);
  });
});

describe("logs carry ids and codes only (AC-19)", () => {
  it("never logs a number, its last 4, a fingerprint, or a name across saves, consent, verify, and the view log", async () => {
    await mineAs().saveMine({ siteId: w.siteA, expectedVersion: null, aadhaar: AADHAAR, pan: { number: PAN } });
    await mineAs().consentMine({ siteId: w.siteA, noticeVersion: "1", agreed: true });
    const other = await bookFor(1, "9123400002", "Meera Shah");
    await as(w.staffA).caller.kyc.savePerson({
      siteId: w.siteA,
      bookingId: other.id,
      person: "buyer",
      expectedVersion: null,
      aadhaar: AADHAAR_2,
      address: "Flat 9, Shanti Nagar",
      occupation: "Architect",
    });
    await as(w.staffA).caller.kyc.recordConsent({
      siteId: w.siteA,
      bookingId: other.id,
      person: "buyer",
      noticeVersion: "1",
      agreed: true,
    });
    await as(w.staffA).caller.kyc.verify({ siteId: w.siteA, bookingId: other.id, person: "buyer", expectedVersion: 2 });
    await as(w.admin1).caller.kyc.viewLog({ siteId: w.siteA, bookingId: other.id, person: "buyer" });
    await as(w.staffA).caller.kyc.saveCoApplicant({
      siteId: w.siteA,
      bookingId: other.id,
      expectedPartiesVersion: 0,
      name: "Sunita Shah",
      mobile: "9123400099",
      relation: "spouse",
    });

    const text = loggedText(logs.flat());
    expect(text).toContain("kyc.saveMine");
    const secrets = [
      AADHAAR,
      AADHAAR_2,
      PAN,
      "234F",
      fingerprint(TEST_KYC_KEYS.indexKey, "aadhaar", w.t1, AADHAAR),
      fingerprint(TEST_KYC_KEYS.indexKey, "aadhaar", w.t1, AADHAAR_2),
      "Asha",
      "Meera",
      "Sunita",
      "9123400099",
      "Shanti Nagar",
      "Architect",
      CONTACT.name,
    ];
    for (const secret of secrets) expect(text, secret).not.toContain(secret);
  });
});
