import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor, denied } from "../../test/access-world";
import { createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";
import { verhoeffCheckDigit } from "../kyc/rules";

// Spec 0018, milestone 6: edits after publish, cancel, the registrations list, and pass reissue (AC-3, AC-4, AC-14,
// AC-15), against real Postgres.
const app = createTestClient({ poolMax: 6 });
const fixtures = createFixtureClient({ poolMax: 2 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

const CONTACT = { name: "Priya Shah", mobile: "9812345678", email: "privacy@builder.example" };
const FEE = 10_000n;

let w: BookingWorld;
let live: ReturnType<typeof memoryLive>;
let launch: { id: string; version: number };

const as = (userId: string) => callerFor(resolver, userId, live.live).caller;

function futureTimes(days = 30) {
  const day = new Date();
  day.setUTCDate(day.getUTCDate() + days);
  const date = day.toISOString().slice(0, 10);
  return {
    startsAt: new Date(`${date}T05:30:00.000Z`),
    onlineClosesAt: new Date(`${date}T02:30:00.000Z`),
    cashDeadlineAt: new Date(`${date}T12:30:00.000Z`),
  };
}

const VALUES = (overrides: Record<string, unknown> = {}) => ({
  ...futureTimes(),
  feePerSelectionPaise: FEE,
  maxSelections: 5,
  officeMobile: "9876500000",
  ...overrides,
});

const save = (values: Record<string, unknown>) =>
  as(w.admin1).launches.save({
    siteId: w.siteA,
    launchId: launch.id,
    expectedVersion: launch.version,
    values: VALUES(values),
  });

async function registerWithFee(mobile: string, name: string, selections: number) {
  const registered = await as(w.staffA).registrations.registerBuyer({ siteId: w.siteA, buyer: { mobile, name } });
  if (registered.outcome !== "registered") throw new Error(registered.outcome);
  if (selections > 0) {
    // A made up Aadhaar that passes the checks: 11 digits from the mobile after a leading 2, and its check digit.
    const aadhaar = `2${mobile.slice(-9)}1`;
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

beforeEach(async () => {
  live = memoryLive();
  w = await createBookingWorld(fixtures);
  const admin = as(w.admin1);
  await admin.builder.setPrivacyContact({ tenantId: w.t1, ...CONTACT });
  const saved = await admin.launches.save({ siteId: w.siteA, launchId: null, expectedVersion: null, values: VALUES() });
  if (saved.outcome !== "saved") throw new Error(saved.outcome);
  const published = await admin.launches.publish({
    siteId: w.siteA,
    launchId: saved.launch.id,
    expectedVersion: saved.launch.version,
  });
  if (published.outcome !== "published") throw new Error(published.outcome);
  launch = published.launch;
});

describe("edits after publish (AC-3)", () => {
  it("postpones within the rules, lets the cap rise, and never below what a registration bought", async () => {
    await registerWithFee("9123400061", "Ravi Desai", 4);
    const later = futureTimes(37);
    const postponed = await save(later);
    expect(postponed).toMatchObject({ outcome: "saved", launch: { startsAt: later.startsAt, version: 3 } });
    if (postponed.outcome !== "saved") throw new Error(postponed.outcome);
    launch = postponed.launch;

    expect(await save({ ...later, maxSelections: 3 })).toEqual({ outcome: "cap_below_allowed", maxAllowed: 4 });
    expect(await save({ ...later, maxSelections: 8 })).toMatchObject({
      outcome: "saved",
      launch: { maxSelections: 8 },
    });
    launch = (await as(w.admin1).launches.get({ siteId: w.siteA })).launch!;
    // A published launch checks every rule, so the start cannot move into the past.
    expect(
      await save({
        ...later,
        maxSelections: 8,
        startsAt: new Date(Date.now() - 60_000),
        onlineClosesAt: new Date(Date.now() - 120_000),
        cashDeadlineAt: new Date(Date.now() + 3_600_000),
      }),
    ).toEqual({ outcome: "invalid_times", rule: "start_in_past" });
  });

  it("is read only from the start on, apart from Cancel", async () => {
    await fixtures.$executeRaw`
      UPDATE launch SET starts_at = now() - interval '1 minute', online_closes_at = now() - interval '2 hours',
        cash_deadline_at = now() + interval '1 hour'
      WHERE id = ${launch.id}::uuid`;
    expect(await save({})).toEqual({ outcome: "started" });
    expect(
      await as(w.admin1).launches.cancel({
        siteId: w.siteA,
        launchId: launch.id,
        expectedVersion: launch.version,
        reason: "Heavy rain",
      }),
    ).toMatchObject({ outcome: "cancelled", launch: { status: "cancelled", cancelReason: "Heavy rain" } });
  });
});

describe("cancel (AC-4)", () => {
  it("closes registrations and fees, keeps the fees already taken, and frees the site for a new draft", async () => {
    const paid = await registerWithFee("9123400071", "Ravi Desai", 2);
    const cancelled = await as(w.admin1).launches.cancel({
      siteId: w.siteA,
      launchId: launch.id,
      expectedVersion: launch.version,
      reason: "Postponed to next month",
    });
    expect(cancelled).toMatchObject({ outcome: "cancelled" });
    expect(
      await as(w.staffA).registrations.registerBuyer({ siteId: w.siteA, buyer: { mobile: "9123400072", name: "B" } }),
    ).toEqual({ outcome: "registration_closed", reason: "cancelled" });
    expect(
      await as(w.staffA).registrations.recordFee({
        siteId: w.siteA,
        registrationId: paid.registrationId,
        selections: 1,
        expectedFeePerSelectionPaise: FEE,
        clientRef: randomUUID(),
      }),
    ).toEqual({ outcome: "registration_closed", reason: "cancelled" });
    expect(
      await as(w.staffA).registrations.reissuePass({ siteId: w.siteA, registrationId: paid.registrationId }),
    ).toEqual({
      outcome: "registration_closed",
      reason: "cancelled",
    });
    expect(await fixtures.payment.count({ where: { launchRegistrationId: paid.registrationId } })).toBe(1);
    expect(
      await as(w.admin1).launches.cancel({ siteId: w.siteA, launchId: launch.id, expectedVersion: 3, reason: "Again" }),
    ).toEqual({ outcome: "not_cancellable" });

    const overview = await as(w.staffA).launches.get({ siteId: w.siteA });
    expect(overview).toMatchObject({
      ended: true,
      launch: { status: "cancelled" },
      totals: { registrations: 1, feesPaise: 20_000n },
    });
    expect(
      await as(w.admin1).launches.save({
        siteId: w.siteA,
        launchId: null,
        expectedVersion: null,
        values: { maxSelections: 5 },
      }),
    ).toMatchObject({ outcome: "saved", launch: { status: "draft" } });
  });
});

describe("registrations.list (AC-15)", () => {
  it("lists newest first with KYC basics and fees, searches by name, mobile, and number, and pages by cursor", async () => {
    const first = await registerWithFee("9123400081", "Ravi Desai", 3);
    await registerWithFee("9123400082", "Meera Shah", 0);
    await registerWithFee("9811100083", "Asha Kumar", 0);

    const list = (input: { q?: string; cursor?: { createdAt: Date; id: string }; limit?: number }) =>
      as(w.staffA).registrations.list({ siteId: w.siteA, launchId: launch.id, ...input });
    const all = await list({});
    expect(all.rows.map((row) => row.number)).toEqual(["AP/REG/0003", "AP/REG/0002", "AP/REG/0001"]);
    expect(all.rows.at(-1)).toMatchObject({
      id: first.registrationId,
      channel: "counter",
      customer: { name: "Ravi Desai", mobile: "9123400081" },
      kycMissing: [],
      selectionsAllowed: 3,
      feesPaise: 30_000n,
    });
    expect(all.rows[0]!.kycMissing).toEqual(["address", "aadhaar", "consent"]);
    expect(
      JSON.stringify(all.rows, (_, value: unknown) => (typeof value === "bigint" ? String(value) : value)),
    ).not.toMatch(/passToken|pass_token/);

    expect((await list({ q: "shah" })).rows.map((row) => row.customer.name)).toEqual(["Meera Shah"]);
    expect((await list({ q: "98111" })).rows.map((row) => row.customer.name)).toEqual(["Asha Kumar"]);
    expect((await list({ q: "2" })).rows.map((row) => row.number)).toEqual(["AP/REG/0002"]);
    expect((await list({ q: "ap/reg/0001" })).rows.map((row) => row.number)).toEqual(["AP/REG/0001"]);

    const page = await list({ limit: 2 });
    expect(page.rows).toHaveLength(2);
    expect(page.nextCursor).not.toBeNull();
    const rest = await list({ limit: 2, cursor: page.nextCursor! });
    expect(rest.rows.map((row) => row.number)).toEqual(["AP/REG/0001"]);
    expect(rest.nextCursor).toBeNull();

    await denied(
      as(w.customer1.userId).registrations.list({ siteId: w.siteA, launchId: launch.id }),
      "FORBIDDEN",
      "no_permission",
    );
  });
});

describe("registrations.reissuePass (AC-14)", () => {
  it("replaces the code after a fee, so the old QR matches nothing; never before a fee", async () => {
    const unpaid = await registerWithFee("9123400091", "Neha Joshi", 0);
    expect(
      await as(w.staffA).registrations.reissuePass({ siteId: w.siteA, registrationId: unpaid.registrationId }),
    ).toEqual({
      outcome: "no_selections",
    });

    const paid = await registerWithFee("9123400092", "Ravi Desai", 1);
    const before = await fixtures.launchRegistration.findUniqueOrThrow({ where: { id: paid.registrationId } });
    expect(
      await as(w.admin1).registrations.reissuePass({ siteId: w.siteA, registrationId: paid.registrationId }),
    ).toEqual({
      outcome: "reissued",
    });
    const after = await fixtures.launchRegistration.findUniqueOrThrow({ where: { id: paid.registrationId } });
    expect(after.passToken).not.toBe(before.passToken);
    expect(await fixtures.launchRegistration.count({ where: { passToken: before.passToken } })).toBe(0);

    const trail = await fixtures.auditEvent.findMany({
      where: { entityId: paid.registrationId, action: "registration.reissue_pass" },
    });
    expect(trail).toHaveLength(1);
    const text = JSON.stringify(trail, (_, value: unknown) => (typeof value === "bigint" ? String(value) : value));
    expect(text).not.toContain(before.passToken);
    expect(text).not.toContain(after.passToken);
    expect(JSON.stringify(live.published)).not.toContain(after.passToken);
  });
});
