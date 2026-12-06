import { randomUUID } from "node:crypto";

import { softDelete } from "@site-saathi/db";
import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor, denied, loggedText, type LogCall } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";
import { verhoeffCheckDigit } from "../kyc/rules";
import { PASS_TOKEN_PATTERN } from "./rules";

// Spec 0018, milestone 2: the thin thread against real Postgres, as the app login. An admin sets up and publishes a
// launch, staff register a buyer at the counter, fill their KYC basics through the registration, and take a fee with
// its receipt, and the pass is there to print.
const app = createTestClient({ poolMax: 8 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

const AADHAAR = `23456789012${verhoeffCheckDigit("23456789012")}`;
const CONTACT = { name: "Priya Shah", mobile: "9812345678", email: "privacy@builder.example" };
const FEE = 10_000n; // ₹100 per selection
const BUYER = { mobile: "9123400005", name: "Ravi Desai" };

let w: BookingWorld;
let live: ReturnType<typeof memoryLive>;
const logs: LogCall[][] = [];

const as = (userId: string) => {
  const caller = callerFor(resolver, userId, live.live);
  logs.push(caller.calls);
  return caller.caller;
};

/** India date `days` from today (UTC date is close enough), with the sample launch's 11:00 start that day. */
function futureTimes(days = 30) {
  const day = new Date();
  day.setUTCDate(day.getUTCDate() + days);
  const date = day.toISOString().slice(0, 10);
  return {
    startsAt: new Date(`${date}T05:30:00.000Z`), // 11:00 India time
    onlineClosesAt: new Date(`${date}T02:30:00.000Z`), // 08:00 India time
    cashDeadlineAt: new Date(`${date}T12:30:00.000Z`), // 18:00 India time
  };
}

const VALUES = () => ({
  ...futureTimes(),
  feePerSelectionPaise: FEE,
  maxSelections: 5,
  venueName: "Site office",
  venueAddress: null,
  officeMobile: "9876500000",
});

async function publishedLaunch() {
  const saved = await as(w.admin1).launches.save({
    siteId: w.siteA,
    launchId: null,
    expectedVersion: null,
    values: VALUES(),
  });
  if (saved.outcome !== "saved") throw new Error(saved.outcome);
  const published = await as(w.admin1).launches.publish({
    siteId: w.siteA,
    launchId: saved.launch.id,
    expectedVersion: saved.launch.version,
  });
  if (published.outcome !== "published") throw new Error(published.outcome);
  return published.launch;
}

async function registered(buyer = BUYER) {
  const result = await as(w.staffA).registrations.registerBuyer({ siteId: w.siteA, buyer });
  if (result.outcome !== "registered") throw new Error(result.outcome);
  return result;
}

/** Address, Aadhaar, and consent for a registration's buyer, through the person sheet's calls (AC-11). */
async function kycBasics(registrationId: string) {
  const staff = as(w.staffA).kyc;
  const saved = await staff.savePerson({
    siteId: w.siteA,
    registrationId,
    person: "buyer",
    expectedVersion: null,
    address: "7 Lake View, Ahmedabad",
    aadhaar: AADHAAR,
  });
  if (saved.outcome !== "saved") throw new Error(saved.outcome);
  const consent = await staff.recordConsent({
    siteId: w.siteA,
    registrationId,
    person: "buyer",
    noticeVersion: "1",
    agreed: true,
  });
  if (consent.outcome !== "consent_recorded") throw new Error(consent.outcome);
  return saved.kyc;
}

const fee = (registrationId: string, selections: number, extra: { clientRef?: string; expected?: bigint } = {}) =>
  as(w.staffA).registrations.recordFee({
    siteId: w.siteA,
    registrationId,
    selections,
    expectedFeePerSelectionPaise: extra.expected ?? FEE,
    clientRef: extra.clientRef ?? randomUUID(),
  });

const rejectedWith = (text: string) => ({
  meta: { driverAdapterError: { cause: { originalMessage: expect.stringContaining(text) } } },
});

beforeEach(async () => {
  live = memoryLive();
  logs.length = 0;
  w = await createBookingWorld(fixtures);
  await as(w.admin1).builder.setPrivacyContact({ tenantId: w.t1, ...CONTACT });
});

describe("the counter thread (AC-1, AC-2, AC-10 to AC-14)", () => {
  it("publishes a launch, registers a buyer, takes ₹300 for 3 selections with a receipt, and has a pass", async () => {
    const launch = await publishedLaunch();
    expect(launch).toMatchObject({ status: "published", feePerSelectionPaise: FEE, maxSelections: 5, version: 2 });

    const registration = await registered();
    expect(registration.number).toBe("AP/REG/0001");
    const kyc = await kycBasics(registration.registrationId);
    expect(kyc).toMatchObject({
      address: "7 Lake View, Ahmedabad",
      aadhaar: { masked: `XXXX XXXX ${AADHAAR.slice(-4)}` },
    });

    const taken = await fee(registration.registrationId, 3);
    expect(taken).toMatchObject({
      outcome: "fee_recorded",
      replayed: false,
      selectionsAllowed: 3,
      receipt: {
        copy: "original",
        purpose: "registration_fee",
        amountPaise: 30_000n,
        plot: null,
        bookingNumber: null,
        buyer: { name: BUYER.name, mobile: BUYER.mobile },
        registrationFee: {
          registrationNumber: "AP/REG/0001",
          selections: 3,
          feePerSelectionPaise: FEE,
          launchStartsAt: launch.startsAt,
          cashDeadlineAt: launch.cashDeadlineAt,
        },
      },
    });
    if (taken.outcome !== "fee_recorded") throw new Error(taken.outcome);
    expect(taken.payment.receiptNumber).toMatch(/^AP\/\d{4}-\d{2}\/\d{5}$/);

    const detail = await as(w.staffA).registrations.detail({
      siteId: w.siteA,
      registrationId: registration.registrationId,
    });
    expect(detail).toMatchObject({
      number: "AP/REG/0001",
      channel: "counter",
      customer: BUYER,
      kycMissing: [],
      selectionsAllowed: 3,
      feesPaise: 30_000n,
      fees: [{ selections: 3, amountPaise: 30_000n, receiptNumber: taken.payment.receiptNumber }],
    });

    const pass = await as(w.staffA).registrations.pass({
      siteId: w.siteA,
      registrationId: registration.registrationId,
    });
    expect(pass).toMatchObject({ outcome: "pass", number: "AP/REG/0001", name: BUYER.name, mobileLast4: "0005" });
    if (pass.outcome !== "pass") throw new Error(pass.outcome);
    expect(pass.token).toMatch(PASS_TOKEN_PATTERN);

    // The receipt reads again as a duplicate through payments.receipt.
    expect(await as(w.staffA).payments.receipt({ siteId: w.siteA, paymentId: taken.payment.id })).toMatchObject({
      copy: "duplicate",
      purpose: "registration_fee",
      registrationFee: { selections: 3 },
    });
    // Live events carry ids only; logs never the pass code.
    expect(live.published.map((event) => event.type)).toEqual([
      "launch.changed",
      "launch.changed",
      "registrations.changed",
      "registrations.changed",
    ]);
    expect(JSON.stringify(live.published)).not.toContain(pass.token);
    for (const calls of logs) {
      expect(loggedText(calls)).not.toContain(pass.token);
      expect(loggedText(calls)).not.toContain(BUYER.name);
    }
    const trail = await fixtures.auditEvent.findMany({ where: { entityId: registration.registrationId } });
    expect(trail.length).toBeGreaterThan(0);
    expect(
      JSON.stringify(trail, (_, value: unknown) => (typeof value === "bigint" ? String(value) : value)),
    ).not.toContain(pass.token);
  });

  it("shows a known mobile's saved name, never a new one, and answers already_registered the second time", async () => {
    await publishedLaunch();
    const first = await as(w.staffA).registrations.registerBuyer({
      siteId: w.siteA,
      buyer: { mobile: "9876543210", name: "Someone Else", address: "12 MG Road" },
    });
    expect(first).toMatchObject({ outcome: "registered" });
    const customer = await fixtures.customer.findFirstOrThrow({ where: { tenantId: w.t1, mobile: "9876543210" } });
    expect(customer.name).toBe("Asha Patel");
    expect(customer.address).toBe("12 MG Road");
    expect(
      await as(w.admin1).registrations.registerBuyer({
        siteId: w.siteA,
        buyer: { mobile: "9876543210", name: "Asha Patel", address: "Another road" },
      }),
    ).toEqual({ outcome: "already_registered", registrationId: (first as { registrationId: string }).registrationId });
    expect((await fixtures.customer.findUniqueOrThrow({ where: { id: customer.id } })).address).toBe("12 MG Road");
  });

  it("refuses to register before publish, on a draft, and on a site that is not open", async () => {
    expect(await as(w.staffA).registrations.registerBuyer({ siteId: w.siteA, buyer: BUYER })).toEqual({
      outcome: "registration_closed",
      reason: "not_published",
    });
    await publishedLaunch();
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "closed" } });
    expect(await as(w.staffA).registrations.registerBuyer({ siteId: w.siteA, buyer: BUYER })).toEqual({
      outcome: "site_not_open",
    });
    expect(await fixtures.customer.count({ where: { tenantId: w.t1, mobile: BUYER.mobile } })).toBe(0);
  });
});

describe("fees (AC-12)", () => {
  it("refuses a fee until the KYC basics are in, naming what is missing", async () => {
    await publishedLaunch();
    const { registrationId } = await registered();
    expect(await fee(registrationId, 1)).toEqual({
      outcome: "kyc_basics_missing",
      missing: ["address", "aadhaar", "consent"],
    });
    await as(w.staffA).kyc.savePerson({
      siteId: w.siteA,
      registrationId,
      person: "buyer",
      expectedVersion: null,
      address: "7 Lake View",
      aadhaar: AADHAAR,
    });
    expect(await fee(registrationId, 1)).toEqual({ outcome: "kyc_basics_missing", missing: ["consent"] });
    expect(await fixtures.payment.count({ where: { launchRegistrationId: registrationId } })).toBe(0);
  });

  it("keeps a registration under the cap, refuses a stale fee, and replays a resent clientRef", async () => {
    await publishedLaunch();
    const { registrationId } = await registered();
    await kycBasics(registrationId);
    const clientRef = randomUUID();
    const first = await fee(registrationId, 3, { clientRef });
    if (first.outcome !== "fee_recorded") throw new Error(first.outcome);

    expect(await fee(registrationId, 4)).toEqual({ outcome: "over_cap", cap: 5, allowed: 3 });
    expect(await fee(registrationId, 1, { expected: 20_000n })).toEqual({
      outcome: "fee_changed",
      feePerSelectionPaise: FEE,
    });
    const replay = await fee(registrationId, 3, { clientRef });
    expect(replay).toMatchObject({
      outcome: "fee_recorded",
      replayed: true,
      payment: first.payment,
      selectionsAllowed: 3,
      receipt: { copy: "duplicate" },
    });
    await denied(fee(registrationId, 2, { clientRef }), "BAD_REQUEST", "client_ref_reused");
    expect(await fixtures.payment.count({ where: { launchRegistrationId: registrationId } })).toBe(1);
  });

  it("answers client_ref_reused for a clientRef first used on another registration or another site", async () => {
    await publishedLaunch();
    const { registrationId } = await registered();
    await kycBasics(registrationId);
    const other = await registered({ mobile: "9123400006", name: "Meera Shah" });
    const clientRef = randomUUID();
    const first = await fee(registrationId, 1, { clientRef });
    if (first.outcome !== "fee_recorded") throw new Error(first.outcome);
    await denied(fee(other.registrationId, 1, { clientRef }), "BAD_REQUEST", "client_ref_reused");

    // Site B is the same builder's, so the buyer row and its KYC basics carry over to its launch.
    await fixtures.site.update({ where: { id: w.siteB }, data: { status: "pre_launch" } });
    const admin = as(w.admin1);
    const saved = await admin.launches.save({
      siteId: w.siteB,
      launchId: null,
      expectedVersion: null,
      values: VALUES(),
    });
    if (saved.outcome !== "saved") throw new Error(saved.outcome);
    const published = await admin.launches.publish({
      siteId: w.siteB,
      launchId: saved.launch.id,
      expectedVersion: saved.launch.version,
    });
    if (published.outcome !== "published") throw new Error(published.outcome);
    const onSiteB = await admin.registrations.registerBuyer({ siteId: w.siteB, buyer: BUYER });
    if (onSiteB.outcome !== "registered") throw new Error(onSiteB.outcome);
    const siteBRef = randomUUID();
    const siteBFee = await admin.registrations.recordFee({
      siteId: w.siteB,
      registrationId: onSiteB.registrationId,
      selections: 1,
      expectedFeePerSelectionPaise: FEE,
      clientRef: siteBRef,
    });
    if (siteBFee.outcome !== "fee_recorded") throw new Error(siteBFee.outcome);
    await denied(fee(registrationId, 1, { clientRef: siteBRef }), "BAD_REQUEST", "client_ref_reused");

    expect(await fixtures.payment.count({ where: { launchRegistrationId: registrationId } })).toBe(1);
    expect(await fixtures.payment.count({ where: { launchRegistrationId: other.registrationId } })).toBe(0);
  });

  it("never passes the cap when two staff take fees on one registration at once", async () => {
    await publishedLaunch();
    const { registrationId } = await registered();
    await kycBasics(registrationId);
    const results = await Promise.all([fee(registrationId, 3), fee(registrationId, 3)]);
    expect(results.map((result) => result.outcome).toSorted()).toEqual(["fee_recorded", "over_cap"]);
    const row = await fixtures.launchRegistration.findUniqueOrThrow({ where: { id: registrationId } });
    expect(row.selectionsAllowed).toBe(3);
  });

  it("takes fees through the preview and refuses them once selection opens", async () => {
    const launch = await publishedLaunch();
    const { registrationId } = await registered();
    await kycBasics(registrationId);
    const move = (startOffset: string) => fixtures.$executeRaw`
      UPDATE launch SET starts_at = now() + ${startOffset}::interval,
        online_closes_at = now() + ${startOffset}::interval - interval '1 hour',
        cash_deadline_at = now() + ${startOffset}::interval + interval '1 hour'
      WHERE id = ${launch.id}::uuid`;
    await move("-5 minutes");
    expect(await fee(registrationId, 1)).toMatchObject({ outcome: "fee_recorded" });
    expect(
      await as(w.staffA).registrations.registerBuyer({ siteId: w.siteA, buyer: { ...BUYER, mobile: "9123400006" } }),
    ).toEqual({
      outcome: "registration_closed",
      reason: "started",
    });
    await move("-11 minutes");
    expect(await fee(registrationId, 1)).toEqual({ outcome: "registration_closed", reason: "selection_open" });
  });

  it("checks selections against live fees at commit, and freezes the fee once one is recorded", async () => {
    const launch = await publishedLaunch();
    const { registrationId } = await registered();
    await kycBasics(registrationId);
    await fee(registrationId, 2);
    // A deferred trigger fails the commit itself, which the driver reports bare.
    await expect(
      fixtures.$transaction(
        (tx) => tx.$executeRaw`
        UPDATE launch_registration SET selections_allowed = selections_allowed + 1 WHERE id = ${registrationId}::uuid`,
      ),
    ).rejects.toThrow(/launch_registration_fees_match/);
    await expect(
      fixtures.$executeRaw`UPDATE launch SET fee_per_selection_paise = 20000 WHERE id = ${launch.id}::uuid`,
    ).rejects.toMatchObject(rejectedWith("launch_fee_frozen"));
    expect(
      await as(w.admin1).launches.save({
        siteId: w.siteA,
        launchId: launch.id,
        expectedVersion: launch.version,
        values: { ...VALUES(), feePerSelectionPaise: 20_000n },
      }),
    ).toEqual({ outcome: "fee_frozen" });
  });
});

describe("KYC through a registration (AC-11)", () => {
  it("names the other buyer's mobile ending for a duplicate Aadhaar, and saves nothing", async () => {
    await publishedLaunch();
    const first = await registered();
    await kycBasics(first.registrationId);
    const second = await registered({ mobile: "9123400006", name: "Meera Shah" });

    expect(
      await as(w.staffA).kyc.savePerson({
        siteId: w.siteA,
        registrationId: second.registrationId,
        person: "buyer",
        expectedVersion: null,
        address: "9 Hill Road",
        aadhaar: AADHAAR,
      }),
    ).toEqual({ outcome: "duplicate_aadhaar", mobileLast4: "0005", removed: false });
    expect(await fee(second.registrationId, 1)).toEqual({
      outcome: "kyc_basics_missing",
      missing: ["address", "aadhaar", "consent"],
    });
    for (const calls of logs) expect(loggedText(calls)).not.toContain(AADHAAR);
  });

  it("checks a registration's buyer against the live co applicants of all their bookings on the site", async () => {
    // The buyer booked before the launch, with a co applicant whose Aadhaar they now type as their own.
    const booked = await as(w.staffA).bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "direct", plotId: w.plots[0]!.id, buyer: BUYER },
      expectedListPricePaise: BOOKING_WORLD_PRICE_PAISE,
      plan: w.planA,
      amountPaise: 100_000n,
    });
    if (booked.outcome !== "booked") throw new Error(booked.outcome);
    const staff = as(w.staffA).kyc;
    const added = await staff.saveCoApplicant({
      siteId: w.siteA,
      bookingId: booked.booking.id,
      expectedPartiesVersion: 0,
      name: "Sunita Rao",
      mobile: "9123400099",
      relation: "spouse",
    });
    if (added.outcome !== "saved") throw new Error(added.outcome);
    await staff.savePerson({
      siteId: w.siteA,
      bookingId: booked.booking.id,
      person: "co_applicant",
      expectedVersion: 0,
      aadhaar: AADHAAR,
    });
    await publishedLaunch();
    const { registrationId } = await registered();

    expect(
      await staff.savePerson({
        siteId: w.siteA,
        registrationId,
        person: "buyer",
        expectedVersion: null,
        address: "7 Lake View",
        aadhaar: AADHAAR,
      }),
    ).toEqual({ outcome: "same_as_buyer", field: "aadhaar" });
  });

  it("records a withdrawal through the registration, so Consent is missing again until it is given again", async () => {
    const launch = await publishedLaunch();
    const { registrationId } = await registered();
    await kycBasics(registrationId);
    // The UTC date is never after the India date, so it is never a date after today.
    const today = new Date().toISOString().slice(0, 10);

    const withdrawn = await as(w.staffA).kyc.recordWithdrawal({
      siteId: w.siteA,
      registrationId,
      person: "buyer",
      receivedOn: today,
    });
    expect(withdrawn).toMatchObject({
      outcome: "withdrawal_recorded",
      kyc: { consent: null, lastWithdrawal: { receivedOn: today }, missing: expect.arrayContaining(["consent"]) },
    });
    expect(await fee(registrationId, 1)).toEqual({ outcome: "kyc_basics_missing", missing: ["consent"] });
    const listed = await as(w.staffA).registrations.list({ siteId: w.siteA, launchId: launch.id });
    expect(listed.rows).toMatchObject([{ id: registrationId, kycMissing: ["consent"] }]);

    const again = await as(w.staffA).kyc.recordConsent({
      siteId: w.siteA,
      registrationId,
      person: "buyer",
      noticeVersion: "1",
      agreed: true,
    });
    expect(again).toMatchObject({ outcome: "consent_recorded" });
    expect(await fee(registrationId, 1)).toMatchObject({ outcome: "fee_recorded", selectionsAllowed: 1 });
  });

  it("keeps another site's staff from a registration's KYC, even through their own site", async () => {
    await publishedLaunch();
    const { registrationId } = await registered();
    await denied(
      as(w.staffB).kyc.savePerson({
        siteId: w.siteB,
        registrationId,
        person: "buyer",
        expectedVersion: null,
        address: "7 Lake View",
      }),
      "FORBIDDEN",
      "no_role_on_site",
    );
    await denied(
      as(w.staffB).kyc.recordConsent({
        siteId: w.siteB,
        registrationId,
        person: "buyer",
        noticeVersion: "1",
        agreed: true,
      }),
      "FORBIDDEN",
      "no_role_on_site",
    );
    const buyer = await fixtures.customer.findFirstOrThrow({ where: { tenantId: w.t1, mobile: BUYER.mobile } });
    expect(buyer.address).toBeNull();
    expect(await fixtures.kycConsent.count({ where: { tenantId: w.t1 } })).toBe(0);
  });
});

describe("launch setup (AC-1 to AC-3)", () => {
  it("allows one live launch per site and refuses a stale save", async () => {
    const saved = await as(w.admin1).launches.save({
      siteId: w.siteA,
      launchId: null,
      expectedVersion: null,
      values: { maxSelections: 5 },
    });
    if (saved.outcome !== "saved") throw new Error(saved.outcome);
    expect(saved.launch).toMatchObject({ status: "draft", startsAt: null, feePerSelectionPaise: null, version: 1 });
    expect(
      await as(w.admin1).launches.save({ siteId: w.siteA, launchId: null, expectedVersion: null, values: VALUES() }),
    ).toEqual({ outcome: "launch_exists" });
    const again = await as(w.admin1).launches.save({
      siteId: w.siteA,
      launchId: saved.launch.id,
      expectedVersion: 1,
      values: VALUES(),
    });
    expect(again).toMatchObject({ outcome: "saved", launch: { version: 2, venueName: "Site office" } });
    expect(
      await as(w.admin1).launches.save({
        siteId: w.siteA,
        launchId: saved.launch.id,
        expectedVersion: 1,
        values: VALUES(),
      }),
    ).toEqual({ outcome: "stale" });
  });

  it("publishes only a complete draft with good times, on an open site, with a privacy contact", async () => {
    const saved = await as(w.admin1).launches.save({
      siteId: w.siteA,
      launchId: null,
      expectedVersion: null,
      values: { ...VALUES(), onlineClosesAt: null, officeMobile: null },
    });
    if (saved.outcome !== "saved") throw new Error(saved.outcome);
    const publish = (version: number) =>
      as(w.admin1).launches.publish({ siteId: w.siteA, launchId: saved.launch.id, expectedVersion: version });
    expect(await publish(1)).toEqual({ outcome: "incomplete", missing: ["onlineClosesAt", "officeMobile"] });

    const times = futureTimes();
    const nextDay = new Date(times.cashDeadlineAt.getTime() + 24 * 3_600_000);
    const edited = await as(w.admin1).launches.save({
      siteId: w.siteA,
      launchId: saved.launch.id,
      expectedVersion: 1,
      values: { ...VALUES(), cashDeadlineAt: nextDay },
    });
    expect(edited).toEqual({ outcome: "invalid_times", rule: "deadline_other_day" });
    await as(w.admin1).launches.save({
      siteId: w.siteA,
      launchId: saved.launch.id,
      expectedVersion: 1,
      values: VALUES(),
    });

    await fixtures.tenant.update({
      where: { id: w.t1 },
      data: { privacyContactName: null, privacyContactMobile: null, privacyContactEmail: null },
    });
    expect(await publish(2)).toEqual({ outcome: "privacy_contact_missing" });
    await as(w.admin1).builder.setPrivacyContact({ tenantId: w.t1, ...CONTACT });
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "draft" } });
    expect(await publish(2)).toEqual({ outcome: "site_not_open" });
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "pre_launch" } });
    expect(await publish(2)).toMatchObject({ outcome: "published", launch: { version: 3 } });
  });

  it("refuses every launch write on a Closed site", async () => {
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "closed" } });
    await denied(
      as(w.admin1).launches.save({ siteId: w.siteA, launchId: null, expectedVersion: null, values: VALUES() }),
      "PRECONDITION_FAILED",
      "site_closed",
    );
  });
});

describe("who reaches launches and registrations (AC-17, AC-18)", () => {
  it("lets staff read the setup but not change it, and keeps brokers, land owners, and accountants out", async () => {
    await publishedLaunch();
    const { registrationId } = await registered();
    expect(await as(w.staffA).launches.get({ siteId: w.siteA })).toMatchObject({
      launch: { status: "published" },
      ended: false,
      totals: { registrations: 1, withFee: 0, selectionsSold: 0, feesPaise: 0n },
      privacyContactSet: true,
    });
    await denied(
      as(w.staffA).launches.save({ siteId: w.siteA, launchId: null, expectedVersion: null, values: VALUES() }),
      "FORBIDDEN",
      "no_permission",
    );
    for (const userId of [w.multi, w.owner, w.accountant]) {
      await denied(as(userId).launches.get({ siteId: w.siteA }), "FORBIDDEN", "no_permission");
      await denied(as(userId).registrations.detail({ siteId: w.siteA, registrationId }), "FORBIDDEN", "no_permission");
      await denied(
        as(userId).registrations.registerBuyer({ siteId: w.siteA, buyer: BUYER }),
        "FORBIDDEN",
        "no_permission",
      );
    }
    // A customer reads only their own, through their own procedures.
    await denied(
      as(w.customer1.userId).registrations.detail({ siteId: w.siteA, registrationId }),
      "FORBIDDEN",
      "no_permission",
    );
    await denied(
      as(w.customer1.userId).registrations.pass({ siteId: w.siteA, registrationId }),
      "FORBIDDEN",
      "not_owner",
    );
  });

  it("counts a registered buyer as the site's customer, and keeps one with an unsettled fee from being deleted", async () => {
    await publishedLaunch();
    const { registrationId } = await registered();
    const customer = await fixtures.customer.findFirstOrThrow({ where: { tenantId: w.t1, mobile: BUYER.mobile } });
    await kycBasics(registrationId);
    // The buyer has no booking, payment, or hold here: their address (site customer filter) and masked Aadhaar (site
    // KYC filter) reach staff through the registration alone.
    expect(await as(w.staffA).registrations.detail({ siteId: w.siteA, registrationId })).toMatchObject({
      kyc: { address: "7 Lake View, Ahmedabad", aadhaar: { masked: `XXXX XXXX ${AADHAAR.slice(-4)}` } },
    });
    await fee(registrationId, 1);
    await expect(softDelete(fixtures, "customer", customer.id, { tenantId: w.t1, by: w.admin1 })).rejects.toMatchObject(
      {
        blockers: ["they have a registration fee to settle"],
      },
    );
  });
});
