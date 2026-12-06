// The sample site's set aside plots and one open request (spec 0014, AC-23), so Plots and Requests show the feature
// after `db:seed`. Written inside the seed's audited transaction through the same statements the services use (the
// conditional plot write from Available, then the request insert), and only while no plot of the site is set
// aside, so a rerun (or an admin's change since) leaves the site alone.
import type { Transaction } from "@site-saathi/db";

import { fieldsOf, type SetAsideTarget } from "@site-saathi/api/modules/plots/set-aside-rules";

/** What the five Available plots with the highest sort order become, in that order. */
type SampleTarget =
  | { status: "reserved"; reason: "vip" | "future_price_hike" }
  | { status: "owner_share"; owner: "landOwner" | "partner" }
  | { status: "not_for_sale" };

export const SAMPLE_SET_ASIDE: readonly SampleTarget[] = [
  { status: "reserved", reason: "vip" },
  { status: "reserved", reason: "future_price_hike" },
  { status: "owner_share", owner: "landOwner" },
  { status: "owner_share", owner: "partner" },
  { status: "not_for_sale" },
];

/** The open request's note, from the sample customer on the VIP plot. */
export const SAMPLE_REQUEST_NOTE = "Near our family plot, please consider us.";

/**
 * Sets aside the five Available plots of the site with the highest `sort_order` (Reserved VIP, Reserved Future price
 * hike, Owner share for each of the two owners, Not for sale) and leaves one open request from the sample customer on
 * the VIP plot. Does nothing when any plot is already set aside, or when the site has fewer than five Available plots
 * or the two owners are not listed. Returns the rows it wrote.
 */
export async function seedSampleSetAside(
  tx: Transaction,
  {
    tenantId,
    siteId,
    owners,
    customerUserId,
  }: { tenantId: string; siteId: string; owners: { landOwner: string; partner: string }; customerUserId: string },
): Promise<{ setAsideRows: number; requestRows: number }> {
  const none = { setAsideRows: 0, requestRows: 0 };
  const [already] = await tx.$queryRaw<{ found: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM plot WHERE site_id = ${siteId}::uuid AND tenant_id = ${tenantId}::uuid
        AND status IN ('reserved', 'owner_share', 'not_for_sale')
    ) AS found`;
  if (already?.found) return none;

  const picked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM plot
    WHERE site_id = ${siteId}::uuid AND tenant_id = ${tenantId}::uuid AND status = 'available' AND deleted_at IS NULL
    ORDER BY sort_order DESC
    LIMIT ${SAMPLE_SET_ASIDE.length}
    FOR UPDATE`;
  const listed = await tx.$queryRaw<{ id: string; userId: string }[]>`
    SELECT id, user_id AS "userId" FROM site_owner
    WHERE site_id = ${siteId}::uuid AND tenant_id = ${tenantId}::uuid AND deleted_at IS NULL
      AND user_id IN (${owners.landOwner}, ${owners.partner})`;
  const ownerRow = (key: "landOwner" | "partner") => listed.find((row) => row.userId === owners[key])?.id;
  const landOwnerRow = ownerRow("landOwner");
  const partnerRow = ownerRow("partner");
  if (picked.length < SAMPLE_SET_ASIDE.length || !landOwnerRow || !partnerRow) return none;

  let setAsideRows = 0;
  for (const [index, sample] of SAMPLE_SET_ASIDE.entries()) {
    const plot = picked[index];
    if (!plot) continue;
    const target: SetAsideTarget =
      sample.status === "owner_share"
        ? { status: "owner_share", siteOwnerId: sample.owner === "landOwner" ? landOwnerRow : partnerRow }
        : sample;
    const next = fieldsOf(target);
    setAsideRows += await tx.$executeRaw`
      UPDATE plot
      SET status = ${next.status}::"PlotStatus", reserved_reason = ${next.reason}::"ReservedReason",
        reserved_note = ${next.note}, site_owner_id = ${next.siteOwnerId}::uuid,
        status_version = status_version + 1, status_changed_at = now(), updated_at = now()
      WHERE id = ${plot.id}::uuid AND site_id = ${siteId}::uuid AND tenant_id = ${tenantId}::uuid
        AND status = 'available' AND deleted_at IS NULL`;
  }

  const vip = picked[0];
  const requestRows = vip
    ? await tx.$executeRaw`
      INSERT INTO request (tenant_id, site_id, type, plot_id, customer_id, note, requested_by)
      SELECT ${tenantId}::uuid, ${siteId}::uuid, 'reserved_plot_booking', ${vip.id}::uuid, c.id, ${SAMPLE_REQUEST_NOTE},
        ${customerUserId}
      FROM customer c
      WHERE c.tenant_id = ${tenantId}::uuid AND c.user_id = ${customerUserId} AND c.deleted_at IS NULL`
    : 0;
  return { setAsideRows, requestRows };
}
