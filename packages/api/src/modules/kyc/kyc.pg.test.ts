import { randomUUID } from "node:crypto";

import { createPrismaClient, createScopedClient, ScopeError } from "@site-saathi/db";
import { createFixtureClient, createTestClient, markSoftDeleted } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { decryptField, fingerprint } from "../../lib/crypto";
import { callerFor, denied, loggedText } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { TEST_KYC_KEYS } from "../../test/kyc-keys";
import { KycDecryptError } from "./errors";
import { createDataKey, loadDataKey, numberAad } from "./keys";
import { readKycNumbers } from "./numbers";
import { verhoeffCheckDigit } from "./rules";

// Spec 0017, milestone 1: a buyer's address, Aadhaar, and PAN saved encrypted on a booking, masked everywhere, with the
// duplicate block, the record creation race, and the roles that never reach KYC. Against real Postgres, as the app
// login; erasure deletes a data key as the owner login, which the app login may not.
const app = createTestClient({ poolMax: 8 });
const fixtures = createFixtureClient({ poolMax: 4 });
const owner = createPrismaClient({ DATABASE_URL: inject("ownerDatabaseUrl") }, { poolMax: 1 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect(), owner.$disconnect()]);
});

/** A made up Aadhaar that passes the format and the check digit. */
const aadhaarFrom = (eleven: string) => `${eleven}${verhoeffCheckDigit(eleven)}`;
const AADHAAR = aadhaarFrom("23456789012");
const AADHAAR_2 = aadhaarFrom("34567890123");
const PAN = "ABCDE1234F";
const PAN_2 = "PQRST6789K";

const bigintSafe = (_: string, value: unknown) => (typeof value === "bigint" ? String(value) : value);

let w: BookingWorld;
/** A booking on site A for a new buyer, Kiran Rao, mobile ending 0001. */
let booking: { id: string; customerId: string };

const as = (userId: string) => callerFor(resolver, userId);

async function bookFor(plot: number, mobile: string, name: string) {
  const booked = await as(w.staffA).caller.bookings.create({
    siteId: w.siteA,
    clientRef: randomUUID(),
    source: { kind: "direct", plotId: w.plots[plot]!.id, buyer: { mobile, name } },
    expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
    plan: w.planA,
    amountPaise: 100_000n,
  });
  if (booked.outcome !== "booked") throw new Error(`expected booked, got ${booked.outcome}`);
  const row = await fixtures.booking.findUniqueOrThrow({ where: { id: booked.booking.id } });
  return { id: row.id, customerId: row.customerId };
}

beforeEach(async () => {
  w = await createBookingWorld(fixtures);
  booking = await bookFor(0, "9123400001", "Kiran Rao");
});

type SaveInput = Parameters<ReturnType<typeof as>["caller"]["kyc"]["savePerson"]>[0];

const save = (userId: string, input: Partial<SaveInput>, on = booking) =>
  as(userId).caller.kyc.savePerson({
    siteId: w.siteA,
    bookingId: on.id,
    person: "buyer",
    expectedVersion: null,
    ...input,
  });

async function savedKyc(result: Promise<{ outcome: string }>) {
  const answer = (await result) as { outcome: string; kyc?: { recordId: string | null; version: number | null } };
  if (answer.outcome !== "saved" || !answer.kyc?.recordId) throw new Error(`expected saved, got ${answer.outcome}`);
  return answer.kyc as { recordId: string; version: number };
}

const recordOf = (customerId: string) =>
  fixtures.$queryRaw<
    {
      id: string;
      version: number;
      aadhaarLast4: string | null;
      aadhaarIndex: string | null;
      panLast4: string | null;
      panIndex: string | null;
      noPanForm60: boolean;
      verifiedAt: Date | null;
      occupation: string | null;
    }[]
  >`SELECT id::text AS id, version, aadhaar_last4 AS "aadhaarLast4", aadhaar_index AS "aadhaarIndex",
      pan_last4 AS "panLast4", pan_index AS "panIndex", no_pan_form60 AS "noPanForm60", verified_at AS "verifiedAt",
      occupation
    FROM kyc_record WHERE customer_id = ${customerId}::uuid`;

/** A live co applicant on the booking, with their record and data key, written directly (milestone 4 adds the API). */
async function addCoApplicant(on = booking) {
  const [record] = await fixtures.$queryRaw<{ id: string }[]>`
    INSERT INTO kyc_record (tenant_id, kind) VALUES (${w.t1}::uuid, 'co_applicant') RETURNING id::text AS id`;
  await createDataKey(fixtures, TEST_KYC_KEYS.keyring, w.t1, record!.id);
  await fixtures.$executeRaw`
    INSERT INTO booking_co_applicant (tenant_id, site_id, booking_id, kyc_record_id, name, mobile, relation)
    VALUES (${w.t1}::uuid, ${w.siteA}::uuid, ${on.id}::uuid, ${record!.id}::uuid, 'Sunita Rao', '9123400099', 'spouse')`;
  return record!.id;
}

describe("kyc.savePerson for a buyer (AC-1, AC-17, AC-19)", () => {
  it("stores the numbers encrypted under the buyer's own key, answers masks only, and logs and audits no number", async () => {
    const { caller, calls } = as(w.staffA);
    const spaced = `${AADHAAR.slice(0, 4)} ${AADHAAR.slice(4, 8)} ${AADHAAR.slice(8)}`;

    const saved = await caller.kyc.savePerson({
      siteId: w.siteA,
      bookingId: booking.id,
      person: "buyer",
      expectedVersion: null,
      address: "12 MG Road, Ahmedabad",
      occupation: "Teacher",
      aadhaar: spaced,
      pan: { number: "abcde1234f" },
    });

    expect(saved).toMatchObject({
      outcome: "saved",
      kyc: {
        version: 1,
        occupation: "Teacher",
        address: "12 MG Road, Ahmedabad",
        aadhaar: { masked: `XXXX XXXX ${AADHAAR.slice(-4)}` },
        pan: { masked: "XXXXXX234F" },
        noPanForm60: false,
        verified: null,
        status: "incomplete",
        missing: ["aadhaar_front", "aadhaar_back", "pan_photo", "photo", "consent"],
      },
    });
    const answer = JSON.stringify(saved, bigintSafe);
    expect(answer).not.toContain(AADHAAR);
    expect(answer).not.toContain(PAN);

    const [record] = await recordOf(booking.customerId);
    expect(record).toMatchObject({
      aadhaarLast4: AADHAAR.slice(-4),
      aadhaarIndex: fingerprint(TEST_KYC_KEYS.indexKey, "aadhaar", w.t1, AADHAAR),
      panLast4: "234F",
      panIndex: fingerprint(TEST_KYC_KEYS.indexKey, "pan", w.t1, PAN),
    });
    expect(await readKycNumbers(fixtures, TEST_KYC_KEYS.keyring, w.t1, record!.id)).toEqual({
      aadhaar: AADHAAR,
      pan: PAN,
    });
    expect(await fixtures.customer.findUniqueOrThrow({ where: { id: booking.customerId } })).toMatchObject({
      address: "12 MG Road, Ahmedabad",
    });

    const entries = await fixtures.auditEvent.findMany({
      where: { entityType: "kyc_record", entityId: record!.id },
      orderBy: { seq: "asc" },
    });
    expect(entries.map((entry) => [entry.op, entry.action, entry.actorId])).toEqual([
      ["insert", "customer.edit_kyc", w.staffA],
      ["update", "customer.edit_kyc", w.staffA],
    ]);
    expect((entries[1]!.after as Record<string, string>).aadhaar_cipher).toMatch(/^\\x01/);
    const trail = JSON.stringify(entries, bigintSafe);
    for (const secret of [AADHAAR, PAN, "234F", record!.aadhaarIndex!, record!.panIndex!, "aadhaar_last4"]) {
      expect(trail).not.toContain(secret);
    }
    expect(await fixtures.auditEvent.count({ where: { entityType: "kyc_data_key" } })).toBe(0);

    const logged = loggedText(calls);
    expect(logged).toContain(record!.id);
    for (const secret of [AADHAAR, PAN, "234F", record!.aadhaarIndex!, "Kiran", "MG Road"]) {
      expect(logged).not.toContain(secret);
    }
  });

  it("binds each cipher to its record and field, so a copied cipher fails to decrypt", async () => {
    const kyc = await savedKyc(save(w.staffA, { aadhaar: AADHAAR }));
    const [row] = await fixtures.$queryRaw<{ cipher: Uint8Array }[]>`
      SELECT aadhaar_cipher AS cipher FROM kyc_record WHERE id = ${kyc.recordId}::uuid`;
    const key = await loadDataKey(fixtures, TEST_KYC_KEYS.keyring, w.t1, kyc.recordId);
    expect(decryptField(key, row!.cipher, numberAad(kyc.recordId, "aadhaar")).toString()).toBe(AADHAAR);
    expect(() => decryptField(key, row!.cipher, numberAad(kyc.recordId, "pan"))).toThrow();
    expect(() => decryptField(key, row!.cipher, numberAad(randomUUID(), "aadhaar"))).toThrow();
  });

  it("refuses a malformed number or one with a bad check digit before anything is written", async () => {
    const badCheck = `${AADHAAR.slice(0, 11)}${(Number(AADHAAR[11]) + 1) % 10}`;
    await denied(save(w.staffA, { aadhaar: badCheck }), "BAD_REQUEST");
    await denied(save(w.staffA, { pan: { number: "ABCD1234F" } }), "BAD_REQUEST");
    await denied(save(w.staffA, { person: "co_applicant", address: "Somewhere" }), "BAD_REQUEST");
    expect(await recordOf(booking.customerId)).toEqual([]);
  });
});

describe("kyc.forBooking (AC-1, AC-2, AC-10)", () => {
  it("shows the buyer's masked KYC, the customer's address before any KYC, and never a full number", async () => {
    const before = await as(w.admin1).caller.kyc.forBooking({ siteId: w.siteA, bookingId: booking.id });
    expect(before).toMatchObject({
      status: "incomplete",
      buyer: { recordId: null, version: null, aadhaar: null, pan: null, address: null },
      coApplicant: null,
      nominees: [],
      partiesVersion: 0,
    });
    expect(before.buyer.missing[0]).toBe("address");

    await savedKyc(save(w.staffA, { aadhaar: AADHAAR, pan: { number: PAN }, address: "Plot 4, Sanand" }));
    const after = await as(w.admin1).caller.kyc.forBooking({ siteId: w.siteA, bookingId: booking.id });
    expect(after.buyer).toMatchObject({
      version: 1,
      aadhaar: { masked: `XXXX XXXX ${AADHAAR.slice(-4)}` },
      pan: { masked: "XXXXXX234F" },
      address: "Plot 4, Sanand",
    });
    const text = JSON.stringify(after, bigintSafe);
    for (const secret of [AADHAAR, PAN, "Cipher", "Index", "cipher"]) expect(text).not.toContain(secret);
  });
});

describe("the duplicate block (AC-3)", () => {
  let other: { id: string; customerId: string };

  beforeEach(async () => {
    other = await bookFor(1, "9123400002", "Meera Shah");
  });

  it("refuses an Aadhaar or PAN another buyer holds, with their mobile's last 4, and writes nothing", async () => {
    await savedKyc(save(w.staffA, { aadhaar: AADHAAR, pan: { number: PAN } }));

    expect(await save(w.staffA, { aadhaar: AADHAAR }, other)).toEqual({
      outcome: "duplicate_aadhaar",
      mobileLast4: "0001",
      removed: false,
    });
    expect(await save(w.admin1, { pan: { number: PAN } }, other)).toEqual({
      outcome: "duplicate_pan",
      mobileLast4: "0001",
      removed: false,
    });
    expect(await recordOf(other.customerId)).toEqual([]);
    expect(await fixtures.$queryRaw`SELECT 1 FROM kyc_data_key WHERE tenant_id = ${w.t1}::uuid`).toHaveLength(1);
  });

  it("never counts the person's own record, and does count a removed customer's", async () => {
    const first = await savedKyc(save(w.staffA, { aadhaar: AADHAAR }));
    expect(await save(w.staffA, { aadhaar: AADHAAR, expectedVersion: first.version })).toMatchObject({
      outcome: "saved",
    });

    await markSoftDeleted(fixtures, "customer", booking.customerId);
    expect(await save(w.staffA, { aadhaar: AADHAAR }, other)).toEqual({
      outcome: "duplicate_aadhaar",
      mobileLast4: "0001",
      removed: true,
    });
  });

  it("lets only one of two buyers saving the same Aadhaar at once succeed (the unique index decides)", async () => {
    const outcomes = await Promise.all([
      save(w.staffA, { aadhaar: AADHAAR }),
      save(w.admin1, { aadhaar: AADHAAR }, other),
    ]);
    expect(outcomes.map((result) => result.outcome).toSorted()).toEqual(["duplicate_aadhaar", "saved"]);
    const loser = outcomes.find((result) => result.outcome === "duplicate_aadhaar");
    expect(loser).toMatchObject({ mobileLast4: expect.stringMatching(/^000[12]$/), removed: false });
  });

  it("checks one builder's buyers only: the same number at another builder is unrelated", async () => {
    await savedKyc(save(w.staffA, { aadhaar: AADHAAR }));
    expect(fingerprint(TEST_KYC_KEYS.indexKey, "aadhaar", w.t1, AADHAAR)).not.toBe(
      fingerprint(TEST_KYC_KEYS.indexKey, "aadhaar", w.t2, AADHAAR),
    );
  });
});

describe("versions and record creation (AC-14)", () => {
  it("creates one record and one data key when two first saves race, answering the other stale", async () => {
    const outcomes = await Promise.all([
      save(w.staffA, { occupation: "Farmer" }),
      save(w.admin1, { occupation: "Trader" }),
    ]);
    expect(outcomes.map((result) => result.outcome).toSorted()).toEqual(["saved", "stale"]);
    const records = await recordOf(booking.customerId);
    expect(records).toHaveLength(1);
    expect(records[0]!.version).toBe(1);
    expect(
      await fixtures.$queryRaw`SELECT 1 FROM kyc_data_key WHERE kyc_record_id = ${records[0]!.id}::uuid`,
    ).toHaveLength(1);
  });

  it("refuses a save from an old version, or a first save once a record exists, and writes nothing", async () => {
    const first = await savedKyc(save(w.staffA, { occupation: "Farmer" }));
    expect(await save(w.admin1, { occupation: "Trader" })).toEqual({ outcome: "stale" });
    expect(await save(w.admin1, { occupation: "Trader", expectedVersion: first.version - 1 })).toEqual({
      outcome: "stale",
    });
    expect((await recordOf(booking.customerId))[0]).toMatchObject({ version: 1, occupation: "Farmer" });
  });
});

describe("PAN, Form 60, and the verified stamp (AC-4, AC-11)", () => {
  it("drops the stored PAN when Form 60 is chosen, and Form 60 when a PAN is entered again", async () => {
    const first = await savedKyc(save(w.staffA, { pan: { number: PAN } }));
    const form60 = await save(w.staffA, { pan: { form60: true }, expectedVersion: first.version });
    expect(form60).toMatchObject({ outcome: "saved", kyc: { pan: null, noPanForm60: true } });
    expect((await recordOf(booking.customerId))[0]).toMatchObject({
      panLast4: null,
      panIndex: null,
      noPanForm60: true,
    });
    expect(await readKycNumbers(fixtures, TEST_KYC_KEYS.keyring, w.t1, first.recordId)).toEqual({
      aadhaar: null,
      pan: null,
    });

    const back = await save(w.staffA, { pan: { number: PAN_2 }, expectedVersion: first.version + 1 });
    expect(back).toMatchObject({ outcome: "saved", kyc: { pan: { masked: "XXXXXX789K" }, noPanForm60: false } });
  });

  it("clears the stamp on a number change or a PAN switch, and keeps it for an occupation edit", async () => {
    const first = await savedKyc(save(w.staffA, { aadhaar: AADHAAR, pan: { number: PAN } }));
    const stamp = async () =>
      fixtures.$executeRaw`
        UPDATE kyc_record SET verified_at = now(), verified_by = ${w.staffA}, version = version + 1
        WHERE id = ${first.recordId}::uuid`;
    await stamp();
    let version = first.version + 1;

    expect(await save(w.staffA, { occupation: "Doctor", expectedVersion: version })).toMatchObject({
      outcome: "saved",
      kyc: { verified: { by: { id: w.staffA } } },
    });
    version += 1;
    expect(await save(w.staffA, { aadhaar: AADHAAR, expectedVersion: version })).toMatchObject({
      kyc: { verified: { by: { id: w.staffA } } },
    });
    version += 1;
    expect(await save(w.staffA, { aadhaar: AADHAAR_2, expectedVersion: version })).toMatchObject({
      kyc: { verified: null },
    });

    await stamp();
    version += 2;
    expect(await save(w.staffA, { pan: { form60: true }, expectedVersion: version })).toMatchObject({
      kyc: { verified: null },
    });
  });
});

describe("a co applicant beside the buyer (AC-3, AC-12)", () => {
  it("answers same_as_buyer from either side, and never checks a co applicant against other buyers", async () => {
    await savedKyc(save(w.staffA, { aadhaar: AADHAAR }));
    await addCoApplicant();

    expect(await save(w.staffA, { person: "co_applicant", aadhaar: AADHAAR, expectedVersion: 0 })).toEqual({
      outcome: "same_as_buyer",
      field: "aadhaar",
    });
    const co = await savedKyc(save(w.staffA, { person: "co_applicant", pan: { number: PAN }, expectedVersion: 0 }));
    expect(await save(w.staffA, { pan: { number: PAN }, expectedVersion: 1 })).toEqual({
      outcome: "same_as_buyer",
      field: "pan",
    });

    const other = await bookFor(1, "9123400002", "Meera Shah");
    await savedKyc(save(w.staffA, { aadhaar: AADHAAR_2 }, other));
    expect(
      await save(w.staffA, { person: "co_applicant", aadhaar: AADHAAR_2, expectedVersion: co.version }),
    ).toMatchObject({ outcome: "saved", kyc: { aadhaar: { masked: `XXXX XXXX ${AADHAAR_2.slice(-4)}` } } });
  });

  it("answers no_co_applicant when the booking has none", async () => {
    expect(await save(w.staffA, { person: "co_applicant", occupation: "Nurse", expectedVersion: 0 })).toEqual({
      outcome: "no_co_applicant",
    });
  });
});

describe("who reaches KYC (AC-15, AC-16)", () => {
  it("refuses brokers, land owners, accountants, and customers on every KYC procedure, auditing each denial", async () => {
    for (const userId of [w.multi, w.owner, w.accountant, w.customer1.userId]) {
      await denied(
        as(userId).caller.kyc.forBooking({ siteId: w.siteA, bookingId: booking.id }),
        "FORBIDDEN",
        "no_permission",
      );
      await denied(save(userId, { occupation: "Farmer" }), "FORBIDDEN", "no_permission");
    }
    expect(await recordOf(booking.customerId)).toEqual([]);
    const denials = await fixtures.auditEvent.findMany({
      where: { kind: "event", outcome: "denied", actorId: { in: [w.multi, w.owner, w.accountant] } },
    });
    expect(denials.map((entry) => entry.action).toSorted()).toEqual([
      "customer.edit_kyc",
      "customer.edit_kyc",
      "customer.edit_kyc",
      "customer.view_kyc",
      "customer.view_kyc",
      "customer.view_kyc",
    ]);
  });

  it("refuses staff of another site", async () => {
    await denied(
      as(w.staffB).caller.kyc.forBooking({ siteId: w.siteA, bookingId: booking.id }),
      "FORBIDDEN",
      "no_role_on_site",
    );
  });
});

describe("the scoped client and KYC rows (spec 0017, Registration)", () => {
  const scoped = (siteId: string | undefined, mode: "all" | "own" = "all", userId = w.admin1) =>
    createScopedClient(app, {
      tenantId: w.t1,
      siteId,
      userId,
      mode,
      ownRules: mode === "own" ? ["customer_user_id"] : [],
      siteCustomersOnly: false,
      audit: { actorType: "user", actorId: userId, superAdmin: false, action: "customer.view_kyc", requestId: "r" },
    });

  it("never reaches a data key, not even through an include", async () => {
    await savedKyc(save(w.staffA, { aadhaar: AADHAAR }));
    await expect(scoped(w.siteA).kycDataKey.findMany()).rejects.toBeInstanceOf(ScopeError);
    await expect(scoped(w.siteA).kycRecord.findMany({ include: { dataKey: true } })).rejects.toBeInstanceOf(ScopeError);
  });

  it("keeps a site call to the records of that site's buyers and live co applicants", async () => {
    const buyer = await savedKyc(save(w.staffA, { aadhaar: AADHAAR }));
    const coRecord = await addCoApplicant();
    const inA = await scoped(w.siteA).kycRecord.findMany({ select: { id: true } });
    expect(inA.map((row) => row.id).toSorted()).toEqual([buyer.recordId, coRecord].toSorted());
    expect(await scoped(w.siteB).kycRecord.findMany()).toEqual([]);
    expect(await scoped(undefined).kycRecord.count()).toBe(2);

    await fixtures.$executeRaw`UPDATE booking_co_applicant SET deleted_at = now(), deleted_by = 'test'
      WHERE kyc_record_id = ${coRecord}::uuid`;
    expect((await scoped(w.siteA).kycRecord.findMany({ select: { id: true } })).map((row) => row.id)).toEqual([
      buyer.recordId,
    ]);
  });

  it("gives a customer in mode own only their own buyer record", async () => {
    const theirs = await bookFor(1, "9876543210", "Asha Patel");
    await savedKyc(save(w.staffA, { aadhaar: AADHAAR }));
    const own = await savedKyc(save(w.staffA, { aadhaar: AADHAAR_2 }, theirs));
    await addCoApplicant(theirs);
    const rows = await scoped(w.siteA, "own", w.customer1.userId).kycRecord.findMany({ select: { id: true } });
    expect(rows.map((row) => row.id)).toEqual([own.recordId]);
    expect(await scoped(w.siteA, "own", w.customer1.userId).bookingCoApplicant.findMany()).toEqual([]);
  });
});

describe("erasure (AC-17)", () => {
  it("makes the numbers unreadable everywhere once the person's data key row is deleted", async () => {
    const kyc = await savedKyc(save(w.staffA, { aadhaar: AADHAAR }));
    const [entry] = await fixtures.auditEvent.findMany({
      where: { entityType: "kyc_record", entityId: kyc.recordId, op: "update" },
    });
    const auditCipher = Buffer.from(
      ((entry!.after as Record<string, string>).aadhaar_cipher ?? "").replace(/^\\x/, ""),
      "hex",
    );
    const key = await loadDataKey(fixtures, TEST_KYC_KEYS.keyring, w.t1, kyc.recordId);
    expect(decryptField(key, auditCipher, numberAad(kyc.recordId, "aadhaar")).toString()).toBe(AADHAAR);

    await owner.$executeRaw`DELETE FROM kyc_data_key WHERE kyc_record_id = ${kyc.recordId}::uuid`;

    const erased = await readKycNumbers(fixtures, TEST_KYC_KEYS.keyring, w.t1, kyc.recordId).catch((error) => error);
    expect(erased).toBeInstanceOf(KycDecryptError);
    expect((erased as KycDecryptError).reason).toBe("erased");
    await expect(loadDataKey(fixtures, TEST_KYC_KEYS.keyring, w.t1, kyc.recordId)).rejects.toMatchObject({
      reason: "erased",
    });
  });

  it("refuses to decrypt with a keyring that lacks the key's master key", async () => {
    const kyc = await savedKyc(save(w.staffA, { aadhaar: AADHAAR }));
    const without = { activeId: "t2", keys: new Map([["t2", TEST_KYC_KEYS.keyring.keys.get("t2")!]]) };
    await expect(loadDataKey(fixtures, without, w.t1, kyc.recordId)).rejects.toMatchObject({ reason: "unknown_kek" });
  });
});
