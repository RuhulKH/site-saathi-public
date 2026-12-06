import { createAccessResolver } from "@site-saathi/api/access/resolver";
import { postgresAccessSource } from "@site-saathi/api/access/source";
import { centiOf, isPriced, priceOf } from "@site-saathi/api/modules/prices/pricing";
import { callerFor } from "@site-saathi/api/test/access-world";
import { createBookingWorld } from "@site-saathi/api/test/booking-world";
import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, describe, expect, it } from "vitest";

import { seedSamplePrices } from "./sample-prices";

const app = createTestClient({ poolMax: 4 });
const fixtures = createFixtureClient({ poolMax: 2 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

describe("the seed's price list (spec 0010, AC-18)", () => {
  it("publishes version 1 through the real procedures as the admin, with every plot priced", async () => {
    const w = await createBookingWorld(fixtures);
    const admin = callerFor(resolver, w.admin1).caller;

    await seedSamplePrices(admin, w.siteB);

    const { list } = await admin.prices.current({ siteId: w.siteB });
    expect(list).toMatchObject({ version: 1, baseRatePaisePerSqft: 120_000n });
    expect(list?.premiums.map((premium) => premium.when)).toEqual(["corner", "garden_facing", "main_road", "facing"]);
    expect(list?.charges.map((charge) => charge.code)).toEqual([
      "development",
      "legal",
      "registration",
      "maintenance_deposit",
    ]);
    const plots = await fixtures.plot.findMany({ where: { siteId: w.siteB } });
    for (const plot of plots) {
      expect(isPriced(plot.status)).toBe(true);
      const flags = { isCorner: true, gardenFacing: true, mainRoad: true, facing: "e" as const, tags: [] };
      expect(priceOf(list!, { ...flags, areaCenti: centiOf(Number(plot.areaSqft)) }).ok).toBe(true);
    }
    const entries = await fixtures.auditEvent.findMany({
      where: { entityType: "price_list", entityId: list!.id },
      orderBy: { seq: "asc" },
    });
    expect(entries.map((entry) => [entry.op, entry.action, entry.actorId])).toEqual([
      ["insert", "site.set_prices", w.admin1],
      ["update", "site.set_prices", w.admin1],
      ["update", "site.set_prices", w.admin1],
    ]);
  });
});
