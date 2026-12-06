import { randomUUID } from "node:crypto";

import { createPrismaClient } from "@site-saathi/db";
import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { publishTestPriceList, TEST_BASE_RATE_PAISE } from "@site-saathi/db/test/prices";
import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { callerFor as callerWith, denied, loggedText } from "../../test/access-world";
import { BOOKING_WORLD_PRICE_PAISE, createBookingWorld, type BookingWorld } from "../../test/booking-world";
import { memoryLive } from "../../test/memory-live";
import { MAX_RATE_PAISE_PER_SQFT } from "./rules";

// Spec 0010: price lists and the priced booking against real Postgres, as the app login.
const app = createTestClient({ poolMax: 20 });
const fixtures = createFixtureClient({ poolMax: 4 });
// The owner login, only to add and drop a test trigger (the app login cannot change tables).
const owner = createPrismaClient({ DATABASE_URL: inject("ownerDatabaseUrl") }, { poolMax: 1 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect(), owner.$disconnect()]);
});

let w: BookingWorld;
let live: ReturnType<typeof memoryLive>;

beforeEach(async () => {
  w = await createBookingWorld(fixtures, { plotCount: 8 });
  live = memoryLive();
});

const as = (userId: string) => callerWith(resolver, userId, live.live).caller;
const plot = (n: number) => w.plots[n - 1]!;
const OLD_PRICE = BOOKING_WORLD_PRICE_PAISE;
const AMOUNT = 1_00_000_00n;

/** A fresh draft on site A, copied from the list in force, saved with these rates. */
async function savedDraft(content: { baseRatePaisePerSqft: bigint | null; premiums?: unknown[]; charges?: unknown[] }) {
  const admin = as(w.admin1).prices;
  const started = await admin.startDraft({ siteId: w.siteA });
  const saved = await admin.saveDraft({
    siteId: w.siteA,
    priceListId: started.priceListId,
    updatedAt: started.updatedAt,
    note: null,
    baseRatePaisePerSqft: content.baseRatePaisePerSqft,
    premiums: (content.premiums ?? []) as never,
    charges: (content.charges ?? []) as never,
  });
  if (saved.outcome !== "saved") throw new Error(`save: ${saved.outcome}`);
  return { priceListId: started.priceListId, updatedAt: saved.updatedAt };
}

/** Publishes a new version now through the real procedure: ₹4,000 per sq.ft unless told otherwise. */
async function publishNow(baseRatePaisePerSqft = 400_000n) {
  const draft = await savedDraft({ baseRatePaisePerSqft });
  const result = await as(w.admin1).prices.publish({ siteId: w.siteA, ...draft, when: { kind: "now" } });
  if (result.outcome !== "published") throw new Error(`publish: ${result.outcome}`);
  return { ...result, priceListId: draft.priceListId };
}

async function claim(userId: string, n: number) {
  const result = await as(userId).holds.claim({ siteId: w.siteA, plotId: plot(n).id });
  if (result.outcome !== "held") throw new Error(`claim ${n}: ${result.outcome}`);
  return result.hold.id;
}

const bookHold = (holdId: string, expectedListPricePaise: bigint, extra: { clientRef?: string } = {}) =>
  as(w.staffA).bookings.create({
    siteId: w.siteA,
    clientRef: extra.clientRef ?? randomUUID(),
    source: { kind: "hold", holdId },
    expectedListPricePaise,
    plan: w.planA,
    amountPaise: AMOUNT,
  });

const bookDirect = (
  n: number,
  expectedListPricePaise: bigint,
  extra: { userId?: string; clientRef?: string; discount?: { amountPaise: bigint; reason: string } } = {},
) =>
  as(extra.userId ?? w.staffA).bookings.create({
    siteId: w.siteA,
    clientRef: extra.clientRef ?? randomUUID(),
    source: {
      kind: "direct",
      plotId: plot(n).id,
      buyer: { mobile: `90000${String(n).padStart(5, "0")}`, name: "Buyer" },
    },
    expectedListPricePaise,
    plan: w.planA,
    amountPaise: AMOUNT,
    ...(extra.discount ? { discount: extra.discount } : {}),
  });

describe("prices.current and who sees what (AC-1, AC-8, AC-9)", () => {
  it("gives every map viewer the list in force, with no note and never an upcoming version", async () => {
    await publishTestPriceList(
      fixtures,
      { tenantId: w.t1, siteId: w.siteA },
      {
        effectiveFrom: new Date(Date.now() + 3_600_000),
        baseRatePaisePerSqft: 1n,
      },
    );

    const { list } = await as(w.customer1.userId).prices.current({ siteId: w.siteA });

    expect(list).toEqual({
      id: w.priceListA,
      version: 1,
      effectiveFrom: expect.any(Date),
      baseRatePaisePerSqft: 375_000n,
      premiums: [],
      charges: [],
    });
  });

  it("shows the Prices page to the admin and the accountant, and refuses staff, owner, and buyers", async () => {
    await expect(as(w.accountant).prices.overview({ siteId: w.siteA })).resolves.toMatchObject({
      inForce: { id: w.priceListA, publishedByName: null },
      upcoming: null,
      draft: null,
    });
    for (const userId of [w.staffA, w.owner, w.customer1.userId]) {
      await denied(as(userId).prices.overview({ siteId: w.siteA }), "FORBIDDEN", "no_permission");
    }
    const started = await as(w.admin1).prices.startDraft({ siteId: w.siteA });
    expect((await as(w.admin1).prices.overview({ siteId: w.siteA })).draft).toEqual({
      id: started.priceListId,
      version: 2,
      updatedAt: started.updatedAt,
    });
    expect((await as(w.accountant).prices.overview({ siteId: w.siteA })).draft).toBeNull();
    await denied(
      as(w.accountant).prices.version({ siteId: w.siteA, priceListId: started.priceListId }),
      "FORBIDDEN",
      "no_permission",
    );
    await denied(
      as(w.accountant).prices.saveDraft({
        siteId: w.siteA,
        priceListId: started.priceListId,
        updatedAt: started.updatedAt,
        note: null,
        baseRatePaisePerSqft: 1n,
        premiums: [],
        charges: [],
      }),
      "FORBIDDEN",
      "no_permission",
    );
  });
});

describe("drafts (AC-2, AC-3)", () => {
  it("copies the highest published version's rates, not its note, or starts blank with the four standard charges", async () => {
    const copied = await as(w.admin1).prices.startDraft({ siteId: w.siteA });
    expect(await as(w.admin1).prices.version({ siteId: w.siteA, priceListId: copied.priceListId })).toMatchObject({
      version: 2,
      status: "draft",
      basedOnId: w.priceListA,
      note: null,
      baseRatePaisePerSqft: 375_000n,
    });

    const blank = await as(w.admin1).prices.startDraft({ siteId: w.siteB });
    const draft = await as(w.admin1).prices.version({ siteId: w.siteB, priceListId: blank.priceListId });
    expect(draft).toMatchObject({ version: 1, basedOnId: null, baseRatePaisePerSqft: null, premiums: [] });
    expect(draft.charges.map(({ code, basis, amountPaise }) => ({ code, basis, amountPaise }))).toEqual([
      { code: "development", basis: "per_sqft", amountPaise: null },
      { code: "legal", basis: "flat", amountPaise: null },
      { code: "registration", basis: "flat", amountPaise: null },
      { code: "maintenance_deposit", basis: "flat", amountPaise: null },
    ]);
  });

  it("makes one draft and one draft_exists from two starts", async () => {
    const [first, second] = await Promise.all([
      as(w.admin1).prices.startDraft({ siteId: w.siteA }),
      as(w.superAdmin).prices.startDraft({ siteId: w.siteA }),
    ]);

    expect([first.outcome, second.outcome].toSorted()).toEqual(["draft_exists", "started"]);
    expect(first.priceListId).toBe(second.priceListId);
    expect(await fixtures.priceList.count({ where: { siteId: w.siteA, status: "draft" } })).toBe(1);
  });

  it("saves on the token, refuses a stale one and duplicates, and records site.set_prices in the audit trail", async () => {
    const started = await as(w.admin1).prices.startDraft({ siteId: w.siteA });
    const save = (updatedAt: Date, premiums: unknown[] = []) =>
      as(w.admin1).prices.saveDraft({
        siteId: w.siteA,
        priceListId: started.priceListId,
        updatedAt,
        note: " Diwali ",
        baseRatePaisePerSqft: 380_000n,
        premiums: premiums as never,
        charges: [],
      });

    const saved = await save(started.updatedAt);
    expect(saved.outcome).toBe("saved");
    expect(await save(started.updatedAt)).toEqual({ outcome: "stale_draft" });
    const corner = () => ({ id: randomUUID(), when: "corner", ratePaisePerSqft: 10_000n });
    expect(await save(started.updatedAt, [corner(), corner()])).toEqual({ outcome: "duplicate_premium" });
    expect(await fixtures.priceList.findUniqueOrThrow({ where: { id: started.priceListId } })).toMatchObject({
      note: "Diwali",
      baseRatePaisePerSqft: 380_000n,
    });
    const entries = await fixtures.auditEvent.findMany({
      where: { entityType: "price_list", entityId: started.priceListId },
      orderBy: { seq: "asc" },
    });
    expect(entries.map((entry) => [entry.op, entry.action, entry.actorId])).toEqual([
      ["insert", "site.set_prices", w.admin1],
      ["update", "site.set_prices", w.admin1],
    ]);
  });
});

describe("publish now (AC-6, AC-7)", () => {
  it("refuses a draft with missing amounts or a plot left with no price, and publishes nothing", async () => {
    const started = await as(w.admin1).prices.startDraft({ siteId: w.siteB });
    const blank = await as(w.admin1).prices.publish({
      siteId: w.siteB,
      priceListId: started.priceListId,
      updatedAt: started.updatedAt,
      when: { kind: "now" },
    });
    expect(blank).toMatchObject({
      outcome: "invalid",
      problems: expect.arrayContaining([{ kind: "base_rate_missing" }]),
    });

    await fixtures.plot.update({ where: { id: plot(3).id }, data: { isCorner: true } });
    const rebate = await savedDraft({
      baseRatePaisePerSqft: 100_000n,
      premiums: [{ id: randomUUID(), when: "corner", ratePaisePerSqft: -100_000n }],
    });
    const result = await as(w.admin1).prices.publish({ siteId: w.siteA, ...rebate, when: { kind: "now" } });
    expect(result).toEqual({
      outcome: "invalid",
      problems: [{ kind: "plot_not_priced", plotNumber: "3", reason: "rate_not_positive" }],
    });
    expect((await as(w.customer1.userId).prices.current({ siteId: w.siteA })).list?.id).toBe(w.priceListA);
  });

  it("puts the version in force at one instant, and tells open screens after commit", async () => {
    live.published.length = 0;
    const published = await publishNow();

    const row = await fixtures.priceList.findUniqueOrThrow({ where: { id: published.priceListId } });
    expect(row).toMatchObject({ status: "published", publishedBy: w.admin1, version: 2 });
    expect(row.effectiveFrom).toEqual(row.publishedAt);
    expect((await as(w.customer1.userId).prices.current({ siteId: w.siteA })).list?.id).toBe(published.priceListId);
    expect(live.published).toContainEqual({
      type: "prices.changed",
      siteId: w.siteA,
      priceListId: published.priceListId,
      scope: "in_force",
      at: expect.any(String),
    });
  });

  it("refuses upcoming_exists while another version has not yet taken effect", async () => {
    const upcoming = await publishTestPriceList(
      fixtures,
      { tenantId: w.t1, siteId: w.siteA },
      {
        effectiveFrom: new Date(Date.now() + 3_600_000),
      },
    );
    const draft = await savedDraft({ baseRatePaisePerSqft: 400_000n });

    expect(await as(w.admin1).prices.publish({ siteId: w.siteA, ...draft, when: { kind: "now" } })).toEqual({
      outcome: "upcoming_exists",
      priceListId: upcoming.id,
    });
  });
});

describe("booking at the computed price (AC-12 to AC-15)", () => {
  it("books at the list price and freezes the breakup into the booking", async () => {
    const result = await bookDirect(1, OLD_PRICE);

    expect(result).toMatchObject({ outcome: "booked", receipt: { totalPaise: OLD_PRICE } });
    const booking = await fixtures.booking.findFirstOrThrow({ where: { plotId: plot(1).id } });
    expect(booking).toMatchObject({ priceListId: w.priceListA, listPricePaise: OLD_PRICE, totalPaise: OLD_PRICE });
  });

  it("keeps a hold's list after a price change, while Book now takes the new one", async () => {
    const holdId = await claim(w.customer1.userId, 2);
    expect((await fixtures.hold.findUniqueOrThrow({ where: { id: holdId } })).priceListId).toBe(w.priceListA);
    const published = await publishNow();
    const newPrice = 400_000n * 480n;

    expect(await as(w.staffA).prices.quote({ siteId: w.siteA, source: { kind: "hold", holdId } })).toMatchObject({
      outcome: "priced",
      priceListId: w.priceListA,
      listPricePaise: OLD_PRICE,
    });
    await expect(bookHold(holdId, OLD_PRICE)).resolves.toMatchObject({ outcome: "booked" });
    await expect(bookDirect(3, newPrice)).resolves.toMatchObject({ outcome: "booked" });
    const bookings = await fixtures.booking.findMany({
      where: { siteId: w.siteA },
      select: { plotId: true, priceListId: true, totalPaise: true },
    });
    expect(bookings).toEqual(
      expect.arrayContaining([
        { plotId: plot(2).id, priceListId: w.priceListA, totalPaise: OLD_PRICE },
        { plotId: plot(3).id, priceListId: published.priceListId, totalPaise: newPrice },
      ]),
    );
  });

  it("answers price_changed with the new quote and writes nothing, then books at the new price", async () => {
    const clientRef = randomUUID();
    await publishNow();

    const refused = await bookDirect(4, OLD_PRICE, { clientRef });

    expect(refused).toMatchObject({
      outcome: "price_changed",
      plotNumber: "4",
      quote: { version: 2, listPricePaise: 400_000n * 480n, lines: [{ group: "base" }] },
    });
    expect(await fixtures.booking.count({ where: { siteId: w.siteA } })).toBe(0);
    expect((await fixtures.plot.findUniqueOrThrow({ where: { id: plot(4).id } })).status).toBe("available");
    await expect(bookDirect(4, 400_000n * 480n, { clientRef })).resolves.toMatchObject({ outcome: "booked" });
  });

  it("returns the original booking on a replay after a price change", async () => {
    const clientRef = randomUUID();
    const first = await bookDirect(5, OLD_PRICE, { clientRef });
    await publishNow();

    const replay = await bookDirect(5, OLD_PRICE, { clientRef });

    expect(replay).toMatchObject({ outcome: "booked", replayed: true });
    expect(first.outcome === "booked" && replay.outcome === "booked" && replay.booking.id).toBe(
      first.outcome === "booked" && first.booking.id,
    );
  });

  it("answers no_price_list on a site with none in force", async () => {
    await fixtures.site.update({ where: { id: w.siteB }, data: { status: "pre_launch", code: "BS" } });

    const result = await as(w.admin1).bookings.create({
      siteId: w.siteB,
      clientRef: randomUUID(),
      source: { kind: "direct", plotId: w.plotB, buyer: { mobile: "9000000999", name: "Buyer" } },
      expectedListPricePaise: OLD_PRICE,
      plan: w.planB,
      amountPaise: AMOUNT,
    });

    expect(result).toEqual({ outcome: "no_price_list", plotNumber: "1" });
    expect(await fixtures.booking.count({ where: { siteId: w.siteB } })).toBe(0);
  });

  it("refuses a discount from staff before any lock, and records the denial", async () => {
    await denied(
      bookDirect(6, OLD_PRICE, { discount: { amountPaise: 50_000_00n, reason: "Festival" } }),
      "FORBIDDEN",
      "no_permission",
    );
    expect(
      await fixtures.auditEvent.count({ where: { actorId: w.staffA, action: "booking.discount", outcome: "denied" } }),
    ).toBe(1);
  });

  it("takes an admin's discount with its reason, and refuses one not below the list price", async () => {
    const discount = { amountPaise: 50_000_00n, reason: " Repeat buyer " };
    await expect(bookDirect(7, OLD_PRICE, { userId: w.admin1, discount })).resolves.toMatchObject({
      outcome: "booked",
      receipt: { totalPaise: OLD_PRICE - 50_000_00n },
    });
    expect(await fixtures.booking.findFirstOrThrow({ where: { plotId: plot(7).id } })).toMatchObject({
      listPricePaise: OLD_PRICE,
      discountPaise: 50_000_00n,
      discountReason: "Repeat buyer",
      totalPaise: OLD_PRICE - 50_000_00n,
    });

    expect(
      await bookDirect(8, OLD_PRICE, { userId: w.admin1, discount: { amountPaise: OLD_PRICE, reason: "All" } }),
    ).toEqual({ outcome: "discount_too_large", listPricePaise: OLD_PRICE });
  });
});

describe("races and edges (AC-4, AC-6, AC-12, AC-14)", () => {
  /** Staff hold plot `n` for a new walk in buyer; the hold takes the list in force (hold_price_list_fill). */
  async function holdForBuyer(n: number) {
    const result = await as(w.staffA).holds.createForBuyer({
      siteId: w.siteA,
      plotId: plot(n).id,
      buyer: { mobile: `91000${String(n).padStart(5, "0")}`, name: `Buyer ${n}` },
    });
    if (result.outcome !== "held") throw new Error(`hold ${n}: ${result.outcome}`);
    return result.hold.id;
  }

  it("never books with a list that was not in force at its pricing instant while publish now races bookings", async () => {
    let price = OLD_PRICE;
    let rate = 375_000n;
    const outcomes: string[] = [];
    // Each round: a hold under the list in force, a new version saved, then publish now, a direct
    // booking, and the hold's booking all at once, each expecting the price from before the round.
    for (const [direct, held] of [
      [1, 2],
      [3, 4],
      [5, 6],
      [7, 8],
    ] as const) {
      const holdId = await holdForBuyer(held);
      rate += 10_000n;
      const draft = await savedDraft({ baseRatePaisePerSqft: rate });
      const [published, directResult, heldResult] = await Promise.all([
        as(w.admin1).prices.publish({ siteId: w.siteA, ...draft, when: { kind: "now" } }),
        bookDirect(direct, price),
        bookHold(holdId, price),
      ]);
      expect(published.outcome).toBe("published");
      // The hold keeps the list it began under, so its price never moved.
      expect(heldResult.outcome).toBe("booked");
      // The direct booking either priced before the publish (the old list, still in force) or after it.
      expect(["booked", "price_changed"]).toContain(directResult.outcome);
      outcomes.push(directResult.outcome);
      price = rate * 480n;
    }

    // A booking without a hold carries the list in force at its pricing instant, read only from `effective_from`.
    const wrongList = await fixtures.$queryRaw<{ number: string }[]>`
      SELECT b.number FROM booking b
      WHERE b.site_id = ${w.siteA}::uuid
        AND NOT EXISTS (SELECT 1 FROM hold h WHERE h.booking_id = b.id)
        AND b.price_list_id IS DISTINCT FROM (
          SELECT pl.id FROM price_list pl
          WHERE pl.site_id = b.site_id AND pl.status = 'published'
            AND pl.effective_from <= (b.price_snapshot->>'pricedAt')::timestamptz
          ORDER BY pl.effective_from DESC LIMIT 1)`;
    expect(wrongList).toEqual([]);
    // A booking from a hold always carries the hold's list.
    const notHoldsList = await fixtures.$queryRaw<{ number: string }[]>`
      SELECT b.number FROM booking b JOIN hold h ON h.booking_id = b.id
      WHERE b.site_id = ${w.siteA}::uuid AND b.price_list_id IS DISTINCT FROM h.price_list_id`;
    expect(notHoldsList).toEqual([]);
    expect(await fixtures.booking.count({ where: { siteId: w.siteA } })).toBe(
      4 + outcomes.filter((outcome) => outcome === "booked").length,
    );
  });

  it("answers bad_time when publish now lands on the instant another version takes effect", async () => {
    const draft = await savedDraft({ baseRatePaisePerSqft: 400_000n });
    const trigger = `test_collide_${randomUUID().replaceAll("-", "")}`;
    // As the owner, a trigger that moves this site's publish onto the start instant of the list in
    // force, as publish now reading the very millisecond a scheduled version starts would. It runs after
    // `price_list_flow`, so only the unique key on (site, effective_from) can refuse it.
    await owner.$executeRawUnsafe(
      `CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
         NEW.effective_from := (
           SELECT effective_from FROM price_list
           WHERE site_id = NEW.site_id AND status = 'published' AND id <> NEW.id
           ORDER BY effective_from DESC LIMIT 1);
         NEW.published_at := NEW.effective_from;
         RETURN NEW;
       END; $$`,
    );
    await owner.$executeRawUnsafe(
      `CREATE TRIGGER ${trigger} BEFORE UPDATE ON price_list FOR EACH ROW
       WHEN (NEW.site_id = '${w.siteA}'::uuid AND OLD.status = 'draft' AND NEW.status = 'published')
       EXECUTE FUNCTION ${trigger}()`,
    );
    let result: unknown;
    try {
      result = await as(w.admin1).prices.publish({ siteId: w.siteA, ...draft, when: { kind: "now" } });
    } finally {
      await owner.$executeRawUnsafe(`DROP TRIGGER ${trigger} ON price_list`);
      await owner.$executeRawUnsafe(`DROP FUNCTION ${trigger}()`);
    }

    expect(result).toEqual({ outcome: "bad_time" });
    expect(await fixtures.priceList.findUniqueOrThrow({ where: { id: draft.priceListId } })).toMatchObject({
      status: "draft",
      effectiveFrom: null,
    });
    expect((await as(w.customer1.userId).prices.current({ siteId: w.siteA })).list?.id).toBe(w.priceListA);
  });

  it("answers not_priced with total_too_large for a plot above ₹1,000 crore, at the quote and at booking", async () => {
    await fixtures.plot.update({ where: { id: plot(6).id }, data: { areaSqft: 200_000 } });
    await publishTestPriceList(
      fixtures,
      { tenantId: w.t1, siteId: w.siteA },
      { baseRatePaisePerSqft: MAX_RATE_PAISE_PER_SQFT, effectiveFrom: new Date(Date.now() - 1_000) },
    );

    expect(await as(w.staffA).prices.quote({ siteId: w.siteA, source: { kind: "plot", plotId: plot(6).id } })).toEqual({
      outcome: "not_priced",
      reason: "total_too_large",
    });
    expect(await bookDirect(6, OLD_PRICE)).toEqual({
      outcome: "not_priced",
      plotNumber: "6",
      reason: "total_too_large",
    });
    expect(await fixtures.booking.count({ where: { siteId: w.siteA } })).toBe(0);
    expect((await fixtures.plot.findUniqueOrThrow({ where: { id: plot(6).id } })).status).toBe("available");
  });

  it("books a hold made while no list was in force at the list in force at booking", async () => {
    await fixtures.site.update({ where: { id: w.siteB }, data: { status: "pre_launch", code: "BS" } });
    const held = await as(w.admin1).holds.createForBuyer({
      siteId: w.siteB,
      plotId: w.plotB,
      buyer: { mobile: "9100000999", name: "Early Buyer" },
    });
    if (held.outcome !== "held") throw new Error(`hold: ${held.outcome}`);
    expect((await fixtures.hold.findUniqueOrThrow({ where: { id: held.hold.id } })).priceListId).toBeNull();
    const list = await publishTestPriceList(
      fixtures,
      { tenantId: w.t1, siteId: w.siteB },
      { effectiveFrom: new Date(Date.now() - 1_000) },
    );
    const price = TEST_BASE_RATE_PAISE * 480n;

    const result = await as(w.admin1).bookings.create({
      siteId: w.siteB,
      clientRef: randomUUID(),
      source: { kind: "hold", holdId: held.hold.id },
      expectedListPricePaise: price,
      plan: w.planB,
      amountPaise: AMOUNT,
    });

    expect(result).toMatchObject({ outcome: "booked", receipt: { listPricePaise: price, totalPaise: price } });
    expect(await fixtures.booking.findFirstOrThrow({ where: { siteId: w.siteB } })).toMatchObject({
      priceListId: list.id,
      listPricePaise: price,
      priceSnapshot: { priceListId: list.id, version: list.version },
    });
  });
});

describe("what the logs and live events carry (AC-20)", () => {
  it("logs ids, versions, counts, and codes, never a buyer's name or mobile, a discount reason, or a note", async () => {
    const admin = callerWith(resolver, w.admin1, live.live);
    const started = await admin.caller.prices.startDraft({ siteId: w.siteA });
    const saved = await admin.caller.prices.saveDraft({
      siteId: w.siteA,
      priceListId: started.priceListId,
      updatedAt: started.updatedAt,
      note: "Diwali rates agreed with Mr Rakesh Sharma",
      baseRatePaisePerSqft: 400_000n,
      premiums: [],
      charges: [],
    });
    if (saved.outcome !== "saved") throw new Error(`save: ${saved.outcome}`);
    live.published.length = 0;
    await admin.caller.prices.publish({
      siteId: w.siteA,
      priceListId: started.priceListId,
      updatedAt: saved.updatedAt,
      when: { kind: "now" },
    });
    const booked = await admin.caller.bookings.create({
      siteId: w.siteA,
      clientRef: randomUUID(),
      source: { kind: "direct", plotId: plot(1).id, buyer: { mobile: "9812345670", name: "Kavita Desai" } },
      expectedListPricePaise: 400_000n * 480n,
      plan: w.planA,
      discount: { amountPaise: 25_000_00n, reason: "Sister of Mr Rakesh Sharma" },
      amountPaise: AMOUNT,
    });
    expect(booked.outcome).toBe("booked");

    const text = loggedText(admin.calls);
    for (const secret of ["Rakesh", "Sharma", "Diwali", "Kavita", "Desai", "9812345670", "98123 45670"]) {
      expect(text).not.toContain(secret);
    }
    expect(admin.calls).toContainEqual({
      method: "set",
      args: [
        {
          prices: {
            action: "publish",
            priceListId: started.priceListId,
            when: "now",
            outcome: "published",
            version: 2,
            plotsPriced: 8,
          },
        },
      ],
    });
    expect(admin.calls).toContainEqual({
      method: "set",
      args: [
        {
          booking: expect.objectContaining({
            action: "bookings.create",
            outcome: "booked",
            priceListId: started.priceListId,
            priceSource: "in_force",
            discounted: true,
          }),
        },
      ],
    });
    // The live events after commit: ids, scopes, and times only.
    const events = JSON.stringify(live.published);
    for (const secret of ["Rakesh", "Kavita", "9812345670", "Diwali"]) expect(events).not.toContain(secret);
  });
});
