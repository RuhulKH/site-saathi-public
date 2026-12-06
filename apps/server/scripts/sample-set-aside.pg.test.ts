import { randomUUID } from "node:crypto";

import { createBookingWorld, type BookingWorld } from "@site-saathi/api/test/booking-world";
import { auditedTransaction } from "@site-saathi/db";
import { createFixtureClient } from "@site-saathi/db/test/database";
import { afterAll, describe, expect, it } from "vitest";

import { SAMPLE_REQUEST_NOTE, seedSampleSetAside } from "./sample-set-aside";

const fixtures = createFixtureClient({ poolMax: 2 });

afterAll(async () => {
  await fixtures.$disconnect();
});

const SEED = { actorType: "system", actorId: "script:seed", action: "script:seed" } as const;

/** Site A of the booking world with its two owners listed, as the seed's profile step leaves them. */
async function worldWithOwners(): Promise<BookingWorld & { partner: string }> {
  const w = await createBookingWorld(fixtures);
  const partner = (
    await fixtures.user.create({
      data: { id: randomUUID(), name: "partner", email: `partner-${randomUUID()}@example.test` },
    })
  ).id;
  await fixtures.siteMember.create({ data: { tenantId: w.t1, siteId: w.siteA, userId: partner, role: "land_owner" } });
  await fixtures.$transaction([
    fixtures.siteOwner.create({
      data: { tenantId: w.t1, siteId: w.siteA, userId: w.owner, sharePct: 60, canApproveReserved: true },
    }),
    fixtures.siteOwner.create({
      data: { tenantId: w.t1, siteId: w.siteA, userId: partner, sharePct: 40, canApproveReserved: false },
    }),
  ]);
  return { ...w, partner };
}

const seed = (w: BookingWorld & { partner: string }) =>
  auditedTransaction(fixtures, SEED, (tx) =>
    seedSampleSetAside(tx, {
      tenantId: w.t1,
      siteId: w.siteA,
      owners: { landOwner: w.owner, partner: w.partner },
      customerUserId: w.customer1.userId,
    }),
  );

describe("the seed's set aside plots (spec 0014, AC-23)", () => {
  it("sets aside the five highest Available plots in order and leaves one open request, once", async () => {
    const w = await worldWithOwners();

    expect(await seed(w)).toEqual({ setAsideRows: 5, requestRows: 1 });

    const plots = await fixtures.plot.findMany({
      where: { siteId: w.siteA },
      orderBy: { sortOrder: "desc" },
      select: { number: true, status: true, reservedReason: true, siteOwner: { select: { userId: true } } },
    });
    expect(
      plots.map((plot) => [plot.number, plot.status, plot.reservedReason, plot.siteOwner?.userId ?? null]),
    ).toEqual([
      ["6", "reserved", "vip", null],
      ["5", "reserved", "future_price_hike", null],
      ["4", "owner_share", null, w.owner],
      ["3", "owner_share", null, w.partner],
      ["2", "not_for_sale", null, null],
      ["1", "available", null, null],
    ]);
    const request = await fixtures.request.findFirstOrThrow({ where: { siteId: w.siteA } });
    expect(request).toMatchObject({
      status: "open",
      plotId: w.plots[5]!.id,
      customerId: w.customer1.customerId,
      requestedBy: w.customer1.userId,
      siteOwnerId: null,
      note: SAMPLE_REQUEST_NOTE,
    });
    const entries = await fixtures.auditEvent.findMany({ where: { entityType: "request", entityId: request.id } });
    expect(entries.map((entry) => [entry.op, entry.actorId, entry.action])).toEqual([
      ["insert", "script:seed", "script:seed"],
    ]);

    expect(await seed(w)).toEqual({ setAsideRows: 0, requestRows: 0 });
    expect(await fixtures.request.count({ where: { siteId: w.siteA } })).toBe(1);
  });

  it("leaves a site alone once any plot is set aside, or while its owners are not listed", async () => {
    const w = await worldWithOwners();
    await fixtures.plot.update({ where: { id: w.plots[0]!.id }, data: { status: "not_for_sale" } });
    expect(await seed(w)).toEqual({ setAsideRows: 0, requestRows: 0 });

    const bare = await createBookingWorld(fixtures);
    expect(
      await auditedTransaction(fixtures, SEED, (tx) =>
        seedSampleSetAside(tx, {
          tenantId: bare.t1,
          siteId: bare.siteA,
          owners: { landOwner: bare.owner, partner: bare.owner },
          customerUserId: bare.customer1.userId,
        }),
      ),
    ).toEqual({ setAsideRows: 0, requestRows: 0 });
  });
});
