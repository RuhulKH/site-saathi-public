import { randomUUID } from "node:crypto";

import { readKycNumbers } from "@site-saathi/api/modules/kyc/numbers";
import { TEST_KYC_ENV, TEST_KYC_KEYS } from "@site-saathi/api/test/kyc-keys";
import { auditedTransaction } from "@site-saathi/db";
import { createFixtureClient } from "@site-saathi/db/test/database";
import { afterAll, describe, expect, it } from "vitest";

import { SAMPLE_KYC, SEED_NO_KYC_KEYS, seedKycKeysOf, seedSampleKyc } from "./sample-kyc";

// Spec 0017, Seed: the sample customer gets a made up Aadhaar and PAN, encrypted with the keys at hand, once.
const db = createFixtureClient({ poolMax: 2 });

afterAll(async () => {
  await db.$disconnect();
});

const SEED = { actorType: "system", actorId: "script:seed", action: "script:seed" } as const;

describe("seedSampleKyc", () => {
  it("encrypts the sample numbers for the sample customer once, and a rerun adds nothing", async () => {
    const tenantId = (await db.tenant.create({ data: { name: `Sample KYC ${randomUUID()}` } })).id;
    const customer = await db.customer.create({ data: { tenantId, name: "Sample Customer", mobile: "9876543210" } });
    const run = () =>
      auditedTransaction(db, SEED, (tx) =>
        seedSampleKyc(tx, { tenantId, customerMobile: "9876543210", keys: TEST_KYC_KEYS }),
      );

    expect(await run()).toEqual({ kycRows: 1 });
    expect(await run()).toEqual({ kycRows: 0 });
    const record = await db.kycRecord.findFirstOrThrow({ where: { customerId: customer.id } });
    expect(record).toMatchObject({ kind: "buyer", occupation: "Salaried", version: 1, createdBy: null });
    expect(await readKycNumbers(db, TEST_KYC_KEYS.keyring, tenantId, record.id)).toEqual({
      aadhaar: SAMPLE_KYC.aadhaar,
      pan: SAMPLE_KYC.pan,
    });
    const entries = await db.auditEvent.findMany({ where: { entityType: "kyc_record", entityId: record.id } });
    expect(entries.every((entry) => entry.actorId === "script:seed")).toBe(true);
  });

  it("does nothing for a tenant without the sample customer", async () => {
    const tenantId = (await db.tenant.create({ data: { name: `No sample ${randomUUID()}` } })).id;
    expect(
      await auditedTransaction(db, SEED, (tx) =>
        seedSampleKyc(tx, { tenantId, customerMobile: "9876543210", keys: TEST_KYC_KEYS }),
      ),
    ).toEqual({ kycRows: 0 });
  });
});

describe("seedKycKeysOf (spec 0018, AC-19)", () => {
  it("parses usable keys, and answers null for missing or malformed ones instead of throwing", () => {
    expect(seedKycKeysOf(TEST_KYC_ENV)).toEqual(TEST_KYC_KEYS);
    expect(seedKycKeysOf({})).toBeNull();
    expect(seedKycKeysOf({ ...TEST_KYC_ENV, KYC_MASTER_KEYS: "t1:not-base64" })).toBeNull();
    expect(seedKycKeysOf({ ...TEST_KYC_ENV, KYC_ACTIVE_KEY_ID: "t9" })).toBeNull();
    expect(seedKycKeysOf({ ...TEST_KYC_ENV, KYC_INDEX_KEY: "short" })).toBeNull();
  });

  it("gives the seed's callers keys that refuse to wrap a data key", async () => {
    const tenantId = (await db.tenant.create({ data: { name: `Sample KYC ${randomUUID()}` } })).id;
    await db.customer.create({ data: { tenantId, name: "Sample Customer", mobile: "9876543210" } });
    await expect(
      auditedTransaction(db, SEED, (tx) =>
        seedSampleKyc(tx, { tenantId, customerMobile: "9876543210", keys: SEED_NO_KYC_KEYS }),
      ),
    ).rejects.toThrow();
    expect(await db.kycRecord.count({ where: { tenantId } })).toBe(0);
  });
});
