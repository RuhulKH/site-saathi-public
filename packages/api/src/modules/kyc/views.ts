import { findInScopeOrThrow } from "../../access/find";
import { userNames } from "../../access/users";
import { buyerRecordOf, liveCoApplicant, logKyc, requireAllMode, type KycContext } from "./records";
import type { KycDocumentType } from "./rules";
import type { ViewLogInput } from "./schema";

/** One opening of a person's KYC photo (AC-7): who, when, which document. */
export type KycView = {
  at: Date;
  viewer: { id: string; name: string | null; superAdmin: boolean };
  documentType: KycDocumentType;
};

/**
 * `kyc.viewLog` (AC-7): the Viewed by list on a person's card, for builder admins and the super admin
 * (`customer.view_kyc_documents` mode `all`), newest first, a page at a time by `seq`. Read from the person's
 * `kyc.document_viewed` entries by raw SQL bound to the caller's tenant, on the existing
 * `(tenant_id, entity_type, entity_id, seq)` index.
 */
export async function viewLog(
  ctx: KycContext,
  input: ViewLogInput,
): Promise<{ views: KycView[]; nextCursor: bigint | null }> {
  requireAllMode(ctx.access);
  const booking = await findInScopeOrThrow(ctx, "booking", input.bookingId);
  const { tenantId } = ctx.access;
  const cursor = input.cursor ?? null;
  const rows = await ctx.db.$transaction(async (tx) => {
    const record =
      input.person === "buyer"
        ? await buyerRecordOf(tx, tenantId, booking.customerId)
        : ((await liveCoApplicant(tx, ctx.access, booking.id))?.record ?? null);
    if (!record) return [];
    return tx.$queryRaw<
      { seq: bigint; at: Date; viewerId: string; superAdmin: boolean; documentType: KycDocumentType }[]
    >`
      SELECT seq, recorded_at AS at, actor_id AS "viewerId", actor_super_admin AS "superAdmin", reason AS "documentType"
      FROM audit_event
      WHERE tenant_id = ${tenantId}::uuid AND entity_type = 'kyc_record' AND entity_id = ${record.id}
        AND action = 'kyc.document_viewed' AND (${cursor}::bigint IS NULL OR seq < ${cursor}::bigint)
      ORDER BY seq DESC
      LIMIT ${input.limit + 1}`;
  });
  const page = rows.slice(0, input.limit);
  const names = await userNames(
    ctx.resolver,
    page.map((row) => row.viewerId),
  );
  logKyc(ctx, { action: "kyc.viewLog", bookingId: booking.id, person: input.person });
  return {
    views: page.map((row) => ({
      at: row.at,
      viewer: { id: row.viewerId, name: names.get(row.viewerId) ?? null, superAdmin: row.superAdmin },
      documentType: row.documentType,
    })),
    nextCursor: rows.length > input.limit ? (page.at(-1)?.seq ?? null) : null,
  };
}
