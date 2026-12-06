// The sample customer's KYC (spec 0017, Seed): an Aadhaar and a PAN made up to pass the format and check digit rules,
// encrypted with this machine's KYC keys through the same record helpers the KYC module uses, inside the seed's audited
// transaction. No photos and no consent, so the sample stays incomplete. Only while the customer has no numbers yet,
// so a rerun (or an admin's own entry) is left alone.
import { encryptField, fingerprint, parseKycKeys, type KycKeys } from "@site-saathi/api/lib/crypto/index";
import { loadDataKey, numberAad } from "@site-saathi/api/modules/kyc/keys";
import { ensureBuyerRecord, updateRecord } from "@site-saathi/api/modules/kyc/records";
import { lastFourOf, verhoeffCheckDigit } from "@site-saathi/api/modules/kyc/rules";
import type { Transaction } from "@site-saathi/db";

/** Made up numbers: they pass the checks, and belong to nobody. */
export const SAMPLE_KYC = {
  aadhaar: `98765432101${verhoeffCheckDigit("98765432101")}`,
  pan: "ABCPS1234K",
  occupation: "Salaried",
} as const;

/**
 * This machine's KYC keys for the seed, parsed once before it writes anything (spec 0018, AC-19): null when they are
 * missing or malformed, so the seed skips its KYC parts rather than fail partway, after a commit.
 */
export function seedKycKeysOf(env: Parameters<typeof parseKycKeys>[0]): KycKeys | null {
  try {
    return parseKycKeys(env);
  } catch {
    return null;
  }
}

/**
 * The keys the seed's procedure callers carry when this machine's are unusable. Prices, plans, and launches never touch
 * KYC; were one to try, wrapping a data key under the empty keyring would throw rather than encrypt.
 */
export const SEED_NO_KYC_KEYS: KycKeys = { keyring: { activeId: "none", keys: new Map() }, indexKey: Buffer.alloc(0) };

/** Gives the sample customer (by mobile) a KYC record with the sample numbers. Returns the records it wrote. */
export async function seedSampleKyc(
  tx: Transaction,
  { tenantId, customerMobile, keys }: { tenantId: string; customerMobile: string; keys: KycKeys },
): Promise<{ kycRows: number }> {
  const [customer] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM customer
    WHERE tenant_id = ${tenantId}::uuid AND mobile = ${customerMobile} AND deleted_at IS NULL`;
  if (!customer) return { kycRows: 0 };
  const { record, dataKey } = await ensureBuyerRecord(tx, { access: { tenantId }, kyc: keys }, customer.id);
  if (record.aadhaarIndex !== null || record.panIndex !== null || record.noPanForm60) return { kycRows: 0 };
  const key = dataKey ?? (await loadDataKey(tx, keys.keyring, tenantId, record.id));
  const version = await updateRecord(tx, tenantId, record.id, record.version, {
    occupation: SAMPLE_KYC.occupation,
    aadhaar: {
      cipher: encryptField(key, SAMPLE_KYC.aadhaar, numberAad(record.id, "aadhaar")),
      last4: lastFourOf(SAMPLE_KYC.aadhaar),
      index: fingerprint(keys.indexKey, "aadhaar", tenantId, SAMPLE_KYC.aadhaar),
    },
    pan: {
      cipher: encryptField(key, SAMPLE_KYC.pan, numberAad(record.id, "pan")),
      last4: lastFourOf(SAMPLE_KYC.pan),
      index: fingerprint(keys.indexKey, "pan", tenantId, SAMPLE_KYC.pan),
    },
    clearStamp: false,
  });
  return { kycRows: version === null ? 0 : 1 };
}
