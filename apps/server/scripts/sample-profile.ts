// The sample site's profile (spec 0012, AC-20): its address and location, land, the three fixed approvals, and two
// owners, written inside the seed's audited transaction. A card is filled only while it is still empty, an approval
// only where the site has no live one of its kind, and the owners only while none are listed, so a rerun (or an
// admin's edit since) changes nothing.
import type { Transaction } from "@site-saathi/db";

/** Aladdin Park's address, location, and land, as the profile cards hold them. */
export const SAMPLE_PROFILE = {
  address: {
    line: "Survey No. 214, Sanand Road",
    locality: "Sanathal",
    taluka: "Sanand",
    district: "Ahmedabad",
    state: "GJ",
    pin: "382210",
  },
  location: { lat: "22.985700", lng: "72.464400" },
  totalAreaSqft: "105000.00",
  surveyNumbers: ["214", "215/A", "215/B"],
} as const;

/**
 * The fixed approvals, issued in 2025. RERA stays valid for 5 years from the day the seed runs, so the sample site
 * never trips the expiry warnings of the launch check.
 */
export const SAMPLE_APPROVALS = [
  { kind: "rera", number: "PR/GJ/AHMEDABAD/SANAND/AUDA/RAA14215/010625", issuedOn: "2025-06-01", validYears: 5 },
  { kind: "na_order", number: "NA/SANAND/SR-214/2025", issuedOn: "2025-02-14", validYears: null },
  { kind: "layout_approval", number: "AUDA/LAYOUT/2025/0318", issuedOn: "2025-04-22", validYears: null },
] as const;

/** The two owners' shares: the sample land owner, who approves reserved plot requests, and the sample partner. */
export const SAMPLE_OWNER_SHARES = {
  landOwner: { sharePct: "60.00", canApproveReserved: true },
  partner: { sharePct: "40.00", canApproveReserved: false },
} as const;

/**
 * Fills the site's empty profile cards, adds each fixed approval the site has no live row of, and lists the two
 * owners while the site has none. Both owners must already be land owners on the site. Returns what it wrote.
 */
export async function seedSampleProfile(
  tx: Transaction,
  { tenantId, siteId, owners }: { tenantId: string; siteId: string; owners: { landOwner: string; partner: string } },
): Promise<{ cardRows: number; approvalRows: number; ownerRows: number }> {
  const { address, location } = SAMPLE_PROFILE;
  let cardRows = await tx.$executeRaw`
  UPDATE site SET address_line = ${address.line}, address_locality = ${address.locality},
    address_taluka = ${address.taluka}, address_district = ${address.district}, address_state = ${address.state},
    address_pin = ${address.pin}, lat = ${location.lat}::numeric, lng = ${location.lng}::numeric
  WHERE id = ${siteId}::uuid AND tenant_id = ${tenantId}::uuid AND address_line IS NULL AND address_locality IS NULL
    AND address_taluka IS NULL AND address_district IS NULL AND address_state IS NULL AND address_pin IS NULL
    AND lat IS NULL`;
  cardRows += await tx.$executeRaw`
  UPDATE site SET total_area_sqft = ${SAMPLE_PROFILE.totalAreaSqft}::numeric,
    survey_numbers = ${[...SAMPLE_PROFILE.surveyNumbers]}::text[]
  WHERE id = ${siteId}::uuid AND tenant_id = ${tenantId}::uuid AND total_area_sqft IS NULL
    AND survey_numbers = '{}'`;

  let approvalRows = 0;
  for (const approval of SAMPLE_APPROVALS) {
    // Today in India from the Postgres clock, as the profile reads it (spec 0012, Value sourcing).
    approvalRows += await tx.$executeRaw`
    INSERT INTO site_approval (tenant_id, site_id, kind, number, issued_on, expires_on)
    VALUES (${tenantId}::uuid, ${siteId}::uuid, ${approval.kind}::"SiteApprovalKind", ${approval.number},
      ${approval.issuedOn}::date,
      ((now() AT TIME ZONE 'Asia/Kolkata')::date + make_interval(years => ${approval.validYears}::int))::date)
    ON CONFLICT (site_id, kind) WHERE kind <> 'other' AND deleted_at IS NULL DO NOTHING`;
  }

  const listed = [
    { userId: owners.landOwner, ...SAMPLE_OWNER_SHARES.landOwner },
    { userId: owners.partner, ...SAMPLE_OWNER_SHARES.partner },
  ];
  // One statement, so the shares total 100.00 whenever site_owner_shares_total checks them at commit.
  const ownerRows = await tx.$executeRaw`
  INSERT INTO site_owner (tenant_id, site_id, user_id, share_pct, can_approve_reserved)
  SELECT ${tenantId}::uuid, ${siteId}::uuid, o.user_id, o.share_pct, o.can_approve_reserved
  FROM unnest(
    ${listed.map((owner) => owner.userId)}::text[],
    ${listed.map((owner) => owner.sharePct)}::numeric[],
    ${listed.map((owner) => owner.canApproveReserved)}::boolean[]
  ) AS o(user_id, share_pct, can_approve_reserved)
  WHERE NOT EXISTS (SELECT 1 FROM site_owner WHERE site_id = ${siteId}::uuid AND deleted_at IS NULL)`;

  return { cardRows, approvalRows, ownerRows };
}
