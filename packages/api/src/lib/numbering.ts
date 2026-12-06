import type { Transaction } from "@site-saathi/db";

/**
 * The next gap free number for a tenant and scope (spec 0003). Call it inside the payment or
 * booking transaction, as its last statement before commit: the sequence row stays locked until
 * commit, so callers on one scope queue, and a rollback hands the number back with no gap.
 * Scopes are per site and financial year (#7 names them, for example `receipt:<site_id>:2026-27`).
 */
export async function nextNumber(
  tx: Transaction,
  { tenantId, scope }: { tenantId: string; scope: string },
): Promise<bigint> {
  const [row] = await tx.$queryRaw<{ value: bigint }[]>`
    INSERT INTO number_sequence (tenant_id, scope, next_value)
    VALUES (${tenantId}::uuid, ${scope}, 2)
    ON CONFLICT (tenant_id, scope)
    DO UPDATE SET next_value = number_sequence.next_value + 1, updated_at = now()
    RETURNING next_value - 1 AS value`;
  if (!row) throw new Error("nextNumber: the sequence returned no row");
  return row.value;
}
