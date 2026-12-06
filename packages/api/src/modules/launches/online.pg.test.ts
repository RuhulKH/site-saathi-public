import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor, loggedText, type LogCall } from "../../test/access-world";
import { createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";
import { verhoeffCheckDigit } from "../kyc/rules";
import { REGISTERS_PER_HOUR } from "./online";
import { PASS_TOKEN_PATTERN } from "./rules";

// Spec 0018, milestone 4: online registration (AC-7, AC-8) and a customer's own registration (AC-9), against real
// Postgres, as the app login.
const app = createTestClient({ poolMax: 8 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

const AADHAAR = `23456789012${verhoeffCheckDigit("23456789012")}`;
const CONTACT = { name: "Priya Shah", mobile: "9812345678", email: "privacy@builder.example" };

let w: BookingWorld;
let slug: string;
let live: ReturnType<typeof memoryLive>;
let launchId: string;
const logs: LogCall[][] = [];

/** A caller with the server switch on unless told otherwise. */
function as(userId: string, { selfRegistration = true } = {}) {
  const caller = callerFor(resolver, userId, live.live, undefined, undefined, { selfRegistration });
  logs.push(caller.calls);
  return caller.caller;
}

/** A brand new account with no role anywhere, as a sign up from the public page makes. */
async function newAccount(name = "Neha Joshi") {
  const user = await fixtures.user.create({
    data: { id: randomUUID(), name, email: `${randomUUID()}@example.test` },
  });
  return user.id;
}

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

beforeEach(async () => {
  live = memoryLive();
  logs.length = 0;
  w = await createBookingWorld(fixtures);
  slug = (await fixtures.site.findUniqueOrThrow({ where: { id: w.siteA } })).slug;
  const admin = as(w.admin1);
  await admin.builder.setPrivacyContact({ tenantId: w.t1, ...CONTACT });
  const saved = await admin.launches.save({
    siteId: w.siteA,
    launchId: null,
    expectedVersion: null,
    values: { ...futureTimes(), feePerSelectionPaise: 10_000n, maxSelections: 5, officeMobile: "9876500000" },
  });
  if (saved.outcome !== "saved") throw new Error(saved.outcome);
  const published = await admin.launches.publish({
    siteId: w.siteA,
    launchId: saved.launch.id,
    expectedVersion: saved.launch.version,
  });
  if (published.outcome !== "published") throw new Error(published.outcome);
  launchId = published.launch.id;
});

describe("launches.register (AC-7)", () => {
  it("makes a new account a customer of the site with a linked row and an online registration, once", async () => {
    const userId = await newAccount();
    const form = await as(userId).launches.registerForm({ slug });
    expect(form).toMatchObject({
      siteId: w.siteA,
      state: "open",
      prefill: { name: "Neha Joshi", mobile: "", locked: false },
      teamMember: false,
      registration: null,
    });

    const registered = await as(userId).launches.register({ slug, name: "Neha Joshi", mobile: "9123400011" });
    expect(registered).toMatchObject({ outcome: "registered", siteId: w.siteA, number: "AP/REG/0001" });
    if (registered.outcome !== "registered") throw new Error(registered.outcome);
    const customer = await fixtures.customer.findFirstOrThrow({ where: { tenantId: w.t1, mobile: "9123400011" } });
    expect(customer).toMatchObject({ name: "Neha Joshi", userId });
    expect(await fixtures.siteMember.findFirst({ where: { siteId: w.siteA, userId, role: "customer" } })).toBeTruthy();
    expect(
      await fixtures.launchRegistration.findUniqueOrThrow({ where: { id: registered.registrationId } }),
    ).toMatchObject({ channel: "online", customerId: customer.id, launchId });
    const trail = await fixtures.auditEvent.findMany({ where: { entityId: registered.registrationId } });
    expect(trail.map((entry) => [entry.action, entry.actorId])).toEqual([["registration.register_online", userId]]);
    expect(live.published.map((event) => event.type)).toContain("registrations.changed");

    // The new role works at once: the customer reads and fills their own KYC basics.
    expect(await as(userId).registrations.mine({ siteId: w.siteA })).toMatchObject({
      registration: { id: registered.registrationId, selectionsAllowed: 0 },
      kycMissing: ["address", "aadhaar", "consent"],
      pass: null,
    });
    await as(userId).kyc.saveMine({ siteId: w.siteA, expectedVersion: null, aadhaar: AADHAAR, address: "7 Lake View" });
    await as(userId).kyc.consentMine({ siteId: w.siteA, noticeVersion: "1", agreed: true });
    expect((await as(userId).registrations.mine({ siteId: w.siteA })).kycMissing).toEqual([]);

    // A second try finds the same registration; the form now shows the saved row read only.
    expect(await as(userId).launches.register({ slug, name: "Someone", mobile: "9123400012" })).toEqual({
      outcome: "already_registered",
      siteId: w.siteA,
      registrationId: registered.registrationId,
    });
    expect(await as(userId).launches.registerForm({ slug })).toMatchObject({
      prefill: { name: "Neha Joshi", mobile: "9123400011", locked: true },
      registration: { id: registered.registrationId },
    });
    for (const calls of logs) expect(loggedText(calls)).not.toContain("9123400011");
  });

  it("registers an account's own linked row under its saved name, ignoring what was typed", async () => {
    const registered = await as(w.customer1.userId).launches.register({
      slug,
      name: "Typed Name",
      mobile: "9123400019",
    });
    expect(registered).toMatchObject({ outcome: "registered" });
    if (registered.outcome !== "registered") throw new Error(registered.outcome);
    const row = await fixtures.launchRegistration.findUniqueOrThrow({
      where: { id: registered.registrationId },
      include: { customer: true },
    });
    expect(row.customer).toMatchObject({ id: w.customer1.customerId, name: "Asha Patel", mobile: "9876543210" });
    expect(await fixtures.customer.count({ where: { tenantId: w.t1, mobile: "9123400019" } })).toBe(0);
  });
});

describe("online registration refusals (AC-8)", () => {
  it("answers self_registration_off with the switch off, and writes nothing", async () => {
    const userId = await newAccount();
    expect(
      await as(userId, { selfRegistration: false }).launches.register({ slug, name: "Neha", mobile: "9123400011" }),
    ).toEqual({ outcome: "self_registration_off" });
    expect(await fixtures.customer.count({ where: { tenantId: w.t1, mobile: "9123400011" } })).toBe(0);
  });

  it("answers mobile_in_use for a mobile the builder already has, linked or not, and links nothing", async () => {
    const userId = await newAccount();
    // customer1's mobile is linked to their account; a walk in buyer's has no account at all.
    expect(await as(userId).launches.register({ slug, name: "Neha", mobile: "9876543210" })).toEqual({
      outcome: "mobile_in_use",
    });
    await as(w.staffA).registrations.registerBuyer({
      siteId: w.siteA,
      buyer: { mobile: "9123400022", name: "Walk In" },
    });
    expect(await as(userId).launches.register({ slug, name: "Neha", mobile: "9123400022" })).toEqual({
      outcome: "mobile_in_use",
    });
    expect(await fixtures.customer.count({ where: { tenantId: w.t1, userId } })).toBe(0);
    expect(await fixtures.siteMember.count({ where: { userId } })).toBe(0);
  });

  it("answers team_member for site staff, builder roles, and the super admin", async () => {
    for (const userId of [w.staffA, w.admin1, w.accountant, w.multi, w.superAdmin]) {
      expect(await as(userId).launches.register({ slug, name: "Team", mobile: "9123400033" }), userId).toEqual({
        outcome: "team_member",
      });
      expect((await as(userId).launches.registerForm({ slug })).teamMember, userId).toBe(true);
    }
  });

  it("closes online registration at online close, and on a site that is not open", async () => {
    const userId = await newAccount();
    await fixtures.$executeRaw`
      UPDATE launch SET online_closes_at = now() - interval '1 minute' WHERE id = ${launchId}::uuid`;
    expect(await as(userId).launches.register({ slug, name: "Neha", mobile: "9123400011" })).toEqual({
      outcome: "registration_closed",
      reason: "online_closed",
    });
    expect((await as(userId).launches.registerForm({ slug })).state).toBe("online_closed");
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "sold_out" } });
    expect(await as(userId).launches.register({ slug, name: "Neha", mobile: "9123400011" })).toEqual({
      outcome: "site_not_open",
    });
  });

  it("answers registration_closed with started from the launch's start on", async () => {
    const userId = await newAccount();
    await fixtures.$executeRaw`
      UPDATE launch SET starts_at = now() - interval '1 minute',
        online_closes_at = now() - interval '61 minutes',
        cash_deadline_at = now() + interval '1 hour'
      WHERE id = ${launchId}::uuid`;
    expect(await as(userId).launches.register({ slug, name: "Neha", mobile: "9123400011" })).toEqual({
      outcome: "registration_closed",
      reason: "started",
    });
    expect(await fixtures.launchRegistration.count({ where: { launchId } })).toBe(0);
  });

  it("answers registration_closed with cancelled after a cancel, then not_published while the next is a draft", async () => {
    const userId = await newAccount();
    const admin = as(w.admin1);
    const { version } = await fixtures.launch.findUniqueOrThrow({ where: { id: launchId } });
    const cancelled = await admin.launches.cancel({
      siteId: w.siteA,
      launchId,
      expectedVersion: version,
      reason: "Rain",
    });
    expect(cancelled).toMatchObject({ outcome: "cancelled" });
    expect(await as(userId).launches.register({ slug, name: "Neha", mobile: "9123400011" })).toEqual({
      outcome: "registration_closed",
      reason: "cancelled",
    });

    const draft = await admin.launches.save({
      siteId: w.siteA,
      launchId: null,
      expectedVersion: null,
      values: { ...futureTimes(), feePerSelectionPaise: 10_000n, maxSelections: 5, officeMobile: "9876500000" },
    });
    expect(draft).toMatchObject({ outcome: "saved", launch: { status: "draft" } });
    expect(await as(userId).launches.register({ slug, name: "Neha", mobile: "9123400011" })).toEqual({
      outcome: "registration_closed",
      reason: "not_published",
    });
    expect(await fixtures.launchRegistration.count({ where: { siteId: w.siteA } })).toBe(0);
    expect(await fixtures.customer.count({ where: { tenantId: w.t1, mobile: "9123400011" } })).toBe(0);
  });

  it("allows five tries an hour per account, then answers rate_limited", async () => {
    const userId = await newAccount();
    const outcomes = [];
    for (let call = 0; call <= REGISTERS_PER_HOUR; call += 1) {
      outcomes.push((await as(userId).launches.register({ slug, name: "Neha", mobile: "9876543210" })).outcome);
    }
    expect(outcomes).toEqual([...Array(REGISTERS_PER_HOUR).fill("mobile_in_use"), "rate_limited"]);
  });
});

describe("registrations.mine (AC-9)", () => {
  it("shows the pass once staff take a fee, and nothing of another customer's", async () => {
    const userId = await newAccount();
    const registered = await as(userId).launches.register({ slug, name: "Neha Joshi", mobile: "9123400011" });
    if (registered.outcome !== "registered") throw new Error(registered.outcome);
    await as(userId).kyc.saveMine({ siteId: w.siteA, expectedVersion: null, aadhaar: AADHAAR, address: "7 Lake View" });
    await as(userId).kyc.consentMine({ siteId: w.siteA, noticeVersion: "1", agreed: true });
    const fee = await as(w.staffA).registrations.recordFee({
      siteId: w.siteA,
      registrationId: registered.registrationId,
      selections: 2,
      expectedFeePerSelectionPaise: 10_000n,
      clientRef: randomUUID(),
    });
    expect(fee).toMatchObject({ outcome: "fee_recorded", selectionsAllowed: 2 });

    const mine = await as(userId).registrations.mine({ siteId: w.siteA });
    expect(mine).toMatchObject({
      registration: { number: "AP/REG/0001", selectionsAllowed: 2 },
      launch: { id: launchId, status: "published", feePerSelectionPaise: 10_000n, maxSelections: 5 },
      newerLaunchOpen: false,
      pass: { name: "Neha Joshi", mobileLast4: "0011" },
      fees: [{ selections: 2, amountPaise: 20_000n }],
    });
    // The launch carries its own status and no page state (milestone 8).
    expect(mine.launch).not.toHaveProperty("state");
    expect(mine.pass?.token).toMatch(PASS_TOKEN_PATTERN);
    // Their own fee receipt opens for them (AC-13).
    const receiptId = mine.fees[0]!.paymentId;
    expect(await as(userId).payments.receipt({ siteId: w.siteA, paymentId: receiptId })).toMatchObject({
      purpose: "registration_fee",
    });

    // customer1 is registered for nothing: they see the launch and no one else's registration.
    expect(await as(w.customer1.userId).registrations.mine({ siteId: w.siteA })).toMatchObject({
      registration: null,
      pass: null,
      fees: [],
      launch: { id: launchId },
      newerLaunchOpen: false,
    });
  });
});
