import { randomUUID } from "node:crypto";

import { createPrismaClient } from "@site-saathi/db";
import { createFixtureClient, createTestClient, FIXTURE_ACTOR } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor, denied } from "../../test/access-world";
import { createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";
import { verhoeffCheckDigit } from "../kyc/rules";

// Spec 0018, milestone 8 (the review fixes): no pass once the launch is cancelled or closed, My registration following
// the customer's latest registration, and each fee's selections from its amount (AC-9, AC-14, AC-15, AC-16), against
// real Postgres.
const app = createTestClient({ poolMax: 6 });
const fixtures = createFixtureClient({ poolMax: 2 });
/** The table owner, with the fixtures' audit context: only to hand edit a fee's stored receipt summary. */
const owner = createPrismaClient(
  {
    DATABASE_URL: (() => {
      const url = new URL(inject("ownerDatabaseUrl"));
      url.searchParams.set("options", `-c audit.actor_type=system -c audit.actor_id=${FIXTURE_ACTOR}`);
      return url.toString();
    })(),
  },
  { poolMax: 1 },
);
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect(), owner.$disconnect()]);
});

const CONTACT = { name: "Priya Shah", mobile: "9812345678", email: "privacy@builder.example" };
const FEE = 10_000n;
/** customer1's and customer2's mobiles in the booking world: staff registering these reach their linked rows. */
const ASHA = { mobile: "9876543210", name: "Asha Patel" };
const RAVI = { mobile: "9876543211", name: "Ravi Shah" };

let w: BookingWorld;
let live: ReturnType<typeof memoryLive>;
let launch: { id: string; version: number; startsAt: Date | null };

const as = (userId: string) => callerFor(resolver, userId, live.live).caller;
const mineOf = (userId: string) => as(userId).registrations.mine({ siteId: w.siteA });
const passFor = (userId: string, registrationId: string) =>
  as(userId).registrations.pass({ siteId: w.siteA, registrationId });

function futureTimes(days: number) {
  const day = new Date();
  day.setUTCDate(day.getUTCDate() + days);
  const date = day.toISOString().slice(0, 10);
  return {
    startsAt: new Date(`${date}T05:30:00.000Z`),
    onlineClosesAt: new Date(`${date}T02:30:00.000Z`),
    cashDeadlineAt: new Date(`${date}T12:30:00.000Z`),
  };
}

async function publishLaunch(days: number) {
  const admin = as(w.admin1);
  const saved = await admin.launches.save({
    siteId: w.siteA,
    launchId: null,
    expectedVersion: null,
    values: { ...futureTimes(days), feePerSelectionPaise: FEE, maxSelections: 5, officeMobile: "9876500000" },
  });
  if (saved.outcome !== "saved") throw new Error(saved.outcome);
  const published = await admin.launches.publish({
    siteId: w.siteA,
    launchId: saved.launch.id,
    expectedVersion: saved.launch.version,
  });
  if (published.outcome !== "published") throw new Error(published.outcome);
  return published.launch;
}

/** Staff register a buyer at the counter; with selections, they fill the KYC basics and take that fee. */
async function register(buyer: { mobile: string; name: string }, selections: number) {
  const registered = await as(w.staffA).registrations.registerBuyer({ siteId: w.siteA, buyer });
  if (registered.outcome !== "registered") throw new Error(registered.outcome);
  if (selections > 0) {
    // A made up Aadhaar that passes the checks: 11 digits from the mobile after a leading 2, and its check digit.
    const aadhaar = `2${buyer.mobile.slice(-9)}1`;
    await as(w.staffA).kyc.savePerson({
      siteId: w.siteA,
      registrationId: registered.registrationId,
      person: "buyer",
      expectedVersion: null,
      address: "7 Lake View",
      aadhaar: `${aadhaar}${verhoeffCheckDigit(aadhaar)}`,
    });
    await as(w.staffA).kyc.recordConsent({
      siteId: w.siteA,
      registrationId: registered.registrationId,
      person: "buyer",
      noticeVersion: "1",
      agreed: true,
    });
    const fee = await as(w.staffA).registrations.recordFee({
      siteId: w.siteA,
      registrationId: registered.registrationId,
      selections,
      expectedFeePerSelectionPaise: FEE,
      clientRef: randomUUID(),
    });
    if (fee.outcome !== "fee_recorded") throw new Error(fee.outcome);
  }
  return registered;
}

const cancel = () =>
  as(w.admin1).launches.cancel({
    siteId: w.siteA,
    launchId: launch.id,
    expectedVersion: launch.version,
    reason: "Heavy rain",
  });

/** #24 closes launches; until then a fixture stamps one closed. */
const close = (id: string) =>
  fixtures.launch.update({
    where: { id },
    data: { status: "closed", closedAt: new Date(), closedBy: w.admin1, version: { increment: 1 } },
  });

const setSiteStatus = (status: "sold_out" | "launched" | "pre_launch") =>
  fixtures.site.update({ where: { id: w.siteA }, data: { status } });

beforeEach(async () => {
  live = memoryLive();
  w = await createBookingWorld(fixtures);
  await as(w.admin1).builder.setPrivacyContact({ tenantId: w.t1, ...CONTACT });
  launch = await publishLaunch(30);
});

describe("the pass once the launch is cancelled or closed (AC-9, AC-14)", () => {
  it("shows a published launch's pass whatever the site's status, and none anywhere once it is cancelled", async () => {
    const paid = await register(ASHA, 2);
    const unpaid = await register(RAVI, 0);
    const { status: siteStatus } = await fixtures.site.findUniqueOrThrow({ where: { id: w.siteA } });

    // The pass follows the launch's status only: on a Sold out site the admin cancels the launch to end it.
    await setSiteStatus("sold_out");
    expect(await mineOf(w.customer1.userId)).toMatchObject({
      launch: { status: "published" },
      pass: { name: "Asha Patel" },
    });
    expect(await passFor(w.staffA, paid.registrationId)).toMatchObject({ outcome: "pass" });
    await setSiteStatus(siteStatus as "launched" | "pre_launch");

    expect(await cancel()).toMatchObject({ outcome: "cancelled" });
    expect(live.published.map((event) => event.type)).toContain("launch.changed");

    // The number, KYC basics, and fees stay; the pass goes.
    const mine = await mineOf(w.customer1.userId);
    expect(mine).toMatchObject({
      registration: { id: paid.registrationId, number: paid.number, selectionsAllowed: 2 },
      launch: { id: launch.id, status: "cancelled", officeMobile: "9876500000" },
      newerLaunchOpen: false,
      selectionGate: null,
      kycMissing: [],
      pass: null,
      fees: [{ selections: 2, amountPaise: 20_000n }],
    });
    expect(
      JSON.stringify(mine, (_, value: unknown) => (typeof value === "bigint" ? String(value) : value)),
    ).not.toMatch(/token/i);
    for (const userId of [w.staffA, w.admin1, w.customer1.userId]) {
      expect(await passFor(userId, paid.registrationId)).toEqual({
        outcome: "registration_closed",
        reason: "cancelled",
      });
    }
    // The closed reason comes before no_selections, so a registration with no fee answers it too.
    for (const userId of [w.staffA, w.customer2.userId]) {
      expect(await passFor(userId, unpaid.registrationId)).toEqual({
        outcome: "registration_closed",
        reason: "cancelled",
      });
    }
    // Access comes first: another customer's registration is FORBIDDEN before any closed reason.
    await denied(passFor(w.customer2.userId, paid.registrationId), "FORBIDDEN", "not_owner");

    // The notice reads the launch's own status, whatever the site's.
    await setSiteStatus("sold_out");
    expect(await mineOf(w.customer1.userId)).toMatchObject({ launch: { status: "cancelled" }, pass: null });
  });

  it("answers ended once the launch is closed, and returns no pass", async () => {
    const paid = await register(ASHA, 1);
    await close(launch.id);
    for (const userId of [w.staffA, w.customer1.userId]) {
      expect(await passFor(userId, paid.registrationId)).toEqual({ outcome: "registration_closed", reason: "ended" });
    }
    expect(await mineOf(w.customer1.userId)).toMatchObject({
      registration: { id: paid.registrationId },
      launch: { id: launch.id, status: "closed" },
      pass: null,
      fees: [{ selections: 1 }],
    });
  });
});

describe("My registration across two launches (AC-9, AC-16)", () => {
  it("follows the customer's latest registration and its own launch, while the gate follows the published one", async () => {
    const first = await register(ASHA, 1);
    await cancel();
    const second = await publishLaunch(40);

    // Registered only on the cancelled launch: its notice and receipts stay, with a link to the newer launch.
    expect(await mineOf(w.customer1.userId)).toMatchObject({
      registration: { id: first.registrationId },
      launch: { id: launch.id, status: "cancelled" },
      newerLaunchOpen: true,
      selectionGate: { startsAt: second.startsAt },
      pass: null,
      fees: [{ selections: 1, amountPaise: 10_000n }],
    });
    // The claim gate names the same launch the board's gate does, never the cancelled one.
    expect(await as(w.customer1.userId).holds.claim({ siteId: w.siteA, plotId: w.plots[0]!.id })).toEqual({
      outcome: "launch_not_open",
      startsAt: second.startsAt,
    });

    // Once they register on the newer launch, the page shows it with no notice.
    const next = await register(ASHA, 0);
    expect(await mineOf(w.customer1.userId)).toMatchObject({
      registration: { id: next.registrationId },
      launch: { id: second.id, status: "published" },
      newerLaunchOpen: false,
      selectionGate: { startsAt: second.startsAt },
      pass: null,
      fees: [],
    });

    // With no registration on the site, the published launch and nothing else.
    expect(await mineOf(w.customer2.userId)).toMatchObject({
      registration: null,
      launch: { id: second.id, status: "published" },
      newerLaunchOpen: false,
      pass: null,
      fees: [],
    });
  });
});

describe("each fee's selections (AC-9, AC-15)", () => {
  it("reads them from the amount over the launch's fee, so a hand edited receipt summary changes nothing", async () => {
    const paid = await register(ASHA, 3);
    // `payment_immutable` refuses any edit, so the table owner turns it off for this one audited statement.
    await owner.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE payment DISABLE TRIGGER payment_immutable`);
      await tx.$executeRaw`
        UPDATE payment SET receipt_summary = '{"kind": "registration_fee", "selections": 0}'::jsonb
        WHERE launch_registration_id = ${paid.registrationId}::uuid`;
      await tx.$executeRawUnsafe(`ALTER TABLE payment ENABLE TRIGGER payment_immutable`);
    });

    const detail = await as(w.staffA).registrations.detail({ siteId: w.siteA, registrationId: paid.registrationId });
    expect(detail.fees).toMatchObject([{ selections: 3, amountPaise: 30_000n }]);
    expect((await mineOf(w.customer1.userId)).fees).toMatchObject([{ selections: 3, amountPaise: 30_000n }]);
    const list = await as(w.staffA).registrations.list({ siteId: w.siteA, launchId: launch.id });
    expect(list.rows).toMatchObject([{ id: paid.registrationId, selectionsAllowed: 3, feesPaise: 30_000n }]);
  });
});
