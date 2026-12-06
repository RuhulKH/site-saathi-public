import { findInScopeOrThrow } from "../../access/find";
import { commitOnlySuccess } from "../bookings/transaction";
import { personOfBooking, type PersonKyc } from "./read";
import { logKyc, requireAllMode, type KycContext } from "./records";
import { personKycStatus, type MissingItem } from "./rules";
import type { VerifyInput } from "./schema";
import { kycFactsForBooking } from "./status";

export type VerifyResult =
  { outcome: "verified"; kyc: PersonKyc } | { outcome: "not_complete"; missing: MissingItem[] } | { outcome: "stale" };

/**
 * `kyc.verify` (AC-11, AC-14): builder admins and site staff stamp a complete person's KYC verified after seeing the
 * original cards. Completeness is computed from the rows inside the transaction, and one conditional update stamps
 * only at the version the caller read, so an upload, number change, consent, or withdrawal racing the stamp leaves
 * one side `stale`. A co applicant removed meanwhile is `stale` too.
 */
export async function verify(ctx: KycContext, input: VerifyInput): Promise<VerifyResult> {
  requireAllMode(ctx.access);
  const booking = await findInScopeOrThrow(ctx, "booking", input.bookingId);
  const { tenantId, userId } = ctx.access;
  let recordId: string | undefined;
  type Committed = { outcome: "verified" } | Exclude<VerifyResult, { kyc: PersonKyc }>;
  const { result } = await commitOnlySuccess<Committed>(ctx.db, async (tx, rollback) => {
    const people = await kycFactsForBooking(tx, tenantId, booking.id);
    const entry = people.find((candidate) => candidate.person === input.person);
    if (!entry) return rollback({ outcome: "stale" });
    const { missing } = personKycStatus(entry.facts);
    if (missing.length > 0 || entry.recordId === null) return rollback({ outcome: "not_complete", missing });
    recordId = entry.recordId;
    const [stamped] = await tx.$queryRaw<{ version: number }[]>`
      UPDATE kyc_record SET verified_at = now(), verified_by = ${userId}, version = version + 1, updated_at = now()
      WHERE tenant_id = ${tenantId}::uuid AND id = ${entry.recordId}::uuid AND version = ${input.expectedVersion}
      RETURNING version`;
    if (!stamped) return rollback({ outcome: "stale" });
    return { result: { outcome: "verified" }, changed: [] };
  });
  logKyc(ctx, { action: "kyc.verify", outcome: result.outcome, bookingId: booking.id, person: input.person, recordId });
  if (result.outcome !== "verified") return result;
  const kyc = await personOfBooking(ctx, booking, input.person);
  if (!kyc) throw new Error("the verified person is missing right after the stamp");
  return { outcome: "verified", kyc };
}
