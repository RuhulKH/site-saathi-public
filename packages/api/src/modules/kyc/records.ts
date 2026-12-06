import type { Database, Transaction } from "@site-saathi/db";

import type { RequestLog } from "../../access/log";
import type { AccessResolver, SiteAccess } from "../../access/resolver";
import { forbidden, withIds } from "../../access/errors";
import { findInScopeOrThrow } from "../../access/find";
import type { KycKeys } from "../../lib/crypto";
import type { SiteLive } from "../../lib/live";
import type { FileStore } from "../../lib/storage";
import { createDataKey } from "./keys";
import type { KycPerson } from "./rules";

/** What the KYC services take from a site procedure's context. */
export type KycContext = {
  db: Database;
  access: SiteAccess;
  resolver: AccessResolver;
  log: RequestLog | null;
  requestId: string;
  kyc: KycKeys;
  fileStore: FileStore;
  /** The customer KYC rate limit (AC-15). */
  live: SiteLive;
};

/** The call's fields on the request's wide event (AC-19): ids and outcome codes only, never names or numbers. */
export type KycLogFields = {
  action: string;
  outcome?: string;
  recordId?: string;
  bookingId?: string;
  /** Spec 0018, AC-11: a registration's buyer, filled in from the Launch screen. */
  registrationId?: string;
  person?: KycPerson;
  docType?: string;
};

/** Sets the call's KYC fields on the request's wide event (AC-19). */
export function logKyc(ctx: Pick<KycContext, "log">, fields: KycLogFields) {
  ctx.log?.set({ kyc: fields });
}

/**
 * Whose KYC a staff call is for (spec 0018, AC-11): a booking (its buyer or co applicant), or a launch registration
 * (its buyer only). Either id is read in scope first, so another site's is FORBIDDEN and an unknown one NOT_FOUND.
 */
export type KycSubject =
  | { kind: "booking"; bookingId: string; customerId: string }
  | { kind: "registration"; registrationId: string; customerId: string };

/** Resolves a staff KYC call's booking or registration to its subject. The input schema allows exactly one. */
export async function subjectOf(
  ctx: Pick<KycContext, "db" | "access" | "resolver">,
  input: { bookingId?: string | undefined; registrationId?: string | undefined },
): Promise<KycSubject> {
  if (input.bookingId) {
    const booking = await findInScopeOrThrow(ctx, "booking", input.bookingId);
    return { kind: "booking", bookingId: booking.id, customerId: booking.customerId };
  }
  if (!input.registrationId) throw new Error("a KYC call names neither a booking nor a registration");
  const registration = await findInScopeOrThrow(ctx, "launchRegistration", input.registrationId);
  return { kind: "registration", registrationId: registration.id, customerId: registration.customerId };
}

/** The ids a subject puts on the wide event. */
export function subjectLogIds(subject: KycSubject): Pick<KycLogFields, "bookingId" | "registrationId"> {
  return subject.kind === "booking" ? { bookingId: subject.bookingId } : { registrationId: subject.registrationId };
}

/** The customer's own procedures (mode `own`) refuse staff and admins, who work through a booking instead. */
export function requireOwnMode(access: SiteAccess) {
  if (access.mode !== "own") {
    throw withIds(forbidden("no_permission"), {
      userId: access.userId,
      tenantId: access.tenantId,
      siteId: access.siteId,
      action: access.action,
    });
  }
}

/**
 * The staff and admin procedures (mode `all`) refuse a customer, whose own rules would otherwise narrow them: a
 * customer reaches only the `*Mine` procedures and the `self` upload (spec 0017, API surface).
 */
export function requireAllMode(access: SiteAccess) {
  if (access.mode !== "all") {
    throw withIds(forbidden("no_permission"), {
      userId: access.userId,
      tenantId: access.tenantId,
      siteId: access.siteId,
      action: access.action,
    });
  }
}

/** The parts of a record a write decides on; never its ciphers. */
export type RecordState = {
  id: string;
  version: number;
  aadhaarIndex: string | null;
  panIndex: string | null;
  noPanForm60: boolean;
  /** Stamped verified: a customer may no longer change it (AC-15). */
  verified: boolean;
};

async function recordState(tx: Transaction, tenantId: string, where: { customerId: string } | { id: string }) {
  const [row] =
    "customerId" in where
      ? await tx.$queryRaw<RecordState[]>`
          SELECT id::text AS id, version, aadhaar_index AS "aadhaarIndex", pan_index AS "panIndex",
            no_pan_form60 AS "noPanForm60", verified_at IS NOT NULL AS verified
          FROM kyc_record WHERE tenant_id = ${tenantId}::uuid AND customer_id = ${where.customerId}::uuid`
      : await tx.$queryRaw<RecordState[]>`
          SELECT id::text AS id, version, aadhaar_index AS "aadhaarIndex", pan_index AS "panIndex",
            no_pan_form60 AS "noPanForm60", verified_at IS NOT NULL AS verified
          FROM kyc_record WHERE tenant_id = ${tenantId}::uuid AND id = ${where.id}::uuid`;
  return row ?? null;
}

/**
 * The buyer's record, created with its data key when they have none (spec 0017, Transactions and locks). The insert is
 * conflict safe: two first saves at once make one record and one key, the second waiting on the unique index and then
 * inserting nothing. `created` tells a save that sent `expectedVersion: null` whether it made the record.
 */
export async function ensureBuyerRecord(
  tx: Transaction,
  ctx: { access: Pick<SiteAccess, "tenantId">; kyc: Pick<KycKeys, "keyring"> },
  customerId: string,
): Promise<{ record: RecordState; created: boolean; dataKey: Buffer | null }> {
  const { tenantId } = ctx.access;
  const [inserted] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO kyc_record (tenant_id, kind, customer_id)
    VALUES (${tenantId}::uuid, 'buyer', ${customerId}::uuid)
    ON CONFLICT (tenant_id, customer_id) WHERE customer_id IS NOT NULL DO NOTHING
    RETURNING id::text AS id`;
  const dataKey = inserted ? await createDataKey(tx, ctx.kyc.keyring, tenantId, inserted.id) : null;
  const record = await recordState(tx, tenantId, { customerId });
  if (!record) throw new Error("kyc_record missing right after its conflict safe insert");
  return { record, created: Boolean(inserted), dataKey };
}

/** The live co applicant of a booking on the call's site, with their record (AC-12), or null. */
export async function liveCoApplicant(tx: Transaction, access: SiteAccess, bookingId: string) {
  const [row] = await tx.$queryRaw<{ id: string; kycRecordId: string }[]>`
    SELECT id::text AS id, kyc_record_id::text AS "kycRecordId" FROM booking_co_applicant
    WHERE tenant_id = ${access.tenantId}::uuid AND site_id = ${access.siteId}::uuid
      AND booking_id = ${bookingId}::uuid AND deleted_at IS NULL`;
  if (!row) return null;
  const record = await recordState(tx, access.tenantId, { id: row.kycRecordId });
  return record ? { coApplicantId: row.id, record } : null;
}

/**
 * The numbers of every live co applicant on the customer's bookings on the call's site, for `same_as_buyer` when a
 * buyer saves with no booking in hand (`kyc.saveMine`, or staff from a launch registration): a customer can hold more
 * than one booking (spec 0018, AC-19).
 */
export function coApplicantsOfCustomer(tx: Transaction, access: SiteAccess, customerId: string) {
  return tx.$queryRaw<Pick<RecordState, "aadhaarIndex" | "panIndex">[]>`
    SELECT r.aadhaar_index AS "aadhaarIndex", r.pan_index AS "panIndex"
    FROM booking_co_applicant a
    JOIN booking b ON b.tenant_id = a.tenant_id AND b.id = a.booking_id
    JOIN kyc_record r ON r.tenant_id = a.tenant_id AND r.id = a.kyc_record_id
    WHERE a.tenant_id = ${access.tenantId}::uuid AND a.site_id = ${access.siteId}::uuid
      AND b.customer_id = ${customerId}::uuid AND a.deleted_at IS NULL`;
}

/** The buyer's record of a booking's customer, if any (for `same_as_buyer` from a co applicant). */
export function buyerRecordOf(tx: Transaction, tenantId: string, customerId: string) {
  return recordState(tx, tenantId, { customerId });
}

export type NumberField = "aadhaar" | "pan";

/** Another buyer of the builder holding this fingerprint, soft deleted customers included on purpose (AC-3). */
export type DuplicateHolder = { mobileLast4: string; removed: boolean };

/**
 * The friendly duplicate check before a write (AC-3): a raw read bound to the caller's tenant, since a buyer on another
 * site is outside the site KYC filter. It never counts the person's own record. The unique index stays the real guard.
 */
export async function duplicateBuyer(
  tx: Pick<Transaction, "$queryRaw">,
  tenantId: string,
  field: NumberField,
  index: string,
  selfId: string | null,
): Promise<DuplicateHolder | null> {
  const self = selfId ?? "00000000-0000-0000-0000-000000000000";
  const [row] =
    field === "aadhaar"
      ? await tx.$queryRaw<{ mobile: string; removed: boolean }[]>`
          SELECT c.mobile, c.deleted_at IS NOT NULL AS removed FROM kyc_record r
          JOIN customer c ON c.tenant_id = r.tenant_id AND c.id = r.customer_id
          WHERE r.tenant_id = ${tenantId}::uuid AND r.kind = 'buyer' AND r.aadhaar_index = ${index}
            AND r.id <> ${self}::uuid
          LIMIT 1`
      : await tx.$queryRaw<{ mobile: string; removed: boolean }[]>`
          SELECT c.mobile, c.deleted_at IS NOT NULL AS removed FROM kyc_record r
          JOIN customer c ON c.tenant_id = r.tenant_id AND c.id = r.customer_id
          WHERE r.tenant_id = ${tenantId}::uuid AND r.kind = 'buyer' AND r.pan_index = ${index}
            AND r.id <> ${self}::uuid
          LIMIT 1`;
  return row ? { mobileLast4: row.mobile.slice(-4), removed: row.removed } : null;
}

/**
 * After a duplicate unique violation rolled a save back (AC-3): who holds the number, read in its own short audited
 * transaction (raw SQL never runs outside one). Null if they no longer do.
 */
export function duplicateBuyerMobileLast4(
  ctx: Pick<KycContext, "db" | "access">,
  field: NumberField,
  index: string,
  selfId: string | null,
) {
  return ctx.db.$transaction((tx) => duplicateBuyer(tx, ctx.access.tenantId, field, index, selfId));
}

/** Which number a duplicate unique index guards, or null for any other index. */
export function duplicateFieldOf(index: string | null): NumberField | null {
  if (index === "kyc_record_buyer_aadhaar_key") return "aadhaar";
  if (index === "kyc_record_buyer_pan_key") return "pan";
  return null;
}

/** The values a person save writes, already encrypted; an absent part leaves its columns as they are. */
export type RecordWrite = {
  occupation?: string | null;
  aadhaar?: { cipher: Buffer; last4: string; index: string };
  pan?: { cipher: Buffer; last4: string; index: string } | { form60: true };
  /** A number change or a PAN and Form 60 switch clears the verified stamp in the same write (AC-11). */
  clearStamp: boolean;
};

/**
 * The one conditional update of a person save (AC-14): applies the write and bumps the version only when the record is
 * still at the version the caller read. Null means stale, and nothing was written.
 */
export async function updateRecord(
  tx: Transaction,
  tenantId: string,
  recordId: string,
  expectedVersion: number,
  write: RecordWrite,
): Promise<number | null> {
  const setOccupation = write.occupation !== undefined;
  const setAadhaar = write.aadhaar !== undefined;
  const setPan = write.pan !== undefined;
  const pan = write.pan && "cipher" in write.pan ? write.pan : null;
  const form60 = write.pan !== undefined && "form60" in write.pan;
  const [row] = await tx.$queryRaw<{ version: number }[]>`
    UPDATE kyc_record SET
      occupation = CASE WHEN ${setOccupation}::boolean THEN ${write.occupation ?? null}::text ELSE occupation END,
      aadhaar_cipher = CASE WHEN ${setAadhaar}::boolean THEN ${write.aadhaar?.cipher ?? null}::bytea ELSE aadhaar_cipher END,
      aadhaar_last4 = CASE WHEN ${setAadhaar}::boolean THEN ${write.aadhaar?.last4 ?? null}::text ELSE aadhaar_last4 END,
      aadhaar_index = CASE WHEN ${setAadhaar}::boolean THEN ${write.aadhaar?.index ?? null}::text ELSE aadhaar_index END,
      pan_cipher = CASE WHEN ${setPan}::boolean THEN ${pan?.cipher ?? null}::bytea ELSE pan_cipher END,
      pan_last4 = CASE WHEN ${setPan}::boolean THEN ${pan?.last4 ?? null}::text ELSE pan_last4 END,
      pan_index = CASE WHEN ${setPan}::boolean THEN ${pan?.index ?? null}::text ELSE pan_index END,
      no_pan_form60 = CASE WHEN ${setPan}::boolean THEN ${form60}::boolean ELSE no_pan_form60 END,
      verified_at = CASE WHEN ${write.clearStamp}::boolean THEN NULL ELSE verified_at END,
      verified_by = CASE WHEN ${write.clearStamp}::boolean THEN NULL ELSE verified_by END,
      version = version + 1,
      updated_at = now()
    WHERE tenant_id = ${tenantId}::uuid AND id = ${recordId}::uuid AND version = ${expectedVersion}
    RETURNING version`;
  return row ? row.version : null;
}
