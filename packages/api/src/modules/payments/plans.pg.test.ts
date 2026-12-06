import { randomUUID } from "node:crypto";

import { createPrismaClient } from "@site-saathi/db";
import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor as callerWith, denied, loggedText } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";
import { addDays } from "./dates";
import type { CreatePlanInput } from "./schema";

// Spec 0011, plan templates and stages (AC-1, AC-2): the Payment plans page's procedures against real Postgres,
// as the app login. Bookings on a milestone plan show the stage dates reaching their installments.
const app = createTestClient({ poolMax: 10 });
const fixtures = createFixtureClient({ poolMax: 4 });
// The owner login, only to add and drop a test trigger (the app login cannot change tables).
const owner = createPrismaClient({ DATABASE_URL: inject("ownerDatabaseUrl") }, { poolMax: 1 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect(), owner.$disconnect()]);
});

let w: BookingWorld;
let live: ReturnType<typeof memoryLive>;

beforeEach(async () => {
  w = await createBookingWorld(fixtures, { plotCount: 3 });
  live = memoryLive();
});

const as = (userId: string) => callerWith(resolver, userId, live.live).caller;
const admin = () => as(w.admin1);
const rupees = (value: number) => BigInt(value) * 100n;

const EMI = { downPaymentBp: 2500, downPaymentDueDays: 7, count: 24, dayOfMonth: 5, startGapMonths: 1 };

async function createdPlan(input: CreatePlanInput) {
  const result = await admin().paymentPlans.create({ siteId: w.siteA, ...input });
  if (result.outcome !== "created") throw new Error(`create ${input.name}: ${result.outcome}`);
  return result.plan;
}

async function createdStage(name: string) {
  const result = await admin().milestones.create({ siteId: w.siteA, name });
  if (result.outcome !== "saved") throw new Error(`stage ${name}: ${result.outcome}`);
  return result.stage;
}

const overview = (includeArchived = false, userId = w.admin1) =>
  as(userId).paymentPlans.overview({ siteId: w.siteA, includeArchived });

/** A milestone plan: 10% in 7 days, then 30% at each stage, due 15 days after it. */
function milestoneRules(stageIds: readonly string[]) {
  return {
    rows: [
      { label: "On booking", shareBp: 1000, due: { kind: "after_start" as const, days: 7 } },
      ...stageIds.map((milestoneId, index) => ({
        label: `Stage ${index + 1}`,
        shareBp: 3000,
        due: { kind: "stage" as const, milestoneId, daysToPay: 15 },
      })),
    ],
  };
}

describe("plan templates (AC-1)", () => {
  it("creates each type at version 1 with a trimmed name, and lists the default first", async () => {
    const [stage] = [await createdStage("Boundary wall")];
    await createdPlan({ name: "  25% down, 24 monthly  ", isDefault: false, type: "down_payment_emi", rules: EMI });
    await createdPlan({
      name: "Full 5%",
      isDefault: false,
      type: "full_payment",
      rules: { discountBp: 500, dueDays: 15 },
    });
    await createdPlan({
      name: "Linked",
      isDefault: false,
      type: "milestone",
      rules: {
        rows: [
          { label: "On booking", shareBp: 1000, due: { kind: "after_start", days: 7 } },
          { label: "Wall", shareBp: 9000, due: { kind: "stage", milestoneId: stage!.id, daysToPay: 15 } },
        ],
      },
    });
    await createdPlan({
      name: "30, 30, 40",
      isDefault: false,
      type: "custom",
      rules: {
        rows: [
          { label: "First", shareBp: 3000, due: { kind: "after_start", days: 15 } },
          { label: "Second", shareBp: 3000, due: { kind: "after_start", days: 90 } },
          { label: "Third", shareBp: 4000, due: { kind: "after_start", days: 180 } },
        ],
      },
    });

    const page = await overview();
    expect(page.plans[0]).toMatchObject({ name: "Pay in full", isDefault: true, archived: false });
    expect(page.plans.map((plan) => plan.name).sort()).toEqual(
      ["25% down, 24 monthly", "30, 30, 40", "Full 5%", "Linked", "Pay in full"].sort(),
    );
    expect(page.plans.find((plan) => plan.name === "Full 5%")).toMatchObject({
      type: "full_payment",
      rules: { discountBp: 500, dueDays: 15 },
      version: 1,
      isDefault: false,
    });
    expect(page.stages).toEqual([{ id: stage!.id, name: "Boundary wall", sortOrder: 1, reachedOn: null, inUse: true }]);
    expect(page.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("refuses a name a live plan has, ignoring case, and a stage that is not a live stage of the site", async () => {
    expect(
      await admin().paymentPlans.create({
        siteId: w.siteA,
        name: "PAY IN FULL",
        isDefault: false,
        type: "full_payment",
        rules: { discountBp: 0, dueDays: 0 },
      }),
    ).toEqual({ outcome: "name_taken" });

    const ghost = randomUUID();
    expect(
      await admin().paymentPlans.create({
        siteId: w.siteA,
        name: "Ghost stage",
        isDefault: false,
        type: "milestone",
        rules: milestoneRules([ghost, ghost, ghost]),
      }),
    ).toEqual({ outcome: "invalid", problems: [{ kind: "stage_not_live", milestoneId: ghost }] });
    expect(await fixtures.paymentPlan.count({ where: { siteId: w.siteA } })).toBe(1);
  });

  it("refuses shares that add up to 99.99% as a bad request", async () => {
    await denied(
      admin().paymentPlans.create({
        siteId: w.siteA,
        name: "Short",
        isDefault: false,
        type: "custom",
        rules: {
          rows: [
            { label: "A", shareBp: 5000, due: { kind: "after_start", days: 0 } },
            { label: "B", shareBp: 4999, due: { kind: "after_start", days: 30 } },
          ],
        },
      }),
      "BAD_REQUEST",
    );
  });

  it("saves on the loaded version, adds 1, keeps the type, and answers stale with the version", async () => {
    const plan = await createdPlan({ name: "EMI", isDefault: false, type: "down_payment_emi", rules: EMI });
    const update = (expectedVersion: number, count: number) =>
      admin().paymentPlans.update({
        siteId: w.siteA,
        planId: plan.id,
        expectedVersion,
        name: "EMI",
        isDefault: false,
        type: "down_payment_emi",
        rules: { ...EMI, count },
      });

    expect(await update(1, 12)).toMatchObject({ outcome: "updated", plan: { version: 2, rules: { count: 12 } } });
    expect(await update(1, 36)).toEqual({ outcome: "stale", version: 2 });
    expect(
      await admin().paymentPlans.update({
        siteId: w.siteA,
        planId: plan.id,
        expectedVersion: 2,
        name: "EMI",
        isDefault: false,
        type: "full_payment",
        rules: { discountBp: 0, dueDays: 0 },
      }),
    ).toEqual({ outcome: "invalid", problems: [{ kind: "type_frozen" }] });
    // Even by SQL the type never changes.
    await expect(
      fixtures.$executeRaw`UPDATE payment_plan SET type = 'full_payment' WHERE id = ${plan.id}::uuid`,
    ).rejects.toThrow();
  });

  it("moves the default: the old one clears as a new version, and there is only ever one", async () => {
    const plan = await createdPlan({ name: "EMI", isDefault: true, type: "down_payment_emi", rules: EMI });
    expect(plan).toMatchObject({ isDefault: true, version: 1 });
    const page = await overview();
    expect(page.plans.filter((row) => row.isDefault).map((row) => row.name)).toEqual(["EMI"]);
    expect(page.plans.find((row) => row.name === "Pay in full")).toMatchObject({ isDefault: false, version: 2 });
  });

  it("gives one success and one stale when two admins choose defaults at once", async () => {
    const x = await createdPlan({
      name: "X",
      isDefault: false,
      type: "full_payment",
      rules: { discountBp: 0, dueDays: 7 },
    });
    const y = await createdPlan({
      name: "Y",
      isDefault: false,
      type: "full_payment",
      rules: { discountBp: 0, dueDays: 9 },
    });
    const trigger = `test_slow_default_${randomUUID().replaceAll("-", "")}`;
    // As the owner, a pause while a plan of this site becomes the default, so the second save reads before the
    // first commits, as two admins pressing Save together would.
    await owner.$executeRawUnsafe(
      `CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
         PERFORM pg_sleep(0.4);
         RETURN NEW;
       END; $$`,
    );
    await owner.$executeRawUnsafe(
      `CREATE TRIGGER ${trigger} BEFORE UPDATE ON payment_plan FOR EACH ROW
       WHEN (NEW.site_id = '${w.siteA}'::uuid AND NEW.is_default AND NOT OLD.is_default)
       EXECUTE FUNCTION ${trigger}()`,
    );
    const makeDefault = (plan: typeof x) =>
      admin().paymentPlans.update({
        siteId: w.siteA,
        planId: plan.id,
        expectedVersion: plan.version,
        name: plan.name,
        isDefault: true,
        type: "full_payment",
        rules: plan.type === "full_payment" ? plan.rules : { discountBp: 0, dueDays: 0 },
      });
    let results: Awaited<ReturnType<typeof makeDefault>>[];
    try {
      results = await Promise.all([makeDefault(x), makeDefault(y)]);
    } finally {
      await owner.$executeRawUnsafe(`DROP TRIGGER ${trigger} ON payment_plan`);
      await owner.$executeRawUnsafe(`DROP FUNCTION ${trigger}()`);
    }

    expect(results.map((result) => result.outcome).sort()).toEqual(["stale", "updated"]);
    const defaults = (await overview()).plans.filter((plan) => plan.isDefault);
    expect(defaults).toHaveLength(1);
  });

  it("archives the default out of the counter, and restores it as a new version, not the default", async () => {
    await admin().paymentPlans.setArchived({ siteId: w.siteA, planId: w.planA.planId, archived: true });
    expect((await overview()).plans).toEqual([]);
    expect((await as(w.staffA).paymentPlans.forCounter({ siteId: w.siteA })).plans).toEqual([]);
    expect((await overview(true)).plans).toMatchObject([
      { name: "Pay in full", archived: true, isDefault: false, version: 2 },
    ]);
    // An archived plan cannot be edited, and archiving twice changes nothing.
    await denied(
      admin().paymentPlans.update({
        siteId: w.siteA,
        planId: w.planA.planId,
        expectedVersion: 2,
        name: "Pay in full",
        isDefault: false,
        type: "full_payment",
        rules: { discountBp: 0, dueDays: 15 },
      }),
      "NOT_FOUND",
    );
    expect(await admin().paymentPlans.setArchived({ siteId: w.siteA, planId: w.planA.planId, archived: true })).toEqual(
      {
        outcome: "archived",
      },
    );

    expect(
      await admin().paymentPlans.setArchived({ siteId: w.siteA, planId: w.planA.planId, archived: false }),
    ).toEqual({
      outcome: "restored",
    });
    expect((await overview()).plans).toMatchObject([
      { name: "Pay in full", archived: false, isDefault: false, version: 3 },
    ]);
  });

  it("refuses a restore whose name is taken or whose stage was archived since", async () => {
    await admin().paymentPlans.setArchived({ siteId: w.siteA, planId: w.planA.planId, archived: true });
    const other = await createdPlan({
      name: "pay in full",
      isDefault: false,
      type: "full_payment",
      rules: { discountBp: 0, dueDays: 1 },
    });
    expect(
      await admin().paymentPlans.setArchived({ siteId: w.siteA, planId: w.planA.planId, archived: false }),
    ).toEqual({
      outcome: "name_taken",
    });
    await admin().paymentPlans.setArchived({ siteId: w.siteA, planId: other.id, archived: true });

    const stages = [await createdStage("Wall"), await createdStage("Roads"), await createdStage("Registry")];
    const linked = await createdPlan({
      name: "Linked",
      isDefault: false,
      type: "milestone",
      rules: milestoneRules(stages.map((stage) => stage.id)),
    });
    await admin().paymentPlans.setArchived({ siteId: w.siteA, planId: linked.id, archived: true });
    // Only an archived plan names it now, so the stage can go.
    expect(await admin().milestones.archive({ siteId: w.siteA, milestoneId: stages[1]!.id })).toEqual({
      outcome: "archived",
    });
    expect(await admin().paymentPlans.setArchived({ siteId: w.siteA, planId: linked.id, archived: false })).toEqual({
      outcome: "invalid",
      problems: [{ kind: "stage_not_live", milestoneId: stages[1]!.id }],
    });
  });

  it("lets the accountant read the page but not change it, and keeps staff off both", async () => {
    expect((await overview(false, w.accountant)).plans).toHaveLength(1);
    await denied(
      as(w.accountant).paymentPlans.create({
        siteId: w.siteA,
        name: "Nope",
        isDefault: false,
        type: "full_payment",
        rules: { discountBp: 0, dueDays: 0 },
      }),
      "FORBIDDEN",
      "no_permission",
    );
    await denied(overview(false, w.staffA), "FORBIDDEN", "no_permission");
    await denied(
      as(w.staffA).paymentPlans.update({
        siteId: w.siteA,
        planId: w.planA.planId,
        expectedVersion: 1,
        name: "Pay in full",
        isDefault: true,
        type: "full_payment",
        rules: { discountBp: 0, dueDays: 15 },
      }),
      "FORBIDDEN",
      "no_permission",
    );
    expect(
      await fixtures.auditEvent.count({ where: { actorId: w.staffA, action: "site.set_prices", outcome: "denied" } }),
    ).toBe(1);
    // A plan of another site is not this site's to edit.
    await denied(
      admin().paymentPlans.setArchived({ siteId: w.siteA, planId: w.planB.planId, archived: true }),
      "FORBIDDEN",
      "no_role_on_site",
    );
  });
});

describe("stages (AC-2)", () => {
  /** Books plot `n` on the plan with this amount, as staff. */
  async function booked(n: number, planId: string, amountPaise: bigint) {
    const result = await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: {
        kind: "direct",
        plotId: w.plots[n - 1]!.id,
        buyer: { mobile: `90000002${String(n).padStart(2, "0")}`, name: "Buyer" },
      },
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: { planId, expectedVersion: 1 },
      amountPaise,
    });
    if (result.outcome !== "booked") throw new Error(`book ${n}: ${result.outcome}`);
    return result.booking.id;
  }

  const rowsOf = async (bookingId: string) =>
    (await admin().bookings.detail({ siteId: w.siteA, bookingId })).rows.map((row) => ({
      label: row.label,
      dueDate: row.dueDate,
      status: row.status,
    }));

  it("adds stages last, renames them, and moves them up and down", async () => {
    const wall = await createdStage("Wall");
    const roads = await createdStage("Roads");
    expect(roads.sortOrder).toBe(wall.sortOrder + 1);
    expect(await admin().milestones.create({ siteId: w.siteA, name: "wall" })).toEqual({ outcome: "name_taken" });

    expect(await admin().milestones.update({ siteId: w.siteA, milestoneId: roads.id, move: "up" })).toMatchObject({
      outcome: "saved",
      stage: { sortOrder: wall.sortOrder },
    });
    expect((await overview()).stages.map((stage) => stage.name)).toEqual(["Roads", "Wall"]);
    // The first cannot move up.
    await admin().milestones.update({ siteId: w.siteA, milestoneId: roads.id, move: "up" });
    expect((await overview()).stages.map((stage) => stage.name)).toEqual(["Roads", "Wall"]);

    await admin().milestones.update({ siteId: w.siteA, milestoneId: wall.id, name: "Boundary wall" });
    expect(await admin().milestones.update({ siteId: w.siteA, milestoneId: wall.id, name: "ROADS" })).toEqual({
      outcome: "name_taken",
    });
    expect((await overview()).stages.map((stage) => stage.name)).toEqual(["Roads", "Boundary wall"]);
  });

  it("dates every live row on a stage when it is reached, paid ones included, and corrects and undoes with a reason", async () => {
    const stages = [await createdStage("Wall"), await createdStage("Roads"), await createdStage("Registry")];
    const plan = await createdPlan({
      name: "Linked",
      isDefault: false,
      type: "milestone",
      rules: milestoneRules(stages.map((stage) => stage.id)),
    });
    // ₹1,80,000 settles "On booking" and ₹5,40,000 the whole Wall row, which waits for its stage.
    const bookingId = await booked(1, plan.id, rupees(7_20_000));
    const { today } = await overview();
    expect((await rowsOf(bookingId))[1]).toEqual({ label: "Stage 1", dueDate: null, status: "paid" });

    const wall = stages[0]!.id;
    const mark = (reachedOn: string, reason?: string) =>
      admin().milestones.markReached({ siteId: w.siteA, milestoneId: wall, reachedOn, ...(reason ? { reason } : {}) });

    expect(await mark(addDays(today, 1))).toEqual({ outcome: "bad_date" });
    // Reached before the booking's start: due the start plus its days to pay.
    expect(await mark(addDays(today, -30))).toEqual({ outcome: "reached", rowsDated: 1 });
    expect((await rowsOf(bookingId))[1]).toEqual({ label: "Stage 1", dueDate: addDays(today, 15), status: "paid" });

    expect(await mark(today)).toEqual({ outcome: "reason_required" });
    expect(await mark(today, "Wrong date typed")).toEqual({ outcome: "reached", rowsDated: 1 });
    expect(await fixtures.siteMilestone.findUniqueOrThrow({ where: { id: wall } })).toMatchObject({
      changeReason: "Wrong date typed",
      reachedBy: w.admin1,
    });

    const undo = (reason: string) => admin().milestones.undo({ siteId: w.siteA, milestoneId: wall, reason });
    expect(await undo("  ")).toEqual({ outcome: "reason_required" });
    expect(await undo("Not finished after all")).toEqual({ outcome: "undone", rowsCleared: 1 });
    expect((await rowsOf(bookingId))[1]).toEqual({ label: "Stage 1", dueDate: null, status: "paid" });
    expect(await undo("Again")).toEqual({ outcome: "not_reached" });

    // A mark on a pending stage needs no reason and clears the last one; payments never moved.
    expect(await mark(today)).toEqual({ outcome: "reached", rowsDated: 1 });
    expect(await fixtures.siteMilestone.findUniqueOrThrow({ where: { id: wall } })).toMatchObject({
      changeReason: null,
    });
    expect((await admin().bookings.detail({ siteId: w.siteA, bookingId })).totals.paidPaise).toBe(rupees(7_20_000));
  });

  it("refuses to archive a stage in use, and answers NOT_FOUND for an archived one", async () => {
    const stages = [await createdStage("Wall"), await createdStage("Roads"), await createdStage("Registry")];
    await createdPlan({
      name: "Linked",
      isDefault: false,
      type: "milestone",
      rules: milestoneRules(stages.map((stage) => stage.id)),
    });
    const spare = await createdStage("Spare");
    expect((await overview()).stages.map((stage) => stage.inUse)).toEqual([true, true, true, false]);

    expect(await admin().milestones.archive({ siteId: w.siteA, milestoneId: stages[0]!.id })).toEqual({
      outcome: "stage_in_use",
    });
    expect(await admin().milestones.archive({ siteId: w.siteA, milestoneId: spare.id })).toEqual({
      outcome: "archived",
    });
    const { today } = await overview();
    await denied(
      admin().milestones.markReached({ siteId: w.siteA, milestoneId: spare.id, reachedOn: today }),
      "NOT_FOUND",
    );
    await denied(admin().milestones.undo({ siteId: w.siteA, milestoneId: spare.id, reason: "Why" }), "NOT_FOUND");
    await denied(admin().milestones.update({ siteId: w.siteA, milestoneId: spare.id, name: "Back" }), "NOT_FOUND");
    await denied(
      as(w.staffA).milestones.markReached({ siteId: w.siteA, milestoneId: stages[0]!.id, reachedOn: today }),
      "FORBIDDEN",
      "no_permission",
    );
  });

  it("never lets a stage mark or undo interleave with a booking or collection on its plan (AC-7)", async () => {
    const stages = [await createdStage("Wall"), await createdStage("Roads"), await createdStage("Registry")];
    const plan = await createdPlan({
      name: "Linked",
      isDefault: false,
      type: "milestone",
      rules: milestoneRules(stages.map((stage) => stage.id)),
    });
    const wall = stages[0]!.id;
    const first = await booked(1, plan.id, rupees(51_000));
    const { today } = await overview();
    const collect = (bookingId: string) =>
      as(w.staffA).payments.collect({
        siteId: w.siteA,
        bookingId,
        clientRef: randomUUID(),
        amountPaise: rupees(2_00_000),
      });

    // A booking that read the stage as pending must never commit its row undated after the mark. Wall is next in
    // line whether it is dated yet or not, so the collection settles the same rows in either order.
    const [marked, collected, second, third] = await Promise.all([
      admin().milestones.markReached({ siteId: w.siteA, milestoneId: wall, reachedOn: addDays(today, -3) }),
      collect(first),
      booked(2, plan.id, rupees(51_000)),
      booked(3, plan.id, rupees(51_000)),
    ]);
    if (marked.outcome !== "reached") throw new Error(marked.outcome);
    expect(marked.rowsDated).toBeGreaterThanOrEqual(1);
    expect(collected.outcome).toBe("collected");
    for (const bookingId of [first, second, third]) {
      expect((await rowsOf(bookingId))[1]).toMatchObject({ label: "Stage 1", dueDate: addDays(today, 15) });
    }
    expect((await rowsOf(first)).slice(0, 2)).toEqual([
      { label: "On booking", dueDate: addDays(today, 7), status: "paid" },
      { label: "Stage 1", dueDate: addDays(today, 15), status: "partially_paid" },
    ]);
    expect((await fixtures.installment.findFirstOrThrow({ where: { bookingId: first, seq: 2 } })).paidPaise).toBe(
      rupees(71_000),
    );

    // An undo racing a collection clears every Wall row, and the collection still lands whole.
    const [undone, again] = await Promise.all([
      admin().milestones.undo({ siteId: w.siteA, milestoneId: wall, reason: "Wall not finished" }),
      collect(second),
    ]);
    expect(undone).toEqual({ outcome: "undone", rowsCleared: 3 });
    expect(again.outcome).toBe("collected");
    for (const bookingId of [first, second, third]) expect((await rowsOf(bookingId))[1]?.dueDate).toBeNull();
    expect((await admin().bookings.detail({ siteId: w.siteA, bookingId: second })).totals.paidPaise).toBe(
      rupees(2_51_000),
    );
  });

  it("answers another site's stage per findInScopeOrThrow, changing nothing and recording each refusal (AC-17)", async () => {
    const other = await fixtures.siteMilestone.create({
      data: { tenantId: w.t1, siteId: w.siteB, name: "Site B wall", sortOrder: 1 },
    });
    const { today } = await overview();

    await denied(
      admin().milestones.markReached({ siteId: w.siteA, milestoneId: other.id, reachedOn: today }),
      "FORBIDDEN",
      "no_role_on_site",
    );
    await denied(
      admin().milestones.archive({ siteId: w.siteA, milestoneId: other.id }),
      "FORBIDDEN",
      "no_role_on_site",
    );
    expect(await fixtures.siteMilestone.findUniqueOrThrow({ where: { id: other.id } })).toMatchObject({
      reachedOn: null,
      deletedAt: null,
    });
    expect(await fixtures.auditEvent.count({ where: { actorId: w.admin1, outcome: "denied" } })).toBe(2);
  });
});

describe("what the logs carry (AC-20)", () => {
  it("logs plan and stage ids, versions, counts, and codes, never a correction or undo reason", async () => {
    const { caller, calls } = callerWith(resolver, w.admin1, live.live);
    const created = await caller.paymentPlans.create({
      siteId: w.siteA,
      name: "Full payment",
      isDefault: false,
      type: "full_payment",
      rules: { discountBp: 500, dueDays: 15 },
    });
    if (created.outcome !== "created") throw new Error(created.outcome);
    const stage = await caller.milestones.create({ siteId: w.siteA, name: "Wall" });
    if (stage.outcome !== "saved") throw new Error(stage.outcome);
    const milestoneId = stage.stage.id;
    const { today } = await caller.paymentPlans.overview({ siteId: w.siteA });
    await caller.milestones.markReached({ siteId: w.siteA, milestoneId, reachedOn: addDays(today, -1) });
    await caller.milestones.markReached({
      siteId: w.siteA,
      milestoneId,
      reachedOn: today,
      reason: "Contractor Suresh Kumar finished late",
    });
    await caller.milestones.undo({ siteId: w.siteA, milestoneId, reason: "Inspector Meena found cracks" });

    const text = loggedText(calls);
    for (const secret of ["Suresh", "Kumar", "Meena", "cracks"]) expect(text).not.toContain(secret);
    expect(calls).toContainEqual({
      method: "set",
      args: [{ paymentPlans: { action: "create", outcome: "created", planId: created.plan.id, version: 1 } }],
    });
    expect(calls).toContainEqual({
      method: "set",
      args: [
        { milestones: { action: "mark_reached", milestoneId, correction: true, outcome: "reached", rowsDated: 0 } },
      ],
    });
    expect(calls).toContainEqual({
      method: "set",
      args: [{ milestones: { action: "undo", milestoneId, correction: true, outcome: "undone", rowsCleared: 0 } }],
    });
  });
});
