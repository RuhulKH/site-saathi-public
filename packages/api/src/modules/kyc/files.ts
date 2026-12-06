import { randomUUID } from "node:crypto";

import { createScopedClient, type Database, type Transaction } from "@site-saathi/db";
import { fileTypeFromBuffer } from "file-type";

import { customerOfCaller } from "../../access/customers";
import { findInScopeOrThrow } from "../../access/find";
import type { AccessResolver, SiteAccess } from "../../access/resolver";
import { CipherError, decryptField, encryptField, type KycKeys } from "../../lib/crypto";
import { buildFileKey, type FileStore } from "../../lib/storage";
import { commitOnlySuccess } from "../bookings/transaction";
import { FILE_KINDS } from "../files/service";
import { KycDecryptError } from "./errors";
import { fileAad, loadDataKey } from "./keys";
import { ensureBuyerRecord, liveCoApplicant, type RecordState } from "./records";
import { KYC_FILE_MAX_BYTES, slotOpen, type KycDocumentType, type KycPerson } from "./rules";

// KYC photos and PDFs (spec 0017, AC-5 to AC-7). Every byte written to disk is ciphertext under the person's data key,
// bound to its `stored_file` id; the plaintext lives only in this process's memory for one request. KYC `stored_file`
// rows carry a tenant and no site, so they are written and deleted here by raw SQL on the audited transaction, never
// through the scoped client's file class (which adds the call's site).

/** file-type needs at most this many leading bytes to recognise the formats we accept. */
const SNIFF_BYTES = 4100;

/** The file name extension for each type we accept, for `Content-Disposition`. */
export const KYC_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
};

/** Whose slot an upload fills: a person on a booking (staff and admins), or the caller's own buyer record. */
export type KycUploadTarget = { kind: "booking"; bookingId: string; person: KycPerson } | { kind: "self" };

export type KycUploadResult =
  | {
      outcome: "uploaded";
      documentId: string;
      fileId: string;
      uploadedAt: Date;
      version: number;
      /** The stored ciphertext's size, for the log line (never the plaintext's hash). */
      cipherBytes: number;
    }
  | { outcome: "empty" | "too_large" | "unsupported_type" }
  | { outcome: "slot_not_allowed" | "no_co_applicant" | "locked_verified" | "no_customer" };

type Resolved = { record: RecordState & { verified: boolean }; dataKey: Buffer };

/** A one chunk source for `FileStore.put`. */
async function* once(bytes: Uint8Array) {
  yield bytes;
}

async function recordVerified(tx: Transaction, tenantId: string, recordId: string) {
  const [row] = await tx.$queryRaw<{ verified: boolean }[]>`
    SELECT verified_at IS NOT NULL AS verified FROM kyc_record
    WHERE tenant_id = ${tenantId}::uuid AND id = ${recordId}::uuid`;
  return row?.verified ?? false;
}

/**
 * The one conditional update an upload makes to its record (AC-11, AC-14): bumps the version and clears the verified
 * stamp, only while the slot is still open (a PAN or Form 60 switch racing the upload leaves it shut) and, for a
 * customer's own upload, only while unverified. Null when either no longer holds; the row lock orders racing uploads.
 */
async function bumpForUpload(
  tx: Transaction,
  tenantId: string,
  recordId: string,
  type: KycDocumentType,
  lockedWhenVerified: boolean,
) {
  const [row] = await tx.$queryRaw<{ version: number }[]>`
    UPDATE kyc_record SET version = version + 1, verified_at = NULL, verified_by = NULL, updated_at = now()
    WHERE tenant_id = ${tenantId}::uuid AND id = ${recordId}::uuid
      AND (${type} NOT IN ('pan', 'form60') OR (${type} = 'pan' AND pan_cipher IS NOT NULL)
        OR (${type} = 'form60' AND no_pan_form60))
      AND (NOT ${lockedWhenVerified}::boolean OR verified_at IS NULL)
    RETURNING version`;
  return row?.version ?? null;
}

/**
 * Points a slot at its new file (the last upload wins) and deletes the file row it replaces, returning the new
 * document and the replaced file's key, deleted from disk after commit.
 */
async function linkDocument(
  tx: Transaction,
  input: { tenantId: string; recordId: string; type: KycDocumentType; fileId: string },
) {
  const [previous] = await tx.$queryRaw<{ fileId: string; key: string }[]>`
    SELECT d.stored_file_id::text AS "fileId", f.key FROM kyc_document d
    JOIN stored_file f ON f.tenant_id = d.tenant_id AND f.id = d.stored_file_id
    WHERE d.tenant_id = ${input.tenantId}::uuid AND d.kyc_record_id = ${input.recordId}::uuid
      AND d.type = ${input.type}::"KycDocumentType"`;
  const [document] = await tx.$queryRaw<{ id: string; updatedAt: Date }[]>`
    INSERT INTO kyc_document (tenant_id, kyc_record_id, type, stored_file_id)
    VALUES (${input.tenantId}::uuid, ${input.recordId}::uuid, ${input.type}::"KycDocumentType", ${input.fileId}::uuid)
    ON CONFLICT (kyc_record_id, type) DO UPDATE SET stored_file_id = EXCLUDED.stored_file_id, updated_at = now()
    RETURNING id::text AS id, updated_at AS "updatedAt"`;
  if (!document) throw new Error("kyc_document upsert returned no row");
  if (previous) {
    await tx.$executeRaw`
      DELETE FROM stored_file WHERE tenant_id = ${input.tenantId}::uuid AND id = ${previous.fileId}::uuid`;
  }
  return { document, replacedKey: previous?.key ?? null };
}

/**
 * Deletes a person's document of one type and its `stored_file` row (AC-4: a PAN and Form 60 switch), in the caller's
 * transaction. Returns the file key to delete from disk after commit, or null when the slot was empty.
 */
export async function removeDocument(tx: Transaction, tenantId: string, recordId: string, type: KycDocumentType) {
  const [gone] = await tx.$queryRaw<{ fileId: string }[]>`
    DELETE FROM kyc_document
    WHERE tenant_id = ${tenantId}::uuid AND kyc_record_id = ${recordId}::uuid AND type = ${type}::"KycDocumentType"
    RETURNING stored_file_id::text AS "fileId"`;
  if (!gone) return null;
  const [file] = await tx.$queryRaw<{ key: string }[]>`
    DELETE FROM stored_file WHERE tenant_id = ${tenantId}::uuid AND id = ${gone.fileId}::uuid RETURNING key`;
  return file?.key ?? null;
}

/** Deletes replaced or removed KYC files after commit; a failure leaves them to the files sweeper (no row, an hour). */
export async function deleteStoredFiles(store: FileStore, keys: readonly (string | null)[]) {
  await Promise.all(keys.filter((key): key is string => key !== null).map((key) => store.delete(key).catch(() => {})));
}

/**
 * The KYC file service (spec 0017): `POST /kyc/documents` and the decrypted `GET /files/:id`. Built once in the server
 * with the base client, the file store, and the keys, like the files service.
 */
export function createKycFiles({ db, store, keys }: { db: Database; store: FileStore; keys: KycKeys }) {
  /** The upload's scoped client, built from the access the route resolved, as `checkFileAccess` builds one. */
  function scopedFor(access: SiteAccess, requestId: string) {
    return createScopedClient(db, {
      tenantId: access.tenantId,
      siteId: access.siteId,
      userId: access.userId,
      mode: access.mode,
      ownRules: access.ownRules,
      siteCustomersOnly: access.siteCustomersOnly,
      audit: {
        actorType: "user",
        actorId: access.userId,
        superAdmin: access.isSuperAdmin,
        action: access.action,
        requestId,
      },
    });
  }

  /** The person's record and data key, creating a buyer's record when they have none (spec 0017, Upload). */
  async function resolveRecord(
    scoped: Database,
    input: { resolver: AccessResolver; access: SiteAccess; target: KycUploadTarget },
  ): Promise<Resolved | "no_co_applicant" | "no_customer"> {
    const { access, resolver, target } = input;
    let customerId: string | null = null;
    let bookingId: string | null = null;
    if (target.kind === "self") {
      customerId = (await customerOfCaller(resolver, access))?.id ?? null;
      if (!customerId) return "no_customer";
    } else {
      const booking = await findInScopeOrThrow({ db: scoped, access, resolver }, "booking", target.bookingId);
      bookingId = booking.id;
      if (target.person === "buyer") customerId = booking.customerId;
    }
    return scoped.$transaction(async (tx): Promise<Resolved | "no_co_applicant"> => {
      if (customerId) {
        const ensured = await ensureBuyerRecord(tx, { access, kyc: keys }, customerId);
        const dataKey = ensured.dataKey ?? (await loadDataKey(tx, keys.keyring, access.tenantId, ensured.record.id));
        const verified = await recordVerified(tx, access.tenantId, ensured.record.id);
        return { record: { ...ensured.record, verified }, dataKey };
      }
      const coApplicant = await liveCoApplicant(tx, access, bookingId!);
      if (!coApplicant) return "no_co_applicant";
      const dataKey = await loadDataKey(tx, keys.keyring, access.tenantId, coApplicant.record.id);
      const verified = await recordVerified(tx, access.tenantId, coApplicant.record.id);
      return { record: { ...coApplicant.record, verified }, dataKey };
    });
  }

  return {
    /**
     * One KYC upload (AC-5, AC-11, AC-14): checks the type by file signature, resolves the person's record (creating a
     * buyer's), checks the slot, encrypts the bytes in memory with the person's data key, and writes only ciphertext
     * through `FileStore.put`. Then one audited transaction inserts the `stored_file` row, points the slot at it,
     * deletes the replaced row, and bumps the record's version, clearing its stamp. The replaced file is deleted after
     * commit, the new one on rollback. The route has already checked access, the rate limit, and the upload slots.
     */
    async upload(input: {
      resolver: AccessResolver;
      access: SiteAccess;
      requestId: string;
      target: KycUploadTarget;
      type: KycDocumentType;
      bytes: Buffer;
    }): Promise<KycUploadResult> {
      const { access, type, bytes } = input;
      if (bytes.byteLength === 0) return { outcome: "empty" };
      if (bytes.byteLength > KYC_FILE_MAX_BYTES) return { outcome: "too_large" };
      const detected = await fileTypeFromBuffer(bytes.subarray(0, SNIFF_BYTES));
      const mimes: readonly string[] = FILE_KINDS.kyc_document.mimes;
      if (!detected || !mimes.includes(detected.mime)) return { outcome: "unsupported_type" };

      const scoped = scopedFor(access, input.requestId);
      const resolved = await resolveRecord(scoped, input);
      if (typeof resolved === "string") return { outcome: resolved };
      const self = input.target.kind === "self";
      if (self && resolved.record.verified) return { outcome: "locked_verified" };
      const open = { hasPan: resolved.record.panIndex !== null, noPanForm60: resolved.record.noPanForm60 };
      if (!slotOpen(type, open)) return { outcome: "slot_not_allowed" };

      const fileId = randomUUID();
      const key = buildFileKey({ tenantId: access.tenantId, kind: "kyc_document", id: fileId, ext: "bin" });
      const cipher = encryptField(resolved.dataKey, bytes, fileAad(fileId));
      const written = await store.put(key, once(cipher));

      let replacedKey: string | null = null;
      let result: KycUploadResult;
      try {
        ({ result } = await commitOnlySuccess<KycUploadResult>(scoped, async (tx, rollback) => {
          const recordId = resolved.record.id;
          const version = await bumpForUpload(tx, access.tenantId, recordId, type, self);
          if (version === null) {
            return rollback({
              outcome:
                self && (await recordVerified(tx, access.tenantId, recordId)) ? "locked_verified" : "slot_not_allowed",
            });
          }
          await tx.$executeRaw`
            INSERT INTO stored_file (id, key, kind, size, mime, sha256, tenant_id, site_id, created_by)
            VALUES (${fileId}::uuid, ${key}, 'kyc_document', ${written.size}, ${detected.mime}, ${written.sha256},
              ${access.tenantId}::uuid, NULL, ${access.userId})`;
          const linked = await linkDocument(tx, { tenantId: access.tenantId, recordId, type, fileId });
          replacedKey = linked.replacedKey;
          return {
            result: {
              outcome: "uploaded",
              documentId: linked.document.id,
              fileId,
              uploadedAt: linked.document.updatedAt,
              version,
              cipherBytes: written.size,
            },
            changed: [],
          };
        }));
      } catch (error) {
        await deleteStoredFiles(store, [key]);
        throw error;
      }
      await deleteStoredFiles(store, result.outcome === "uploaded" ? [replacedKey] : [key]);
      return result;
    },

    /**
     * A KYC file's plaintext for `GET /files/:id` (AC-6): the ciphertext read from the store, decrypted with its
     * record's data key and bound to its own file id. Throws `KycDecryptError` (`erased` when the key is gone).
     */
    async open(file: { id: string; key: string; tenantId: string }, recordId: string): Promise<Buffer> {
      const cipher = Buffer.from(await new Response(await store.getStream(file.key)).arrayBuffer());
      const dataKey = await db.$transaction((tx) => loadDataKey(tx, keys.keyring, file.tenantId, recordId));
      try {
        return decryptField(dataKey, cipher, fileAad(file.id));
      } catch (error) {
        if (error instanceof CipherError) throw new KycDecryptError(recordId, error.reason);
        throw error;
      }
    },
  };
}

export type KycFiles = ReturnType<typeof createKycFiles>;
