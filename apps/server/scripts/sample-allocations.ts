// The sample site's broker allocations (spec 0015, AC-18), so Plots shows brokers' plots after `db:seed`. Written
// inside the seed's audited transaction (`script:seed`), one plot and broker pair at a time. A pair that already has a
// row, live or ended, is skipped, so a rerun (even after the 30 day expiry passed) allocates nothing again; so is a
// plot whose live rows the new one would clash with (`broker_allocation_one_mode`), as after an admin's change.
import type { Transaction } from "@site-saathi/db";

import { ALLOCATABLE_STATUSES } from "@site-saathi/api/modules/allocations/rules";

/** One block of the sample: plot numbers `from` to `to`, to these brokers, as given. */
type SampleAllocation = {
  from: number;
  to: number;
  brokers: readonly ("broker" | "broker2")[];
  exclusive: boolean;
  /** Days after seeding when the allocation ends; none means no expiry. */
  expiresInDays?: number;
};

export const SAMPLE_ALLOCATIONS: readonly SampleAllocation[] = [
  { from: 1, to: 27, brokers: ["broker"], exclusive: true },
  { from: 28, to: 31, brokers: ["broker", "broker2"], exclusive: false },
  { from: 32, to: 35, brokers: ["broker2"], exclusive: true, expiresInDays: 30 },
];

/**
 * Allocates plots 1 to 27 exclusive to `broker@`, 28 to 31 shared by `broker@` and `broker2@`, and 32 to 35 exclusive
 * to `broker2@` expiring 30 days after seeding. Only Available or Held plots. Returns the rows it wrote.
 */
export async function seedSampleAllocations(
  tx: Transaction,
  { tenantId, siteId, brokers }: { tenantId: string; siteId: string; brokers: { broker: string; broker2: string } },
): Promise<{ allocationRows: number }> {
  let allocationRows = 0;
  for (const sample of SAMPLE_ALLOCATIONS) {
    for (const key of sample.brokers) {
      const brokerId = brokers[key];
      // An exclusive row needs a plot with no unended row; a shared one, a plot with no unended exclusive row.
      allocationRows += await tx.$executeRaw`
        INSERT INTO broker_allocation (tenant_id, site_id, plot_id, broker_id, exclusive, expires_at)
        SELECT ${tenantId}::uuid, ${siteId}::uuid, p.id, ${brokerId}, ${sample.exclusive},
          now() + make_interval(days => ${sample.expiresInDays ?? null}::int)
        FROM plot p
        WHERE p.site_id = ${siteId}::uuid AND p.tenant_id = ${tenantId}::uuid AND p.deleted_at IS NULL
          AND p.status = ANY(${[...ALLOCATABLE_STATUSES]}::"PlotStatus"[])
          AND p.number ~ '^[0-9]+$' AND p.number::int BETWEEN ${sample.from} AND ${sample.to}
          AND NOT EXISTS (
            SELECT 1 FROM broker_allocation a
            WHERE a.plot_id = p.id
              AND (a.broker_id = ${brokerId} OR (a.ended_at IS NULL AND (${sample.exclusive} OR a.exclusive)))
          )
        ORDER BY p.id`;
    }
  }
  return { allocationRows };
}
