import { randomUUID } from "node:crypto";

import type { Database } from "@site-saathi/db";
import { publishTestPriceList } from "@site-saathi/db/test/prices";

import { createAccessWorld } from "./access-world";

/** Mobiles for the world's customers; unique per tenant, so each world's tenant can reuse them. */
const MOBILES = { customer1: "9876543210", customer2: "9876543211" } as const;

/** ₹3,750 per sq.ft: site A's list in force prices each 480 sq.ft plot at ₹18,00,000, with no premiums or charges. */
export const BOOKING_WORLD_RATE_PAISE = 375_000n;

/** The list price of every plot in the booking world. */
export const BOOKING_WORLD_PRICE_PAISE = BOOKING_WORLD_RATE_PAISE * 480n;

/**
 * The access world (access-world.ts) made ready to book: site A is `pre_launch` with code `AP`, a price
 * list in force since an hour ago (spec 0010), and `plotCount` available plots numbered 1 up, each 12 x 40
 * ft. customer1 and customer2 are customers on site A with linked customer rows. Site B stays `draft`.
 */
export async function createBookingWorld(db: Database, { plotCount = 6 }: { plotCount?: number } = {}) {
  const world = await createAccessWorld(db);
  await db.site.update({ where: { id: world.siteA }, data: { status: "pre_launch", code: "AP" } });
  const priceListA = await publishTestPriceList(
    db,
    { tenantId: world.t1, siteId: world.siteA },
    { baseRatePaisePerSqft: BOOKING_WORLD_RATE_PAISE },
  );

  const plots: { id: string; number: string }[] = [];
  for (let n = 1; n <= plotCount; n += 1) {
    const plot = await db.plot.create({
      data: {
        tenantId: world.t1,
        siteId: world.siteA,
        number: String(n),
        sortOrder: n,
        widthFt: 12,
        depthFt: 40,
        areaSqft: 480,
      },
      select: { id: true, number: true },
    });
    plots.push(plot);
  }
  const plotB = await db.plot.create({
    data: { tenantId: world.t1, siteId: world.siteB, number: "1", sortOrder: 1, areaSqft: 480 },
    select: { id: true },
  });

  const customer = async (key: keyof typeof MOBILES, name: string) => {
    const userId = (
      await db.user.create({ data: { id: randomUUID(), name, email: `${key}-${randomUUID()}@example.test` } })
    ).id;
    await db.siteMember.create({ data: { tenantId: world.t1, siteId: world.siteA, userId, role: "customer" } });
    const row = await db.customer.create({ data: { tenantId: world.t1, name, mobile: MOBILES[key], userId } });
    return { userId, customerId: row.id };
  };
  const customer1 = await customer("customer1", "Asha Patel");
  const customer2 = await customer("customer2", "Ravi Shah");

  // Spec 0011: every booking picks a plan. Each site's default is one full payment row, no discount, due in 15 days.
  const payInFull = (siteId: string) =>
    db.paymentPlan.create({
      data: {
        tenantId: world.t1,
        siteId,
        name: BOOKING_WORLD_PLAN_NAME,
        type: "full_payment",
        rules: { discountBp: 0, dueDays: 15 },
        isDefault: true,
      },
      select: { id: true, version: true },
    });
  const planA = await payInFull(world.siteA);
  const planB = await payInFull(world.siteB);

  return {
    ...world,
    plots,
    plotB: plotB.id,
    customer1,
    customer2,
    priceListA: priceListA.id,
    /** What `bookings.create` sends as `plan` for site A's and site B's default plans. */
    planA: { planId: planA.id, expectedVersion: planA.version },
    planB: { planId: planB.id, expectedVersion: planB.version },
  };
}

/** Site A's default payment plan. */
export const BOOKING_WORLD_PLAN_NAME = "Pay in full";

/**
 * A published map version 1 on the site, written directly (the map editor's publish is spec 0007's): what Launch
 * site's check reads as the site's map (spec 0012, AC-11).
 */
export async function publishTestMap(
  db: Database,
  { tenantId, siteId, by }: { tenantId: string; siteId: string; by: string },
) {
  const id = randomUUID();
  await db.storedFile.create({
    data: {
      id,
      key: `${tenantId}/${siteId}/layout_plan/${id}.png`,
      kind: "layout_plan",
      size: 1,
      mime: "image/png",
      sha256: "0".repeat(64),
      tenantId,
      siteId,
    },
  });
  await db.layoutMap.create({
    data: {
      tenantId,
      siteId,
      version: 1,
      status: "published",
      sourceFileId: id,
      scaleFtPerUnit: 0.5,
      publishedAt: new Date(),
      publishedBy: by,
    },
  });
}

export type BookingWorld = Awaited<ReturnType<typeof createBookingWorld>>;
