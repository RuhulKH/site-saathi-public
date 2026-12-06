import type { Transaction } from "@site-saathi/db";

import { CipherError, decryptField, type Keyring } from "../../lib/crypto";
import { KycDecryptError } from "./errors";
import { loadDataKey, numberAad } from "./keys";

/**
 * A person's full Aadhaar and PAN, decrypted on the server (AC-2). The only path to a full number: no screen and no API
 * answer ever carries one. #33 calls it to print the agreement; in #19 only tests do. Run it on a transaction bound to
 * the caller's tenant; a missing data key throws `KycDecryptError` `erased`.
 */
export async function readKycNumbers(
  tx: Pick<Transaction, "$queryRaw" | "$executeRaw">,
  keyring: Keyring,
  tenantId: string,
  recordId: string,
): Promise<{ aadhaar: string | null; pan: string | null }> {
  const [row] = await tx.$queryRaw<{ aadhaar: Uint8Array | null; pan: Uint8Array | null }[]>`
    SELECT aadhaar_cipher AS aadhaar, pan_cipher AS pan FROM kyc_record
    WHERE tenant_id = ${tenantId}::uuid AND id = ${recordId}::uuid`;
  if (!row) throw new KycDecryptError(recordId, "erased");
  if (!row.aadhaar && !row.pan) return { aadhaar: null, pan: null };
  const key = await loadDataKey(tx, keyring, tenantId, recordId);
  const open = (cipher: Uint8Array | null, field: "aadhaar" | "pan") => {
    if (!cipher) return null;
    try {
      return decryptField(key, cipher, numberAad(recordId, field)).toString("utf8");
    } catch (error) {
      if (error instanceof CipherError) throw new KycDecryptError(recordId, error.reason);
      throw error;
    }
  };
  return { aadhaar: open(row.aadhaar, "aadhaar"), pan: open(row.pan, "pan") };
}
