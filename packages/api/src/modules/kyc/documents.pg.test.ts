import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { AccessError } from "../../access/errors";
import { checkFileAccess, recordKycDocumentView, type FileReader } from "../../access/files";
import { createAccessResolver, type SiteAccess } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { decryptField } from "../../lib/crypto";
import { callerFor, denied, sessionFor } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { TEST_KYC_KEYS } from "../../test/kyc-keys";
import { memoryFileStore } from "../../test/memory-file-store";
import { createKycFiles, type KycUploadTarget } from "./files";
import { createDataKey, fileAad, loadDataKey } from "./keys";
import { verhoeffCheckDigit, type KycDocumentType } from "./rules";

// Spec 0017, milestone 2: KYC photos encrypted in memory and stored as ciphertext only, the slot rules, replacement,
// who may open a photo, the view event, and the Viewed by list. Against real Postgres, as the app login.
const app = createTestClient({ poolMax: 8 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

const AADHAAR = `23456789012${verhoeffCheckDigit("23456789012")}`;
/** Leading bytes file-type reads as JPEG, then a marker that must never reach the store in the clear. */
const MARKER = "PLAINTEXT-KYC-PHOTO-MARKER";
const jpeg = (fill = 64) =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xdb]), Buffer.from(MARKER), Buffer.alloc(fill, 7)]);
const PDF = Buffer.from(`%PDF-1.4\n%${MARKER}\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n`);

let w: BookingWorld;
let booking: { id: string; customerId: string };
let store: ReturnType<typeof memoryFileStore>;
let kycFiles: ReturnType<typeof createKycFiles>;

const as = (userId: string) => callerFor(resolver, userId, undefined, undefined, store.store);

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
  return fixtures.booking.findUniqueOrThrow({
    where: { id: booked.booking.id },
    select: { id: true, customerId: true },
  });
}

beforeEach(async () => {
  store = memoryFileStore();
  kycFiles = createKycFiles({ db: app, store: store.store, keys: TEST_KYC_KEYS });
  w = await createBookingWorld(fixtures);
  booking = await bookFor(0, "9123400001", "Kiran Rao");
});

const accessOf = (userId: string): Promise<SiteAccess> =>
  resolver.site(sessionFor(userId), w.siteA, "customer.edit_kyc");

async function upload(
  userId: string,
  type: KycDocumentType,
  bytes: Buffer,
  target: KycUploadTarget = { kind: "booking", bookingId: booking.id, person: "buyer" },
) {
  return kycFiles.upload({
    resolver,
    access: await accessOf(userId),
    requestId: "request-upload",
    target,
    type,
    bytes,
  });
}

async function uploaded(result: ReturnType<typeof upload>) {
  const answer = await result;
  if (answer.outcome !== "uploaded") throw new Error(`expected uploaded, got ${answer.outcome}`);
  return answer;
}

const savePerson = (userId: string, input: Record<string, unknown>) =>
  as(userId).caller.kyc.savePerson({
    siteId: w.siteA,
    bookingId: booking.id,
    person: "buyer",
    expectedVersion: null,
    ...input,
  } as never);

const fileRow = (id: string) => fixtures.storedFile.findUnique({ where: { id } });

describe("uploading a KYC photo (AC-5, AC-14)", () => {
  it("writes only ciphertext under the person's key, bound to its file id, and creates the buyer's record", async () => {
    const result = await uploaded(upload(w.staffA, "aadhaar_front", jpeg()));

    expect(result).toMatchObject({ outcome: "uploaded", version: 1 });
    expect(store.writes.length).toBeGreaterThan(0);
    for (const { chunk } of store.writes) {
      expect(chunk.includes(Buffer.from(MARKER))).toBe(false);
      expect(chunk.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))).toBe(false);
    }
    const row = await fileRow(result.fileId);
    expect(row).toMatchObject({ kind: "kyc_document", mime: "image/jpeg", tenantId: w.t1, siteId: null });
    expect(row!.key).toBe(`${w.t1}/_/kyc_document/${result.fileId}.bin`);
    const cipher = store.files.get(row!.key)!;
    expect(row!.size).toBe(cipher.byteLength);

    const [record] = await fixtures.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM kyc_record WHERE customer_id = ${booking.customerId}::uuid`;
    const key = await loadDataKey(fixtures, TEST_KYC_KEYS.keyring, w.t1, record!.id);
    expect(decryptField(key, cipher, fileAad(result.fileId)).equals(jpeg())).toBe(true);
    expect(() => decryptField(key, cipher, fileAad(randomUUID()))).toThrow();

    const [other] = await fixtures.$queryRaw<{ id: string }[]>`
      INSERT INTO kyc_record (tenant_id, kind) VALUES (${w.t1}::uuid, 'co_applicant') RETURNING id::text AS id`;
    const otherKey = await createDataKey(fixtures, TEST_KYC_KEYS.keyring, w.t1, other!.id);
    expect(() => decryptField(otherKey, cipher, fileAad(result.fileId))).toThrow();

    expect(await kycFiles.open({ id: result.fileId, key: row!.key, tenantId: w.t1 }, record!.id)).toEqual(jpeg());
  });

  it("takes a PDF unchanged, and refuses a renamed program, an oversized file, or an empty one", async () => {
    await uploaded(upload(w.admin1, "photo", PDF));
    expect(await upload(w.staffA, "photo", Buffer.concat([Buffer.from("MZ"), Buffer.alloc(200, 1)]))).toEqual({
      outcome: "unsupported_type",
    });
    expect(await upload(w.staffA, "photo", Buffer.concat([jpeg(), Buffer.alloc(11 * 1024 * 1024)]))).toEqual({
      outcome: "too_large",
    });
    expect(await upload(w.staffA, "photo", Buffer.alloc(0))).toEqual({ outcome: "empty" });
    expect(store.files.size).toBe(1);
  });

  it("opens the PAN slot only once a PAN is saved, and the Form 60 slot only once Form 60 is chosen", async () => {
    expect(await upload(w.staffA, "pan", jpeg())).toEqual({ outcome: "slot_not_allowed" });
    expect(await upload(w.staffA, "form60", jpeg())).toEqual({ outcome: "slot_not_allowed" });
    expect(store.files.size).toBe(0);

    await savePerson(w.staffA, { expectedVersion: 0, pan: { number: "ABCDE1234F" } });
    await uploaded(upload(w.staffA, "pan", jpeg()));
    expect(await upload(w.staffA, "form60", jpeg())).toEqual({ outcome: "slot_not_allowed" });
  });

  it("replaces a filled slot, deleting the old row and file, and the last upload wins", async () => {
    const first = await uploaded(upload(w.staffA, "aadhaar_back", jpeg(10)));
    const firstKey = (await fileRow(first.fileId))!.key;
    const second = await uploaded(upload(w.admin1, "aadhaar_back", jpeg(20)));

    expect(second.version).toBe(first.version + 1);
    expect(await fileRow(first.fileId)).toBeNull();
    expect(store.files.has(firstKey)).toBe(false);
    const documents = await fixtures.kycDocument.findMany({ where: { type: "aadhaar_back", tenantId: w.t1 } });
    expect(documents.map((document) => document.storedFileId)).toEqual([second.fileId]);
  });

  it("clears the verified stamp on every upload", async () => {
    const first = await uploaded(upload(w.staffA, "photo", jpeg()));
    await fixtures.$executeRaw`UPDATE kyc_record SET verified_at = now(), verified_by = ${w.staffA}
      WHERE customer_id = ${booking.customerId}::uuid`;
    await uploaded(upload(w.staffA, "photo", jpeg(30)));
    const [record] = await fixtures.$queryRaw<{ verifiedAt: Date | null }[]>`
      SELECT verified_at AS "verifiedAt" FROM kyc_record WHERE customer_id = ${booking.customerId}::uuid`;
    expect(record!.verifiedAt).toBeNull();
    void first;
  });

  it("answers no_co_applicant for a booking without one, and refuses a booking on another site", async () => {
    expect(
      await upload(w.staffA, "photo", jpeg(), { kind: "booking", bookingId: booking.id, person: "co_applicant" }),
    ).toEqual({ outcome: "no_co_applicant" });
    const elsewhere = await upload(w.staffA, "photo", jpeg(), {
      kind: "booking",
      bookingId: randomUUID(),
      person: "buyer",
    }).catch((error: unknown) => error);
    expect(elsewhere).toBeInstanceOf(AccessError);
    expect((elsewhere as AccessError).code).toBe("NOT_FOUND");
  });

  it("audits the record bump and the file rows under customer.edit_kyc, with no file contents", async () => {
    const result = await uploaded(upload(w.staffA, "photo", jpeg()));
    const entries = await fixtures.auditEvent.findMany({
      where: { tenantId: w.t1, entityType: { in: ["stored_file", "kyc_document"] } },
    });
    expect(entries.map((entry) => [entry.entityType, entry.action, entry.actorId]).toSorted()).toEqual([
      ["kyc_document", "customer.edit_kyc", w.staffA],
      ["stored_file", "customer.edit_kyc", w.staffA],
    ]);
    expect(
      JSON.stringify(entries, (_, value: unknown) => (typeof value === "bigint" ? String(value) : value)),
    ).not.toContain(MARKER);
    void result;
  });
});

describe("a PAN and Form 60 switch (AC-4)", () => {
  it("deletes the PAN photo's row and file when Form 60 is chosen, and the Form 60 photo when a PAN comes back", async () => {
    await savePerson(w.staffA, { expectedVersion: 0, pan: { number: "ABCDE1234F" } });
    const pan = await uploaded(upload(w.staffA, "pan", jpeg()));
    const panKey = (await fileRow(pan.fileId))!.key;

    const form60 = await savePerson(w.staffA, { expectedVersion: pan.version, pan: { form60: true } });
    expect(form60).toMatchObject({ outcome: "saved", kyc: { documents: { pan: null }, noPanForm60: true } });
    expect(await fileRow(pan.fileId)).toBeNull();
    expect(store.files.has(panKey)).toBe(false);

    const signed = await uploaded(upload(w.staffA, "form60", PDF));
    const back = await savePerson(w.staffA, { expectedVersion: signed.version, pan: { number: "PQRST6789K" } });
    expect(back).toMatchObject({ outcome: "saved", kyc: { documents: { form60: null } } });
    expect(await fileRow(signed.fileId)).toBeNull();
  });
});

describe("who may open a KYC photo (AC-6)", () => {
  let file: { id: string; kind: string; tenantId: string | null; siteId: string | null; createdBy: string | null };

  beforeEach(async () => {
    const result = await uploaded(upload(w.staffA, "aadhaar_front", jpeg()));
    file = (await fileRow(result.fileId))!;
  });

  const reader = (userId: string) => checkFileAccess(resolver, sessionFor(userId), file);

  it("lets builder admins and the super admin open it, the super admin as outside access", async () => {
    expect(await reader(w.admin1)).toMatchObject({
      superAdminOutside: false,
      kycDocument: { tenantId: w.t1, type: "aadhaar_front", superAdmin: false },
    });
    const outside = await reader(w.superAdmin);
    expect(outside.kycDocument?.superAdmin).toBe(true);
  });

  it("refuses site staff, brokers, land owners, accountants, and other customers", async () => {
    for (const userId of [w.staffA, w.multi, w.owner, w.accountant, w.customer2.userId]) {
      await denied(reader(userId), "FORBIDDEN", "no_permission");
    }
    await denied(reader(w.admin2), "FORBIDDEN", "no_role_on_tenant");
  });

  it("lets the customer whose own buyer record it is open it", async () => {
    const theirs = await bookFor(1, "9876543210", "Asha Patel");
    const result = await uploaded(
      upload(w.staffA, "photo", jpeg(), { kind: "booking", bookingId: theirs.id, person: "buyer" }),
    );
    const own = (await fileRow(result.fileId))!;
    expect(await checkFileAccess(resolver, sessionFor(w.customer1.userId), own)).toMatchObject({
      kycDocument: { type: "photo" },
    });
    await denied(checkFileAccess(resolver, sessionFor(w.customer2.userId), own), "FORBIDDEN", "no_permission");
  });
});

describe("the view event and the Viewed by list (AC-7)", () => {
  it("records each opening with ids and the document type only, and lists them for admins, newest first", async () => {
    const result = await uploaded(upload(w.staffA, "aadhaar_front", jpeg()));
    const row = (await fileRow(result.fileId))!;
    const admin = (await checkFileAccess(resolver, sessionFor(w.admin1), row)) as FileReader & {
      kycDocument: NonNullable<FileReader["kycDocument"]>;
    };
    await recordKycDocumentView(resolver, admin, "request-view-1");
    const superAdmin = (await checkFileAccess(resolver, sessionFor(w.superAdmin), row)) as typeof admin;
    await recordKycDocumentView(resolver, superAdmin, "request-view-2");

    const entries = await fixtures.auditEvent.findMany({
      where: { action: "kyc.document_viewed", entityId: admin.kycDocument.recordId },
      orderBy: { seq: "asc" },
    });
    expect(
      entries.map((entry) => [entry.tenantId, entry.siteId, entry.reason, entry.actorId, entry.actorSuperAdmin]),
    ).toEqual([
      [w.t1, null, "aadhaar_front", w.admin1, false],
      [w.t1, null, "aadhaar_front", w.superAdmin, true],
    ]);

    const page = await as(w.admin1).caller.kyc.viewLog({
      siteId: w.siteA,
      bookingId: booking.id,
      person: "buyer",
      limit: 1,
    });
    expect(page.views).toEqual([
      {
        at: expect.any(Date),
        viewer: { id: w.superAdmin, name: expect.any(String), superAdmin: true },
        documentType: "aadhaar_front",
      },
    ]);
    expect(page.nextCursor).not.toBeNull();
    const next = await as(w.admin1).caller.kyc.viewLog({
      siteId: w.siteA,
      bookingId: booking.id,
      person: "buyer",
      cursor: page.nextCursor!,
    });
    expect(next).toEqual({
      views: [
        {
          at: expect.any(Date),
          viewer: { id: w.admin1, name: expect.any(String), superAdmin: false },
          documentType: "aadhaar_front",
        },
      ],
      nextCursor: null,
    });
  });

  it("refuses the Viewed by list to site staff and everyone but admins", async () => {
    for (const userId of [w.staffA, w.multi, w.accountant, w.customer1.userId]) {
      await denied(
        as(userId).caller.kyc.viewLog({ siteId: w.siteA, bookingId: booking.id, person: "buyer" }),
        "FORBIDDEN",
        "no_permission",
      );
    }
  });

  it("gives the Viewed by list empty for a person with no KYC yet", async () => {
    expect(await as(w.admin1).caller.kyc.viewLog({ siteId: w.siteA, bookingId: booking.id, person: "buyer" })).toEqual({
      views: [],
      nextCursor: null,
    });
  });
});

describe("forBooking with photos (AC-6, AC-10)", () => {
  it("shows upload dates to staff but file ids only to those who may open them", async () => {
    await uploaded(upload(w.staffA, "aadhaar_front", jpeg()));
    await savePerson(w.staffA, { expectedVersion: 1, aadhaar: AADHAAR });
    const forStaff = await as(w.staffA).caller.kyc.forBooking({ siteId: w.siteA, bookingId: booking.id });
    expect(forStaff.buyer.documents.aadhaar_front).toEqual({ fileId: null, mime: null, uploadedAt: expect.any(Date) });
    expect(forStaff.buyer.missing).not.toContain("aadhaar_front");
    const forAdmin = await as(w.admin1).caller.kyc.forBooking({ siteId: w.siteA, bookingId: booking.id });
    expect(forAdmin.buyer.documents.aadhaar_front).toEqual({
      fileId: expect.any(String),
      mime: "image/jpeg",
      uploadedAt: expect.any(Date),
    });
  });
});
