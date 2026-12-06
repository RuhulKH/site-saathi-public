import type { Database } from "@site-saathi/db";

import { masterKeyOf, wrapKey, type Keyring } from "../../lib/crypto";
import { unwrapStored } from "./keys";

/** Data keys moved per batch (spec 0017, Encryption: Rewrap). */
export const REWRAP_BATCH_SIZE = 200;

export type RewrapReport = {
  /** Keys now wrapped under the active master key. */
  moved: number;
  /** Keys that could not be unwrapped (their master key is not in this keyring, or it is the wrong key). */
  failed: number;
  /** Keys still on another master key after this run: `failed` plus any a concurrent run or write left behind. */
  remaining: number;
};

/**
 * Moves every KYC data key to the active master key without touching a number or a file (AC-18): in batches, unwrap
 * with the key's own master key, wrap with the active one, and write it back only if the row still names the old id,
 * so running it twice, or again after a crash, is harmless. Reads and writes `kyc_data_key` only; reports counts,
 * never key material. An old master key may leave `KYC_MASTER_KEYS` only once a run reports `remaining: 0`.
 */
export async function rewrapDataKeys(
  db: Pick<Database, "$queryRaw" | "$executeRaw">,
  keyring: Keyring,
  { batchSize = REWRAP_BATCH_SIZE }: { batchSize?: number } = {},
): Promise<RewrapReport> {
  const active = masterKeyOf(keyring, keyring.activeId);
  if (!active) throw new Error("the active master key is not in the keyring");
  let moved = 0;
  let failed = 0;
  let after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const rows = await db.$queryRaw<{ recordId: string; kekId: string; wrapped: Uint8Array }[]>`
      SELECT kyc_record_id::text AS "recordId", kek_id AS "kekId", wrapped_key AS wrapped
      FROM kyc_data_key
      WHERE kek_id <> ${keyring.activeId} AND kyc_record_id > ${after}::uuid
      ORDER BY kyc_record_id
      LIMIT ${batchSize}`;
    if (rows.length === 0) break;
    for (const row of rows) {
      let dataKey: Buffer;
      try {
        dataKey = unwrapStored(keyring, row);
      } catch {
        failed += 1;
        continue;
      }
      const rewrapped = wrapKey(active, dataKey, row.recordId, keyring.activeId);
      moved += await db.$executeRaw`
        UPDATE kyc_data_key SET wrapped_key = ${rewrapped}, kek_id = ${keyring.activeId}, rewrapped_at = now()
        WHERE kyc_record_id = ${row.recordId}::uuid AND kek_id = ${row.kekId}`;
    }
    after = rows.at(-1)!.recordId;
  }
  const [left] = await db.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS count FROM kyc_data_key WHERE kek_id <> ${keyring.activeId}`;
  return { moved, failed, remaining: left?.count ?? 0 };
}
