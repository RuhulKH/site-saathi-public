// The sample site's development stages and payment plans (spec 0011, AC-18), written inside the seed's audited
// transaction. Each is keyed by its name, so a rerun (or an admin's edit since) changes nothing.
import { planRulesSchema } from "@site-saathi/api/modules/payments/plan-rules";
import type { Transaction } from "@site-saathi/db";

/** Aladdin Park's development stages, in order. */
export const SAMPLE_STAGES = ["Boundary wall", "Roads and drains", "Registry"] as const;

type StageName = (typeof SAMPLE_STAGES)[number];

/** The four sample plans; "25% down, 24 monthly" is the default. */
export function samplePlans(stageId: (name: StageName) => string) {
  const afterStart = (days: number) => ({ kind: "after_start", days }) as const;
  const atStage = (name: StageName, daysToPay: number) =>
    ({ kind: "stage", milestoneId: stageId(name), daysToPay }) as const;
  return [
    { name: "Full payment", isDefault: false, type: "full_payment", rules: { discountBp: 500, dueDays: 15 } },
    {
      name: "25% down, 24 monthly",
      isDefault: true,
      type: "down_payment_emi",
      rules: { downPaymentBp: 2500, downPaymentDueDays: 7, count: 24, dayOfMonth: 5, startGapMonths: 1 },
    },
    {
      name: "Development linked",
      isDefault: false,
      type: "milestone",
      rules: {
        rows: [
          { label: "Booking", shareBp: 1000, due: afterStart(7) },
          { label: "Boundary wall", shareBp: 3000, due: atStage("Boundary wall", 15) },
          { label: "Roads and drains", shareBp: 3000, due: atStage("Roads and drains", 15) },
          { label: "Registry", shareBp: 3000, due: atStage("Registry", 30) },
        ],
      },
    },
    {
      name: "30, 30, 40",
      isDefault: false,
      type: "custom",
      rules: {
        rows: [
          { label: "First 30%", shareBp: 3000, due: afterStart(15) },
          { label: "Second 30%", shareBp: 3000, due: afterStart(90) },
          { label: "Final 40%", shareBp: 4000, due: afterStart(180) },
        ],
      },
    },
  ] as const;
}

/**
 * Adds the site's stages, then its four payment plans, skipping any whose name a live row already has. Only a site
 * with no live default gets one. Returns how many of each it added.
 */
export async function seedSamplePlans(
  tx: Transaction,
  { tenantId, siteId }: { tenantId: string; siteId: string },
): Promise<{ stageRows: number; planRows: number }> {
  let stageRows = 0;
  for (const [index, name] of SAMPLE_STAGES.entries()) {
    stageRows += await tx.$executeRaw`
    INSERT INTO site_milestone (tenant_id, site_id, name, sort_order)
    VALUES (${tenantId}::uuid, ${siteId}::uuid, ${name}, ${index + 1})
    ON CONFLICT (site_id, lower(name)) WHERE deleted_at IS NULL DO NOTHING`;
  }
  // The live stage of each name, matched as the insert's conflict rule matches it: without case.
  const stages = await tx.siteMilestone.findMany({
    where: { siteId, deletedAt: null },
    select: { id: true, name: true },
  });
  const stageId = (name: string) => {
    const stage = stages.find((row) => row.name.toLowerCase() === name.toLowerCase());
    if (!stage) throw new Error(`seed: stage ${name} is missing`);
    return stage.id;
  };
  let planRows = 0;
  for (const plan of samplePlans(stageId)) {
    const { type, rules } = planRulesSchema.parse(plan);
    planRows += await tx.$executeRaw`
    INSERT INTO payment_plan (tenant_id, site_id, name, type, rules, is_default)
    SELECT ${tenantId}::uuid, ${siteId}::uuid, ${plan.name}, ${type}::"PaymentPlanType", ${JSON.stringify(rules)}::jsonb,
      ${plan.isDefault} AND NOT EXISTS (
        SELECT 1 FROM payment_plan WHERE site_id = ${siteId}::uuid AND is_default AND deleted_at IS NULL)
    ON CONFLICT (site_id, lower(name)) WHERE deleted_at IS NULL DO NOTHING`;
  }
  return { stageRows, planRows };
}
