import type { Database, Transaction } from "@site-saathi/db";

import { CipherError, masterKeyOf, newDataKey, unwrapKey, wrapKey, type Keyring } from "../../lib/crypto";
import { KycDecryptError } from "./errors";

// A person's data key (spec 0017, Encryption). `kyc_data_key` is the secret class: never reachable through the scoped
// client, so these raw statements are the only way in, run on the call's audited transaction with the tenant bound
// from the resolved access. The unwrapped key lives only in memory for one call.

type RawSql = Pick<Transaction, "$queryRaw" | "$executeRaw">;

/** The additional data binding a number to its record and field, so a cipher copied elsewhere fails to decrypt. */
export function numberAad(recordId: string, field: "aadhaar" | "pan") {
  return `kyc_record:${recordId}:${field}`;
}

/** The additional data binding a KYC file's bytes to its `stored_file` row. */
export function fileAad(storedFileId: string) {
  return `kyc_file:${storedFileId}`;
}

/** One stored data key, as read back. */
export type StoredDataKey = { recordId: string; kekId: string; wrapped: Uint8Array };

/**
 * Makes a fresh data key for a new `kyc_record` and stores it wrapped under the active master key, in the transaction
 * that creates the record, so a record never exists without its key. Returns the key for the rest of the call.
 */
export async function createDataKey(tx: RawSql, keyring: Keyring, tenantId: string, recordId: string) {
  const dataKey = newDataKey();
  const kek = masterKeyOf(keyring, keyring.activeId);
  if (!kek) throw new KycDecryptError(recordId, "unknown_kek");
  const wrapped = wrapKey(kek, dataKey, recordId, keyring.activeId);
  await tx.$executeRaw`
    INSERT INTO kyc_data_key (kyc_record_id, tenant_id, wrapped_key, kek_id)
    VALUES (${recordId}::uuid, ${tenantId}::uuid, ${wrapped}, ${keyring.activeId})`;
  return dataKey;
}

/** Unwraps one stored data key with this server's keyring; throws `KycDecryptError` naming why it cannot. */
export function unwrapStored(keyring: Keyring, stored: StoredDataKey) {
  const kek = masterKeyOf(keyring, stored.kekId);
  if (!kek) throw new KycDecryptError(stored.recordId, "unknown_kek");
  try {
    return unwrapKey(kek, stored.wrapped, stored.recordId, stored.kekId);
  } catch (error) {
    if (error instanceof CipherError) throw new KycDecryptError(stored.recordId, error.reason);
    throw error;
  }
}

/**
 * A record's data key, unwrapped (spec 0017): read by raw SQL bound to the caller's tenant. A missing row means the
 * person was erased (#42), reported as `erased`.
 */
export async function loadDataKey(tx: RawSql, keyring: Keyring, tenantId: string, recordId: string) {
  const [row] = await tx.$queryRaw<{ wrapped: Uint8Array; kekId: string }[]>`
    SELECT wrapped_key AS wrapped, kek_id AS "kekId" FROM kyc_data_key
    WHERE tenant_id = ${tenantId}::uuid AND kyc_record_id = ${recordId}::uuid`;
  if (!row) throw new KycDecryptError(recordId, "erased");
  return unwrapStored(keyring, { recordId, kekId: row.kekId, wrapped: row.wrapped });
}

/**
 * The oldest stored data key of each master key id in use, for the startup check (AC-18). No rows when the table does
 * not exist yet (the server starting before the kyc migration has run).
 */
export async function storedKeySamples(db: Pick<Database, "$queryRaw">): Promise<StoredDataKey[]> {
  const [table] = await db.$queryRaw<{ present: boolean }[]>`
    SELECT to_regclass('public.kyc_data_key') IS NOT NULL AS present`;
  if (!table?.present) return [];
  return db.$queryRaw<StoredDataKey[]>`
    SELECT DISTINCT ON (kek_id) kyc_record_id::text AS "recordId", kek_id AS "kekId", wrapped_key AS wrapped
    FROM kyc_data_key ORDER BY kek_id, created_at, kyc_record_id`;
}

export type KeyringCheck =
  | { ok: true; keyIdsInUse: string[] }
  | { ok: false; reason: "self_test_failed" | "kek_unknown" | "unwrap_failed"; keyIds: string[] };

/**
 * The startup check (AC-18), given one stored key per master key id in use: the active key wraps and unwraps a random
 * key, every id in use is in the keyring, and each sample unwraps. Ids and reason codes only, never key material.
 */
export function checkKeyring(keyring: Keyring, samples: readonly StoredDataKey[]): KeyringCheck {
  try {
    const probe = newDataKey();
    const kek = masterKeyOf(keyring, keyring.activeId);
    if (
      !kek ||
      !unwrapKey(kek, wrapKey(kek, probe, "startup", keyring.activeId), "startup", keyring.activeId).equals(probe)
    ) {
      return { ok: false, reason: "self_test_failed", keyIds: [keyring.activeId] };
    }
  } catch {
    return { ok: false, reason: "self_test_failed", keyIds: [keyring.activeId] };
  }
  const unknown = samples.filter((sample) => !keyring.keys.has(sample.kekId)).map((sample) => sample.kekId);
  if (unknown.length > 0) return { ok: false, reason: "kek_unknown", keyIds: unknown };
  const failed = samples
    .filter((sample) => {
      try {
        unwrapStored(keyring, sample);
        return false;
      } catch {
        return true;
      }
    })
    .map((sample) => sample.kekId);
  if (failed.length > 0) return { ok: false, reason: "unwrap_failed", keyIds: failed };
  return { ok: true, keyIdsInUse: samples.map((sample) => sample.kekId) };
}
