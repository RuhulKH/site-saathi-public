import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor as callerWith, denied } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";

// Spec 0014, milestone 3: Owner share plots, requests routed to their owner, the owner_grant rule, owner credit on
// bookings, and owners who cannot be removed while they have Owner share plots. Against real Postgres, as the app login.
const app = createTestClient({ poolMax: 8 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

type OwnersWorld = BookingWorld & {
  /** The world's land owner: 60.00, may approve reserved plot requests. */
  ownerRow: string;
  /** A second land owner: 40.00, may approve too. */
  owner2: string;
  owner2Row: string;
};

let w: OwnersWorld;
let live: ReturnType<typeof memoryLive>;

beforeEach(async () => {
  const world = await createBookingWorld(fixtures);
  const owner2 = (
    await fixtures.user.create({
      data: { id: randomUUID(), name: "owner2", email: `owner2-${randomUUID()}@example.test` },
    })
  ).id;
  await fixtures.siteMember.create({
    data: { tenantId: world.t1, siteId: world.siteA, userId: owner2, role: "land_owner" },
  });
  // One transaction, so the deferred shares total sees both rows at commit.
  const [first, second] = await fixtures.$transaction([
    fixtures.siteOwner.create({
      data: { tenantId: world.t1, siteId: world.siteA, userId: world.owner, sharePct: 60, canApproveReserved: true },
    }),
    fixtures.siteOwner.create({
      data: { tenantId: world.t1, siteId: world.siteA, userId: owner2, sharePct: 40, canApproveReserved: true },
    }),
  ]);
  w = { ...world, ownerRow: first.id, owner2, owner2Row: second.id };
  live = memoryLive();
});

const as = (userId: string) => callerWith(resolver, userId, live.live).caller;
const plot = (n: number) => w.plots[n - 1]!;
const plotRow = (n: number) => fixtures.plot.findUniqueOrThrow({ where: { id: plot(n).id } });

const ownerShare = (n: number, siteOwnerId: string) =>
  as(w.admin1).plots.setAside({
    siteId: w.siteA,
    plotIds: [plot(n).id],
    target: { status: "owner_share", siteOwnerId, note: "Family plot" },
  });

async function send(n: number): Promise<string> {
  const sent = await as(w.customer1.userId).requests.create({ siteId: w.siteA, plotId: plot(n).id });
  if (sent.outcome !== "sent") throw new Error(`expected sent, got ${sent.outcome}`);
  return sent.request.id;
}

const setSwitch = (siteOwnerId: string, on: boolean) =>
  fixtures.siteOwner.update({ where: { id: siteOwnerId }, data: { canApproveReserved: on } });

describe("Owner share plots (AC-1, AC-5)", () => {
  it("tags a plot to one of the site's live owners, with its note", async () => {
    expect(await ownerShare(1, w.ownerRow)).toMatchObject({
      outcome: "saved",
      changed: [{ plotId: plot(1).id, status: "owner_share" }],
    });
    expect(await plotRow(1)).toMatchObject({
      status: "owner_share",
      siteOwnerId: w.ownerRow,
      reservedReason: null,
      reservedNote: "Family plot",
    });
  });

  it("answers owner_not_listed for an owner removed from the site or listed on another site", async () => {
    const elsewhere = (
      await fixtures.siteOwner.create({
        data: { tenantId: w.t1, siteId: w.siteB, userId: w.owner, sharePct: 100, canApproveReserved: false },
      })
    ).id;
    expect(await ownerShare(1, elsewhere)).toEqual({ outcome: "owner_not_listed" });
    expect(await plotRow(1)).toMatchObject({ status: "available", siteOwnerId: null });
  });

  it("closes open requests when the plot moves to another owner, but not on a note change", async () => {
    await ownerShare(1, w.ownerRow);
    const first = await send(1);
    const noteOnly = await as(w.admin1).plots.setAside({
      siteId: w.siteA,
      plotIds: [plot(1).id],
      target: { status: "owner_share", siteOwnerId: w.ownerRow, note: "Changed note" },
    });
    expect(noteOnly).toMatchObject({ closedRequests: 0 });

    expect(await ownerShare(1, w.owner2Row)).toMatchObject({ closedRequests: 1 });
    expect(await fixtures.request.findUniqueOrThrow({ where: { id: first } })).toMatchObject({
      status: "rejected",
      closeReason: "plot_changed",
    });
  });

  it("gives the reason, note, and owner to admins, staff, owners, and accountants, and refuses buyers and brokers", async () => {
    await ownerShare(1, w.ownerRow);
    for (const userId of [w.admin1, w.staffA, w.owner, w.accountant]) {
      expect(await as(userId).plots.setAsideDetails({ siteId: w.siteA, plotIds: [plot(1).id] })).toEqual({
        plots: [
          {
            plotId: plot(1).id,
            status: "owner_share",
            reason: null,
            note: "Family plot",
            owner: { siteOwnerId: w.ownerRow, name: "owner" },
            openRequests: 0,
          },
        ],
      });
    }
    for (const userId of [w.customer1.userId, w.multi]) {
      await denied(
        as(userId).plots.setAsideDetails({ siteId: w.siteA, plotIds: [plot(1).id] }),
        "FORBIDDEN",
        "no_permission",
      );
    }
  });
});

describe("routing and the owner_grant rule (AC-8, AC-22)", () => {
  it("routes an Owner share request to its owner, who approves it; the other owner is refused with a denial row", async () => {
    await ownerShare(1, w.ownerRow);
    const requestId = await send(1);
    expect(await fixtures.request.findUniqueOrThrow({ where: { id: requestId } })).toMatchObject({
      siteOwnerId: w.ownerRow,
    });

    await denied(
      as(w.owner2).requests.decide({ siteId: w.siteA, requestId, decision: "approve" }),
      "FORBIDDEN",
      "not_owner",
    );
    const denial = await fixtures.auditEvent.findFirst({
      where: { actorId: w.owner2, outcome: "denied", action: "reserved_booking.decide" },
    });
    expect(denial).toMatchObject({ reason: "not_owner" });

    const listed = await as(w.owner2).requests.list({ siteId: w.siteA, view: "open" });
    expect(listed.requests[0]).toMatchObject({ id: requestId, canDecide: false });
    expect(await as(w.owner2).requests.decidableCount({ siteId: w.siteA })).toEqual({ open: 0 });
    expect(await as(w.owner).requests.decidableCount({ siteId: w.siteA })).toEqual({ open: 1 });
    expect((await as(w.owner).requests.list({ siteId: w.siteA, view: "open" })).requests[0]).toMatchObject({
      canDecide: true,
    });

    expect(await as(w.owner).requests.decide({ siteId: w.siteA, requestId, decision: "approve" })).toMatchObject({
      outcome: "approved",
    });
  });

  it("lets any owner with the switch on decide a Reserved plot's request, and no owner with it off", async () => {
    await as(w.admin1).plots.setAside({
      siteId: w.siteA,
      plotIds: [plot(1).id],
      target: { status: "reserved", reason: "vip" },
    });
    const requestId = await send(1);
    await setSwitch(w.ownerRow, false);

    await denied(
      as(w.owner).requests.decide({ siteId: w.siteA, requestId, decision: "reject", note: "Kept for family" }),
      "FORBIDDEN",
      "not_owner",
    );
    expect(
      await as(w.owner2).requests.decide({ siteId: w.siteA, requestId, decision: "reject", note: "Kept for family" }),
    ).toEqual({ outcome: "rejected" });
  });

  it("loses the decision on the next call once the switch is turned off, and the admin still decides", async () => {
    await ownerShare(1, w.ownerRow);
    const requestId = await send(1);
    await setSwitch(w.ownerRow, false);

    await denied(
      as(w.owner).requests.decide({ siteId: w.siteA, requestId, decision: "approve" }),
      "FORBIDDEN",
      "not_owner",
    );
    expect(await as(w.admin1).requests.decide({ siteId: w.siteA, requestId, decision: "approve" })).toMatchObject({
      outcome: "approved",
    });
  });

  it("refuses an owner deciding a request for their own buyer record", async () => {
    await ownerShare(1, w.ownerRow);
    await fixtures.customer.create({
      data: { tenantId: w.t1, name: "Owner Buyer", mobile: "9222222222", userId: w.owner },
    });
    const sent = await as(w.staffA).requests.create({
      siteId: w.siteA,
      plotId: plot(1).id,
      buyer: { mobile: "9222222222", name: "Owner Buyer" },
    });
    if (sent.outcome !== "sent") throw new Error("expected sent");

    expect(
      await as(w.owner).requests.decide({ siteId: w.siteA, requestId: sent.request.id, decision: "approve" }),
    ).toEqual({ outcome: "own_request" });
  });
});

describe("owner credit and restore (AC-16, AC-17)", () => {
  it("credits the owner on the booking of a plot approved from Owner share", async () => {
    await ownerShare(1, w.ownerRow);
    const approved = await as(w.owner).requests.decide({
      siteId: w.siteA,
      requestId: await send(1),
      decision: "approve",
    });
    if (approved.outcome !== "approved") throw new Error("expected approved");
    expect(await fixtures.hold.findUniqueOrThrow({ where: { id: approved.holdId } })).toMatchObject({
      restoreStatus: "owner_share",
      heldBy: w.owner,
    });

    const booked = await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "hold", holdId: approved.holdId },
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise: 100_000n,
    });
    if (booked.outcome !== "booked") throw new Error(`expected booked, got ${booked.outcome}`);
    expect(await fixtures.booking.findUniqueOrThrow({ where: { id: booked.booking.id } })).toMatchObject({
      siteOwnerId: w.ownerRow,
    });
  });

  it("returns a released plot to Owner share for the same owner, and credits no owner on a plain booking", async () => {
    await ownerShare(1, w.ownerRow);
    const approved = await as(w.admin1).requests.decide({
      siteId: w.siteA,
      requestId: await send(1),
      decision: "approve",
    });
    if (approved.outcome !== "approved") throw new Error("expected approved");
    await as(w.staffA).holds.release({ siteId: w.siteA, holdId: approved.holdId, reason: "no_cash" });
    expect(await plotRow(1)).toMatchObject({
      status: "owner_share",
      siteOwnerId: w.ownerRow,
      reservedNote: "Family plot",
    });

    const plain = await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "direct", plotId: plot(2).id, buyer: { mobile: "9000000098", name: "Plain Buyer" } },
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise: 100_000n,
    });
    if (plain.outcome !== "booked") throw new Error(`expected booked, got ${plain.outcome}`);
    expect(await fixtures.booking.findUniqueOrThrow({ where: { id: plain.booking.id } })).toMatchObject({
      siteOwnerId: null,
    });
  });
});

describe("removing an owner who has Owner share plots (AC-18)", () => {
  const current = async () =>
    (
      await fixtures.siteOwner.findMany({ where: { siteId: w.siteA, deletedAt: null }, orderBy: { sharePct: "desc" } })
    ).map((row) => ({
      id: row.id,
      userId: row.userId,
      sharePct: row.sharePct.toFixed(2),
      canApproveReserved: row.canApproveReserved,
    }));

  it("refuses with the person and plots, counting a plot held from Owner share, and allows turning the switch off", async () => {
    await ownerShare(1, w.ownerRow);
    await ownerShare(2, w.ownerRow);
    const approved = await as(w.admin1).requests.decide({
      siteId: w.siteA,
      requestId: await send(2),
      decision: "approve",
    });
    expect(approved.outcome).toBe("approved");

    const removing = await as(w.admin1).sites.setOwners({
      siteId: w.siteA,
      expected: await current(),
      owners: [{ userId: w.owner2, sharePct: "100", canApproveReserved: true }],
    });
    expect(removing).toEqual({ outcome: "owner_has_plots", userId: w.owner, plotNumbers: ["1", "2"] });
    expect(await fixtures.siteOwner.count({ where: { siteId: w.siteA, deletedAt: null } })).toBe(2);

    const switchOff = await as(w.admin1).sites.setOwners({
      siteId: w.siteA,
      expected: await current(),
      owners: [
        { userId: w.owner, sharePct: "60", canApproveReserved: false },
        { userId: w.owner2, sharePct: "40", canApproveReserved: true },
      ],
    });
    expect(switchOff).toMatchObject({ outcome: "saved" });
  });
});
