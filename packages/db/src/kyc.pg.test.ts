import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { testSiteCode } from "./test/database";
import { giveTestPlan, inTestTransaction, publishTestPriceList, testBookingPriceColumns } from "./test/prices";

// The KYC rules the database enforces itself (spec 0017), exercised with raw SQL as the owner login, which reports
// the exact SQLSTATE and constraint of each rejection. The services check most of these first; these are the backstop.
const pool = new pg.Pool({ connectionString: inject("ownerDatabaseUrl"), max: 4 });

afterAll(async () => {
  await pool.end();
});

type Row = Record<string, unknown>;

async function insert(table: string, row: Row): Promise<Row> {
  const columns = Object.keys(row);
  const placeholders = columns.map((_, index) => `$${index + 1}`);
  const text = `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders.join(", ")}) RETURNING *`;
  return (await pool.query(text, Object.values(row))).rows[0] as Row;
}

async function rejection(run: () => Promise<unknown>): Promise<pg.DatabaseError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof pg.DatabaseError) return error;
    throw error;
  }
  throw new Error("expected Postgres to reject the statement, but it succeeded");
}

const fingerprintOf = () => randomBytes(32).toString("hex");
const cipherOf = () => Buffer.concat([Buffer.from([1]), randomBytes(40)]);

/** A tenant with one site, two customers, and a booking for the first, priced and planned. */
async function createWorld() {
  const w = {
    tenant: randomUUID(),
    site: randomUUID(),
    plot: randomUUID(),
    buyer: randomUUID(),
    otherBuyer: randomUUID(),
    booking: randomUUID(),
  };
  await insert("tenant", { id: w.tenant, name: `KYC ${w.tenant}` });
  await insert("site", { id: w.site, tenant_id: w.tenant, name: "Site", slug: `kyc-${w.site}`, code: testSiteCode() });
  await insert("plot", {
    id: w.plot,
    tenant_id: w.tenant,
    site_id: w.site,
    number: "1",
    sort_order: 1,
    area_sqft: 480,
  });
  await insert("customer", { id: w.buyer, tenant_id: w.tenant, name: "Asha", mobile: "9876543210" });
  await insert("customer", { id: w.otherBuyer, tenant_id: w.tenant, name: "Ravi", mobile: "9876543211" });
  const priceList = await publishTestPriceList(pool, { tenantId: w.tenant, siteId: w.site });
  await inTestTransaction(pool, async (client) => {
    await client.query(
      `INSERT INTO booking (id, tenant_id, site_id, plot_id, customer_id, number, total_paise, price_list_id,
         list_price_paise, discount_paise, price_snapshot, booked_by)
       VALUES ($1, $2, $3, $4, $5, $6, 100000, $7, $8, $9, $10, 'staff')`,
      (() => {
        const price = testBookingPriceColumns(priceList.id, 100_000n);
        return [
          w.booking,
          w.tenant,
          w.site,
          w.plot,
          w.buyer,
          `B-${w.booking}`,
          price.price_list_id,
          price.list_price_paise,
          price.discount_paise,
          price.price_snapshot,
        ];
      })(),
    );
    await giveTestPlan(client, { tenantId: w.tenant, siteId: w.site, bookingId: w.booking, totalPaise: 100_000n });
  });
  return w;
}

type World = Awaited<ReturnType<typeof createWorld>>;
let w: World;

beforeAll(async () => {
  w = await createWorld();
});

async function buyerRecord(customerId: string, extra: Row = {}) {
  return insert("kyc_record", { tenant_id: w.tenant, kind: "buyer", customer_id: customerId, ...extra });
}

async function coApplicantRecord(extra: Row = {}) {
  return insert("kyc_record", { tenant_id: w.tenant, kind: "co_applicant", ...extra });
}

describe("kyc_record (AC-1, AC-3, AC-4, AC-11)", () => {
  it("ties a buyer record to its customer and a co applicant record to none", async () => {
    const noCustomer = await rejection(() => insert("kyc_record", { tenant_id: w.tenant, kind: "buyer" }));
    expect(noCustomer.constraint).toBe("kyc_record_buyer_link");
    const withCustomer = await rejection(() => coApplicantRecord({ customer_id: w.otherBuyer }));
    expect(withCustomer.constraint).toBe("kyc_record_buyer_link");
  });

  it("keeps a number's cipher, last 4, and fingerprint together, and refuses a PAN beside Form 60", async () => {
    const partial = await rejection(() => coApplicantRecord({ aadhaar_cipher: cipherOf(), aadhaar_last4: "1234" }));
    expect(partial.constraint).toBe("kyc_record_aadhaar_parts");
    const badLast4 = await rejection(() =>
      coApplicantRecord({ pan_cipher: cipherOf(), pan_last4: "12AB", pan_index: fingerprintOf() }),
    );
    expect(badLast4.constraint).toBe("kyc_record_pan_last4");
    const both = await rejection(() =>
      coApplicantRecord({ pan_cipher: cipherOf(), pan_last4: "234F", pan_index: fingerprintOf(), no_pan_form60: true }),
    );
    expect(both.constraint).toBe("kyc_record_pan_or_form60");
    const halfStamp = await rejection(() => coApplicantRecord({ verified_at: new Date() }));
    expect(halfStamp.constraint).toBe("kyc_record_verified_pair");
  });

  it("allows one buyer record per customer", async () => {
    const customer = randomUUID();
    await insert("customer", { id: customer, tenant_id: w.tenant, name: "Meena", mobile: "9876543212" });
    await buyerRecord(customer);
    const second = await rejection(() => buyerRecord(customer));
    expect(second.constraint).toBe("kyc_record_customer_key");
  });

  it("refuses an Aadhaar or PAN fingerprint already on another buyer, but not on a co applicant", async () => {
    const aadhaar = fingerprintOf();
    const pan = fingerprintOf();
    const customers = [randomUUID(), randomUUID()];
    for (const [index, id] of customers.entries()) {
      await insert("customer", { id, tenant_id: w.tenant, name: "Dup", mobile: `98765432${20 + index}` });
    }
    await buyerRecord(customers[0]!, {
      aadhaar_cipher: cipherOf(),
      aadhaar_last4: "1234",
      aadhaar_index: aadhaar,
      pan_cipher: cipherOf(),
      pan_last4: "234F",
      pan_index: pan,
    });
    const sameAadhaar = await rejection(() =>
      buyerRecord(customers[1]!, { aadhaar_cipher: cipherOf(), aadhaar_last4: "1234", aadhaar_index: aadhaar }),
    );
    expect(sameAadhaar).toMatchObject({ code: "23505", constraint: "kyc_record_buyer_aadhaar_key" });
    const samePan = await rejection(() =>
      buyerRecord(customers[1]!, { pan_cipher: cipherOf(), pan_last4: "234F", pan_index: pan }),
    );
    expect(samePan).toMatchObject({ code: "23505", constraint: "kyc_record_buyer_pan_key" });
    await expect(
      coApplicantRecord({ aadhaar_cipher: cipherOf(), aadhaar_last4: "1234", aadhaar_index: aadhaar }),
    ).resolves.toBeDefined();
  });

  it("records ciphers and ids in the audit trail, never the last 4 characters or fingerprints (AC-17)", async () => {
    const customer = randomUUID();
    await insert("customer", { id: customer, tenant_id: w.tenant, name: "Audit", mobile: "9876543230" });
    const aadhaarIndex = fingerprintOf();
    const record = await buyerRecord(customer, {
      aadhaar_cipher: cipherOf(),
      aadhaar_last4: "9876",
      aadhaar_index: aadhaarIndex,
    });
    await pool.query(`UPDATE kyc_record SET aadhaar_cipher = $2, aadhaar_last4 = '5555', version = 1 WHERE id = $1`, [
      record.id,
      cipherOf(),
    ]);
    const { rows } = await pool.query<{ op: string; changed: string[]; before: Row | null; after: Row | null }>(
      `SELECT op, changed_fields AS changed, before, after FROM audit_event
       WHERE entity_type = 'kyc_record' AND entity_id = $1 ORDER BY seq`,
      [record.id],
    );
    expect(rows.map((row) => row.op)).toEqual(["insert", "update"]);
    const insertAfter = rows[0]!.after!;
    expect(insertAfter.aadhaar_cipher).toMatch(/^\\x01/);
    expect(Object.keys(insertAfter)).not.toContain("aadhaar_last4");
    expect(Object.keys(insertAfter)).not.toContain("aadhaar_index");
    expect(rows[1]!.changed).toEqual(["aadhaar_cipher", "version"]);
    const text = JSON.stringify(rows);
    for (const secret of ["9876", "5555", aadhaarIndex]) expect(text).not.toContain(secret);
  });
});

describe("kyc_consent (AC-8)", () => {
  async function consent() {
    const record = await coApplicantRecord();
    return insert("kyc_consent", {
      tenant_id: w.tenant,
      kyc_record_id: record.id,
      notice_version: "1",
      method: "staff_attested",
      captured_by: "staff",
    });
  }

  it("allows one active consent per person", async () => {
    const first = await consent();
    const second = await rejection(() =>
      insert("kyc_consent", {
        tenant_id: w.tenant,
        kyc_record_id: first.kyc_record_id,
        notice_version: "1",
        method: "self",
        captured_by: "buyer",
      }),
    );
    expect(second.constraint).toBe("kyc_consent_active_key");
  });

  it("is never deleted, and only a first withdrawal changes it", async () => {
    const row = await consent();
    const deleted = await rejection(() => pool.query(`DELETE FROM kyc_consent WHERE id = $1`, [row.id]));
    expect(deleted.message).toContain("kyc_consent_immutable");
    const edited = await rejection(() =>
      pool.query(`UPDATE kyc_consent SET notice_version = '2' WHERE id = $1`, [row.id]),
    );
    expect(edited.message).toContain("kyc_consent_immutable");
    const partial = await rejection(() =>
      pool.query(`UPDATE kyc_consent SET withdrawn_at = now() WHERE id = $1`, [row.id]),
    );
    expect(partial.constraint).toBe("kyc_consent_withdrawal_fields");

    await pool.query(
      `UPDATE kyc_consent SET withdrawn_at = now(), withdrawal_received_on = current_date, withdrawn_by = 'staff'
       WHERE id = $1`,
      [row.id],
    );
    const again = await rejection(() =>
      pool.query(`UPDATE kyc_consent SET withdrawal_received_on = current_date - 1 WHERE id = $1`, [row.id]),
    );
    expect(again.message).toContain("kyc_consent_immutable");
  });
});

describe("booking_co_applicant (AC-12)", () => {
  const coApplicant = (kycRecordId: unknown, extra: Row = {}) =>
    insert("booking_co_applicant", {
      tenant_id: w.tenant,
      site_id: w.site,
      booking_id: w.booking,
      kyc_record_id: kycRecordId,
      name: "Sunita",
      mobile: "9876543299",
      relation: "spouse",
      ...extra,
    });

  it("links only a co applicant record, never a buyer's", async () => {
    const buyer = await buyerRecord(w.otherBuyer);
    const refused = await rejection(() => coApplicant(buyer.id));
    expect(refused.message).toContain("booking_co_applicant_record_kind");
  });

  it("keeps at most one live co applicant per booking", async () => {
    const first = await coApplicant((await coApplicantRecord()).id);
    const second = await rejection(async () => coApplicant((await coApplicantRecord()).id));
    expect(second.constraint).toBe("booking_co_applicant_live_key");
    await pool.query(`UPDATE booking_co_applicant SET deleted_at = now(), deleted_by = 'staff' WHERE id = $1`, [
      first.id,
    ]);
    await expect(coApplicant((await coApplicantRecord()).id)).resolves.toBeDefined();
  });
});

describe("booking_nominee (AC-13)", () => {
  async function freshBooking() {
    const plot = randomUUID();
    const customer = randomUUID();
    const booking = randomUUID();
    await insert("plot", {
      id: plot,
      tenant_id: w.tenant,
      site_id: w.site,
      number: plot.slice(0, 6),
      sort_order: 2,
      area_sqft: 480,
    });
    const mobile = `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, "0")}`;
    await insert("customer", { id: customer, tenant_id: w.tenant, name: "Nom", mobile });
    const priceList = await publishTestPriceList(pool, { tenantId: w.tenant, siteId: w.site });
    const price = testBookingPriceColumns(priceList.id, 100_000n);
    await inTestTransaction(pool, async (client) => {
      await client.query(
        `INSERT INTO booking (id, tenant_id, site_id, plot_id, customer_id, number, total_paise, price_list_id,
           list_price_paise, discount_paise, price_snapshot, booked_by)
         VALUES ($1, $2, $3, $4, $5, $6, 100000, $7, $8, $9, $10, 'staff')`,
        [
          booking,
          w.tenant,
          w.site,
          plot,
          customer,
          `B-${booking}`,
          price.price_list_id,
          price.list_price_paise,
          price.discount_paise,
          price.price_snapshot,
        ],
      );
      await giveTestPlan(client, { tenantId: w.tenant, siteId: w.site, bookingId: booking, totalPaise: 100_000n });
    });
    return booking;
  }

  const nomineeSql = `INSERT INTO booking_nominee (tenant_id, site_id, booking_id, position, name, relation, date_of_birth,
    share_percent) VALUES ($1, $2, $3, $4, $5, 'son', '2000-01-01', $6) RETURNING id`;

  async function writeNominees(booking: string, shares: number[]) {
    return inTestTransaction(pool, async (client) => {
      const ids: string[] = [];
      for (const [index, share] of shares.entries()) {
        const { rows } = await client.query(nomineeSql, [
          w.tenant,
          w.site,
          booking,
          Math.min(index + 1, 4),
          `N${index}`,
          share,
        ]);
        ids.push((rows[0] as { id: string }).id);
      }
      return ids;
    });
  }

  it("refuses shares that do not add up to 100, at commit", async () => {
    const booking = await freshBooking();
    const refused = await rejection(() => writeNominees(booking, [60, 30]));
    expect(refused.message).toContain("booking_nominee_totals");
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM booking_nominee WHERE booking_id = $1`, [
      booking,
    ]);
    expect(rows[0]).toEqual({ n: 0 });
  });

  it("refuses a fifth live nominee", async () => {
    const booking = await freshBooking();
    const refused = await rejection(() => writeNominees(booking, [20, 20, 20, 20, 20]));
    expect(refused.message).toContain("live nominees");
  });

  it("lets rows swap positions and shares in any statement order, checking only the result", async () => {
    const booking = await freshBooking();
    const [first, second] = await writeNominees(booking, [70, 30]);
    await inTestTransaction(pool, async (client) => {
      await client.query(`UPDATE booking_nominee SET position = 2, share_percent = 30 WHERE id = $1`, [first]);
      await client.query(`UPDATE booking_nominee SET position = 1, share_percent = 70 WHERE id = $1`, [second]);
    });
    const { rows } = await pool.query(
      `SELECT position, share_percent AS share FROM booking_nominee WHERE booking_id = $1 ORDER BY position`,
      [booking],
    );
    expect(rows).toEqual([
      { position: 1, share: 70 },
      { position: 2, share: 30 },
    ]);
  });
});

describe("tenant privacy contact (AC-9)", () => {
  it("is all three fields or none, with an Indian mobile", async () => {
    const partial = await rejection(() =>
      pool.query(`UPDATE tenant SET privacy_contact_name = 'Priya' WHERE id = $1`, [w.tenant]),
    );
    expect(partial.constraint).toBe("tenant_privacy_contact_complete");
    const badMobile = await rejection(() =>
      pool.query(
        `UPDATE tenant SET privacy_contact_name = 'Priya', privacy_contact_mobile = '1234567890',
           privacy_contact_email = 'privacy@example.test' WHERE id = $1`,
        [w.tenant],
      ),
    );
    expect(badMobile.constraint).toBe("tenant_privacy_contact_mobile");
  });
});
