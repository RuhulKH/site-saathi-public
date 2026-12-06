import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor, denied } from "../../test/access-world";
import { createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";
import { LAUNCH_PAGE_READS_PER_MINUTE } from "./public";

// Spec 0018, milestone 3: the public launch page's data (AC-5, AC-18), against real Postgres, with no session.
const app = createTestClient({ poolMax: 4 });
const fixtures = createFixtureClient({ poolMax: 2 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

const CONTACT = { name: "Priya Shah", mobile: "9812345678", email: "privacy@builder.example" };

let w: BookingWorld;
let slug: string;
let live: ReturnType<typeof memoryLive>;

/** Anyone, with no session; `forwardedFor` as Caddy would set it, and the server's switch. */
const visitor = (request: { forwardedFor?: string | null; selfRegistration?: boolean } = {}) =>
  callerFor(resolver, null, live.live, undefined, undefined, request).caller.launches;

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

async function publish() {
  const admin = callerFor(resolver, w.admin1, live.live).caller;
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
  return published.launch;
}

beforeEach(async () => {
  live = memoryLive();
  w = await createBookingWorld(fixtures);
  slug = (await fixtures.site.findUniqueOrThrow({ where: { id: w.siteA } })).slug;
});

describe("launches.publicPage (AC-5)", () => {
  it("shows a published launch with Register when the switch is on, and at the office when it is off", async () => {
    const launch = await publish();
    const page = await visitor({ selfRegistration: true }).publicPage({ slug });
    expect(page).toMatchObject({
      state: "open",
      site: { name: "Site A" },
      launch: {
        id: launch.id,
        startsAt: launch.startsAt,
        cashDeadlineAt: launch.cashDeadlineAt,
        feePerSelectionPaise: 10_000n,
        maxSelections: 5,
        officeMobile: "9876500000",
        venue: null,
      },
      plots: { count: 6, minAreaSqft: 480, maxAreaSqft: 480 },
    });
    expect((await visitor().publicPage({ slug })).state).toBe("office_only");
    // Never a price, a plot, a status, or anyone's data.
    const text = JSON.stringify(page, (_, value: unknown) => (typeof value === "bigint" ? String(value) : value));
    for (const secret of ["Asha Patel", "9876543210", "available", "pricePaise", "plotId"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("says not open with no launch or only a draft, and follows how the latest ended launch ended", async () => {
    expect((await visitor().publicPage({ slug })).state).toBe("not_open");
    const launch = await publish();
    const admin = callerFor(resolver, w.admin1, live.live).caller;
    await admin.launches.cancel({
      siteId: w.siteA,
      launchId: launch.id,
      expectedVersion: launch.version,
      reason: "Rain",
    });
    expect(await visitor().publicPage({ slug })).toMatchObject({ state: "cancelled", launch: null });
    await admin.launches.save({ siteId: w.siteA, launchId: null, expectedVersion: null, values: { maxSelections: 5 } });
    expect((await visitor().publicPage({ slug })).state).toBe("not_open");
  });

  it("takes the latest ended launch by when it ended, closed or cancelled", async () => {
    const admin = callerFor(resolver, w.admin1, live.live).caller;
    // #24 closes launches; until then a fixture stamps one closed.
    const close = (id: string, closedAt: Date) =>
      fixtures.launch.update({
        where: { id },
        data: { status: "closed", closedAt, closedBy: w.admin1, version: { increment: 1 } },
      });
    const first = await publish();
    await close(first.id, new Date(Date.now() - 3_600_000));
    expect((await visitor().publicPage({ slug })).state).toBe("ended");

    // A cancel after an earlier close reads cancelled, on the page and on the Launch screen.
    const second = await publish();
    const cancelled = await admin.launches.cancel({
      siteId: w.siteA,
      launchId: second.id,
      expectedVersion: second.version,
      reason: "Rain",
    });
    if (cancelled.outcome !== "cancelled" || !cancelled.launch.cancelledAt) throw new Error(cancelled.outcome);
    expect((await visitor().publicPage({ slug })).state).toBe("cancelled");
    expect(await admin.launches.get({ siteId: w.siteA })).toMatchObject({ ended: true, launch: { id: second.id } });

    // And a close after that cancel reads ended again.
    const third = await publish();
    await close(third.id, new Date(cancelled.launch.cancelledAt.getTime() + 1_000));
    expect((await visitor().publicPage({ slug })).state).toBe("ended");
    expect(await admin.launches.get({ siteId: w.siteA })).toMatchObject({ ended: true, launch: { id: third.id } });
  });

  it("puts a Sold out or Closed site first, and finds no Draft, deleted, or unknown site", async () => {
    await publish();
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "sold_out" } });
    expect((await visitor({ selfRegistration: true }).publicPage({ slug })).state).toBe("sold_out");
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "closed" } });
    expect((await visitor().publicPage({ slug })).state).toBe("site_closed");

    const draftSlug = (await fixtures.site.findUniqueOrThrow({ where: { id: w.siteB } })).slug;
    await denied(visitor().publicPage({ slug: draftSlug }), "NOT_FOUND");
    await denied(visitor().publicPage({ slug: "no-such-site" }), "NOT_FOUND");
    await denied(visitor().publicPage({ slug: "Not A Slug!" }), "BAD_REQUEST");
  });
});

describe("the per address limit (AC-18)", () => {
  it("answers rate_limited past 60 reads a minute from one forwarded address, and never limits the Next server", async () => {
    await publish();
    const fromCaddy = visitor({ forwardedFor: "203.0.113.9" });
    for (let read = 0; read < LAUNCH_PAGE_READS_PER_MINUTE; read += 1) await fromCaddy.publicPage({ slug });
    await denied(fromCaddy.publicPage({ slug }), "TOO_MANY_REQUESTS", "rate_limited");
    // Another address, and the Next server's renders (no forwarded address), still read.
    await expect(visitor({ forwardedFor: "198.51.100.4" }).publicPage({ slug })).resolves.toBeTruthy();
    for (let read = 0; read < LAUNCH_PAGE_READS_PER_MINUTE + 5; read += 1) await visitor().publicPage({ slug });
  });
});
