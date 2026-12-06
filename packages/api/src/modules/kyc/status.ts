import type { Transaction } from "@site-saathi/db";

import {
  bookingKycStatus,
  personKycStatus,
  type KycDocumentType,
  type KycPerson,
  type KycStatus,
  type PersonKycFacts,
} from "./rules";

type FactsRow = {
  person: KycPerson;
  recordId: string | null;
  address: string | null;
  hasAadhaar: boolean;
  hasPan: boolean;
  noPanForm60: boolean;
  verified: boolean;
  documents: KycDocumentType[];
  consent: boolean;
};

/** One person's completeness facts (AC-10), with their record id (null for a buyer with no KYC yet). */
export type PersonFacts = { person: KycPerson; recordId: string | null; facts: PersonKycFacts };

/**
 * The completeness facts of a booking's buyer and live co applicant (spec 0017, AC-10), by raw SQL bound to the
 * caller's tenant, so a caller whose own rules would hide a KYC row (a broker, a land owner) still gets the status
 * alone. Ids, flags, and document types only: never a number, a name, or a cipher.
 */
export async function kycFactsForBooking(
  tx: Pick<Transaction, "$queryRaw">,
  tenantId: string,
  bookingId: string,
): Promise<PersonFacts[]> {
  const rows = await tx.$queryRaw<FactsRow[]>`
    WITH people AS (
      SELECT 'buyer'::text AS person, cu.address, r.id AS record_id
      FROM booking b
      JOIN customer cu ON cu.tenant_id = b.tenant_id AND cu.id = b.customer_id
      LEFT JOIN kyc_record r ON r.tenant_id = b.tenant_id AND r.customer_id = b.customer_id
      WHERE b.tenant_id = ${tenantId}::uuid AND b.id = ${bookingId}::uuid
      UNION ALL
      SELECT 'co_applicant'::text, ca.address, ca.kyc_record_id
      FROM booking_co_applicant ca
      WHERE ca.tenant_id = ${tenantId}::uuid AND ca.booking_id = ${bookingId}::uuid AND ca.deleted_at IS NULL
    )
    SELECT p.person, p.record_id::text AS "recordId", p.address,
      r.aadhaar_last4 IS NOT NULL AS "hasAadhaar", r.pan_last4 IS NOT NULL AS "hasPan",
      coalesce(r.no_pan_form60, false) AS "noPanForm60", r.verified_at IS NOT NULL AS verified,
      coalesce((SELECT array_agg(d.type::text) FROM kyc_document d WHERE d.kyc_record_id = r.id), '{}') AS documents,
      EXISTS (SELECT 1 FROM kyc_consent c WHERE c.kyc_record_id = r.id AND c.withdrawn_at IS NULL) AS consent
    FROM people p
    LEFT JOIN kyc_record r ON r.tenant_id = ${tenantId}::uuid AND r.id = p.record_id`;
  return rows.map((row) => ({
    person: row.person,
    recordId: row.recordId,
    facts: {
      hasAddress: Boolean(row.address?.trim()),
      hasAadhaar: row.hasAadhaar,
      hasPan: row.hasPan,
      noPanForm60: row.noPanForm60,
      documents: new Set(row.documents),
      hasActiveConsent: row.consent,
      verified: row.verified,
    },
  }));
}

/**
 * A booking's KYC status for every `booking.view` holder (AC-10): the lowest of its buyer's and live co applicant's,
 * computed on every read and never stored. Run it on the read's own transaction.
 */
export async function kycStatusForBooking(
  tx: Pick<Transaction, "$queryRaw">,
  tenantId: string,
  bookingId: string,
): Promise<KycStatus> {
  const people = await kycFactsForBooking(tx, tenantId, bookingId);
  const statusOf = (person: KycPerson) => {
    const found = people.find((entry) => entry.person === person);
    return found ? personKycStatus(found.facts).status : undefined;
  };
  return bookingKycStatus(statusOf("buyer") ?? null, statusOf("co_applicant"));
}
