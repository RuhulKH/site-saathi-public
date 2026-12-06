import { planRulesSchema, stagesOf } from "@site-saathi/api/modules/payments/plan-rules";
import { createBookingWorld } from "@site-saathi/api/test/booking-world";
import { auditedTransaction } from "@site-saathi/db";
import { createFixtureClient } from "@site-saathi/db/test/database";
import { afterAll, describe, expect, it } from "vitest";

import { SAMPLE_STAGES, seedSamplePlans } from "./sample-plans";

const fixtures = createFixtureClient({ poolMax: 2 });

afterAll(async () => {
  await fixtures.$disconnect();
});

const SEED = { actorType: "system", actorId: "script:seed", action: "script:seed" } as const;

const seed = (tenantId: string, siteId: string) =>
  auditedTransaction(fixtures, SEED, (tx) => seedSamplePlans(tx, { tenantId, siteId }));

describe("the seed's stages and payment plans (spec 0011, AC-18)", () => {
  it("adds three stages and four plans once, the default among them, and changes nothing on a second run", async () => {
    const w = await createBookingWorld(fixtures);
    // Site B starts with the world's default plan; once it is not the default, the seed's default lands.
    await fixtures.paymentPlan.update({ where: { id: w.planB.planId }, data: { isDefault: false } });

    expect(await seed(w.t1, w.siteB)).toEqual({ stageRows: 3, planRows: 4 });
    const stages = await fixtures.siteMilestone.findMany({ where: { siteId: w.siteB }, orderBy: { sortOrder: "asc" } });
    expect(stages.map((stage) => [stage.name, stage.sortOrder, stage.reachedOn])).toEqual(
      SAMPLE_STAGES.map((name, index) => [name, index + 1, null]),
    );
    const plans = await fixtures.paymentPlan.findMany({
      where: { siteId: w.siteB, id: { not: w.planB.planId } },
      orderBy: { id: "asc" },
    });
    expect(Object.fromEntries(plans.map((plan) => [plan.name, [plan.type, plan.isDefault, plan.version]]))).toEqual({
      "Full payment": ["full_payment", false, 1],
      "25% down, 24 monthly": ["down_payment_emi", true, 1],
      "Development linked": ["milestone", false, 1],
      "30, 30, 40": ["custom", false, 1],
    });
    const linked = planRulesSchema.parse(plans.find((plan) => plan.name === "Development linked"));
    expect(stagesOf(linked)).toEqual(stages.map((stage) => stage.id));

    expect(await seed(w.t1, w.siteB)).toEqual({ stageRows: 0, planRows: 0 });
    expect(
      await fixtures.paymentPlan.findMany({
        where: { siteId: w.siteB, id: { not: w.planB.planId } },
        orderBy: { id: "asc" },
      }),
    ).toEqual(plans);
    expect(
      await fixtures.siteMilestone.findMany({ where: { siteId: w.siteB }, orderBy: { sortOrder: "asc" } }),
    ).toEqual(stages);
  });

  it("keeps the site's own default, and every stage or plan whose name a live row has, in any case", async () => {
    const w = await createBookingWorld(fixtures);
    const renamed = await fixtures.siteMilestone.create({
      data: { tenantId: w.t1, siteId: w.siteA, name: "boundary WALL", sortOrder: 1 },
    });
    // An archived Registry stays archived; the seed adds a live one and links its plan to that.
    const archived = await fixtures.siteMilestone.create({
      data: { tenantId: w.t1, siteId: w.siteA, name: "Registry", sortOrder: 2 },
    });
    await fixtures.$executeRaw`UPDATE site_milestone SET deleted_at = now() WHERE id = ${archived.id}::uuid`;
    await fixtures.paymentPlan.create({
      data: {
        tenantId: w.t1,
        siteId: w.siteA,
        name: "FULL PAYMENT",
        type: "full_payment",
        rules: { discountBp: 0, dueDays: 30 },
      },
    });

    expect(await seed(w.t1, w.siteA)).toEqual({ stageRows: 2, planRows: 3 });
    const defaults = await fixtures.paymentPlan.findMany({ where: { siteId: w.siteA, isDefault: true } });
    expect(defaults.map((plan) => plan.id)).toEqual([w.planA.planId]);
    const linked = await fixtures.paymentPlan.findFirstOrThrow({
      where: { siteId: w.siteA, name: "Development linked" },
    });
    const live = await fixtures.siteMilestone.findFirstOrThrow({
      where: { siteId: w.siteA, name: "Registry", deletedAt: null },
    });
    expect(stagesOf(planRulesSchema.parse(linked))).toEqual([renamed.id, expect.any(String), live.id]);
    expect(stagesOf(planRulesSchema.parse(linked))).not.toContain(archived.id);
  });
});
