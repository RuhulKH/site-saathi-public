import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor, denied } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { verhoeffCheckDigit } from "./rules";

// Spec 0017, milestone 4: a booking's co applicant with their own KYC, and its nominees with shares and guardians,
// each change guarded by the booking's parties_version. Against real Postgres, as the app login.
const app = createTestClient({ poolMax: 8 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

const AADHAAR = `23456789012${verhoeffCheckDigit("23456789012")}`;

let w: BookingWorld;
let booking: { id: string; customerId: string };

const as = (userId: string) => callerFor(resolver, userId).caller;

beforeEach(async () => {
  w = await createBookingWorld(fixtures);
  const booked = await as(w.staffA).bookings.create({
    siteId: w.siteA,
    clientRef: randomUUID(),
    source: { kind: "direct", plotId: w.plots[0]!.id, buyer: { mobile: "9123400001", name: "Kiran Rao" } },
    expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
    plan: w.planA,
    amountPaise: 100_000n,
  });
  if (booked.outcome !== "booked") throw new Error(booked.outcome);
  booking = await fixtures.booking.findUniqueOrThrow({
    where: { id: booked.booking.id },
    select: { id: true, customerId: true },
  });
});

const on = <T extends object>(input: T) => ({ siteId: w.siteA, bookingId: booking.id, ...input });
const SUNITA = { name: "Sunita Rao", mobile: "9123400099", relation: "spouse" as const, address: "12 MG Road" };

/** A nominee born `years` years before today (India date of the test machine is close enough for whole years). */
function bornYearsAgo(years: number) {
  const today = new Date();
  return `${today.getUTCFullYear() - years}-01-01`;
}

const nominee = (name: string, sharePercent: number, extra: Record<string, unknown> = {}) => ({
  name,
  relation: "son" as const,
  dateOfBirth: bornYearsAgo(30),
  sharePercent,
  ...extra,
});

describe("the co applicant (AC-12, AC-14)", () => {
  it("adds one with their own KYC record and data key, and changes their details on a second save", async () => {
    const added = await as(w.staffA).kyc.saveCoApplicant(on({ expectedPartiesVersion: 0, ...SUNITA }));
    expect(added).toMatchObject({ outcome: "saved", partiesVersion: 1 });
    if (added.outcome !== "saved") throw new Error("not saved");
    const [record] = await fixtures.$queryRaw<{ kind: string; keys: number }[]>`
      SELECT r.kind::text AS kind, (SELECT count(*)::int FROM kyc_data_key k WHERE k.kyc_record_id = r.id) AS keys
      FROM kyc_record r WHERE r.id = ${added.recordId}::uuid`;
    expect(record).toEqual({ kind: "co_applicant", keys: 1 });

    const changed = await as(w.admin1).kyc.saveCoApplicant(
      on({ expectedPartiesVersion: 1, ...SUNITA, name: "Sunita K Rao", email: "sunita@example.test" }),
    );
    expect(changed).toMatchObject({ outcome: "saved", coApplicantId: added.coApplicantId, recordId: added.recordId });
    const kyc = await as(w.staffA).kyc.forBooking(on({}));
    expect(kyc.coApplicant).toMatchObject({
      name: "Sunita K Rao",
      email: "sunita@example.test",
      relation: "spouse",
      kyc: { recordId: added.recordId, address: "12 MG Road", status: "incomplete" },
    });
    expect(kyc.partiesVersion).toBe(2);
  });

  it("refuses a stale parties version and writes nothing", async () => {
    await as(w.staffA).kyc.saveCoApplicant(on({ expectedPartiesVersion: 0, ...SUNITA }));
    expect(await as(w.admin1).kyc.saveCoApplicant(on({ expectedPartiesVersion: 0, ...SUNITA, name: "X" }))).toEqual({
      outcome: "stale",
    });
    expect((await as(w.staffA).kyc.forBooking(on({}))).coApplicant?.name).toBe("Sunita Rao");
  });

  it("takes the co applicant's KYC like the buyer's, and the booking is as complete as the lower of the two", async () => {
    const added = await as(w.staffA).kyc.saveCoApplicant(on({ expectedPartiesVersion: 0, ...SUNITA }));
    if (added.outcome !== "saved") throw new Error("not saved");
    const saved = await as(w.staffA).kyc.savePerson(
      on({ person: "co_applicant" as const, expectedVersion: 0, aadhaar: AADHAAR, occupation: "Nurse" }),
    );
    expect(saved).toMatchObject({
      outcome: "saved",
      kyc: { occupation: "Nurse", aadhaar: { masked: expect.any(String) } },
    });
    expect((await as(w.owner).bookings.detail(on({}))).kycStatus).toBe("incomplete");
  });

  it("removes the co applicant but keeps their KYC record, and a new one gets a new record", async () => {
    const first = await as(w.staffA).kyc.saveCoApplicant(on({ expectedPartiesVersion: 0, ...SUNITA }));
    if (first.outcome !== "saved") throw new Error("not saved");
    expect(await as(w.staffA).kyc.removeCoApplicant(on({ expectedPartiesVersion: 1 }))).toEqual({
      outcome: "removed",
      partiesVersion: 2,
    });
    expect((await as(w.staffA).kyc.forBooking(on({}))).coApplicant).toBeNull();
    const [kept] = await fixtures.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM kyc_record WHERE id = ${first.recordId}::uuid`;
    expect(kept?.id).toBe(first.recordId);
    expect(await as(w.staffA).kyc.removeCoApplicant(on({ expectedPartiesVersion: 2 }))).toEqual({
      outcome: "no_co_applicant",
    });

    const second = await as(w.staffA).kyc.saveCoApplicant(on({ expectedPartiesVersion: 2, ...SUNITA }));
    expect(second).toMatchObject({ outcome: "saved" });
    if (second.outcome !== "saved") throw new Error("not saved");
    expect(second.recordId).not.toBe(first.recordId);
  });
});

describe("the nominees (AC-13, AC-14)", () => {
  it("saves up to 4 nominees with shares adding up to 100, in display order", async () => {
    const saved = await as(w.staffA).kyc.saveNominees(
      on({
        expectedPartiesVersion: 0,
        nominees: [nominee("Arjun", 60), nominee("Meera", 40, { mobile: "9123400044" })],
      }),
    );
    expect(saved).toMatchObject({
      outcome: "saved",
      partiesVersion: 1,
      nominees: [
        { position: 1, name: "Arjun", sharePercent: 60 },
        { position: 2, name: "Meera", sharePercent: 40, mobile: "9123400044" },
      ],
    });
  });

  it("refuses shares that do not add up to 100, and writes nothing", async () => {
    expect(
      await as(w.staffA).kyc.saveNominees(
        on({ expectedPartiesVersion: 0, nominees: [nominee("A", 60), nominee("B", 30)] }),
      ),
    ).toEqual({ outcome: "shares_not_100" });
    expect(await fixtures.bookingNominee.count({ where: { bookingId: booking.id } })).toBe(0);
    expect((await as(w.staffA).kyc.forBooking(on({}))).partiesVersion).toBe(0);
  });

  it("needs a guardian for a nominee under 18, and drops one given for an adult", async () => {
    const minor = nominee("Kid", 50, { dateOfBirth: bornYearsAgo(10) });
    expect(
      await as(w.staffA).kyc.saveNominees(on({ expectedPartiesVersion: 0, nominees: [nominee("Adult", 50), minor] })),
    ).toEqual({ outcome: "guardian_required", index: 1 });
    const saved = await as(w.staffA).kyc.saveNominees(
      on({
        expectedPartiesVersion: 0,
        nominees: [nominee("Adult", 50, { guardianName: "Not needed" }), { ...minor, guardianName: "Kiran Rao" }],
      }),
    );
    expect(saved).toMatchObject({
      outcome: "saved",
      nominees: [
        { name: "Adult", guardianName: null },
        { name: "Kid", guardianName: "Kiran Rao" },
      ],
    });
  });

  it("refuses a date of birth after today, a fifth nominee, and an id from elsewhere", async () => {
    await denied(
      as(w.staffA).kyc.saveNominees(
        on({ expectedPartiesVersion: 0, nominees: [nominee("Later", 100, { dateOfBirth: "2999-01-01" })] }),
      ),
      "BAD_REQUEST",
    );
    await denied(
      as(w.staffA).kyc.saveNominees(
        on({ expectedPartiesVersion: 0, nominees: [20, 20, 20, 20, 20].map((share, n) => nominee(`N${n}`, share)) }),
      ),
      "BAD_REQUEST",
    );
    await denied(
      as(w.staffA).kyc.saveNominees(
        on({ expectedPartiesVersion: 0, nominees: [nominee("Ghost", 100, { id: randomUUID() })] }),
      ),
      "BAD_REQUEST",
    );
  });

  it("reorders, swaps shares, removes, and adds in one save, keeping kept ids", async () => {
    const saved = await as(w.staffA).kyc.saveNominees(
      on({ expectedPartiesVersion: 0, nominees: [nominee("Arjun", 70), nominee("Meera", 20), nominee("Ravi", 10)] }),
    );
    if (saved.outcome !== "saved") throw new Error(saved.outcome);
    const [arjun, meera, ravi] = saved.nominees;
    const next = await as(w.admin1).kyc.saveNominees(
      on({
        expectedPartiesVersion: 1,
        nominees: [
          nominee("Meera", 50, { id: meera!.id }),
          nominee("Arjun", 25, { id: arjun!.id }),
          nominee("Asha", 25),
        ],
      }),
    );
    expect(next).toMatchObject({
      outcome: "saved",
      partiesVersion: 2,
      nominees: [
        { id: meera!.id, position: 1, sharePercent: 50 },
        { id: arjun!.id, position: 2, sharePercent: 25 },
        { name: "Asha", position: 3, sharePercent: 25 },
      ],
    });
    const removed = await fixtures.bookingNominee.findFirst({ where: { id: ravi!.id, deletedAt: { not: null } } });
    expect(removed?.deletedBy).toBe(w.admin1);
    expect(await as(w.staffA).kyc.saveNominees(on({ expectedPartiesVersion: 2, nominees: [] }))).toMatchObject({
      outcome: "saved",
      nominees: [],
    });
  });

  it("refuses a stale parties version", async () => {
    await as(w.staffA).kyc.saveNominees(on({ expectedPartiesVersion: 0, nominees: [nominee("A", 100)] }));
    expect(
      await as(w.admin1).kyc.saveNominees(on({ expectedPartiesVersion: 0, nominees: [nominee("B", 100)] })),
    ).toEqual({ outcome: "stale" });
  });
});

describe("who changes the parties (AC-15, AC-16)", () => {
  it("refuses brokers, land owners, accountants, and customers", async () => {
    for (const userId of [w.multi, w.owner, w.accountant, w.customer1.userId]) {
      await denied(
        as(userId).kyc.saveCoApplicant(on({ expectedPartiesVersion: 0, ...SUNITA })),
        "FORBIDDEN",
        "no_permission",
      );
      await denied(
        as(userId).kyc.saveNominees(on({ expectedPartiesVersion: 0, nominees: [] })),
        "FORBIDDEN",
        "no_permission",
      );
      await denied(as(userId).kyc.removeCoApplicant(on({ expectedPartiesVersion: 0 })), "FORBIDDEN", "no_permission");
    }
  });
});
