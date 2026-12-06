import type { Transaction } from "@site-saathi/db";

import { kycBasicsOf, type KycBasic } from "../launches/rules";

/**
 * What each buyer still lacks of the KYC basics a launch fee needs (spec 0018, AC-12): an address, an Aadhaar on their
 * buyer record, and a consent with no withdrawal. One raw read bound to the tenant that never decrypts anything: it
 * asks only whether the cipher is there. The registrations list (a page at a time), `recordFee`, and
 * `registrations.mine` all read through it. A customer id it does not find is missing everything.
 */
export async function readKycBasics(
  tx: Pick<Transaction, "$queryRaw">,
  tenantId: string,
  customerIds: readonly string[],
): Promise<Map<string, KycBasic[]>> {
  if (customerIds.length === 0) return new Map();
  const rows = await tx.$queryRaw<
    { id: string; address: string | null; hasAadhaar: boolean; consentActive: boolean }[]
  >`
    SELECT c.id::text AS id, c.address, coalesce(r.aadhaar_cipher IS NOT NULL, false) AS "hasAadhaar",
      EXISTS (
        SELECT 1 FROM kyc_consent k
        WHERE k.tenant_id = c.tenant_id AND k.kyc_record_id = r.id AND k.withdrawn_at IS NULL
      ) AS "consentActive"
    FROM customer c
    LEFT JOIN kyc_record r ON r.tenant_id = c.tenant_id AND r.customer_id = c.id AND r.kind = 'buyer'
    WHERE c.tenant_id = ${tenantId}::uuid AND c.id = ANY(${[...customerIds]}::uuid[])`;
  const basics = new Map(rows.map((row) => [row.id, kycBasicsOf(row)]));
  return new Map(
    customerIds.map((id) => [
      id,
      basics.get(id) ?? kycBasicsOf({ address: null, hasAadhaar: false, consentActive: false }),
    ]),
  );
}
