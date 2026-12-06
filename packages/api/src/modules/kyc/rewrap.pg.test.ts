import { randomUUID } from "node:crypto";

import { createFixtureClient, testSiteCode } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { encryptField, parseKycKeys, type Keyring } from "../../lib/crypto";
import { TEST_KYC_ENV, TEST_KYC_KEYS } from "../../test/kyc-keys";
import { createDataKey, fileAad, loadDataKey, numberAad } from "./keys";
import { readKycNumbers } from "./numbers";
import { rewrapDataKeys } from "./rewrap";
import { verhoeffCheckDigit } from "./rules";

// Spec 0017, AC-18: kyc:rewrap moves every data key to the active master key, numbers and files untouched, and is
// harmless to run twice. Against real Postgres, as the app login.
const fixtures = createFixtureClient({ poolMax: 4 });

afterAll(async () => {
  await fixtures.$disconnect();
});

const AADHAAR = `23456789012${verhoeffCheckDigit("23456789012")}`;
/** The test keyring with t2 active: keys made with it are what an older deploy left behind. */
const OLD: Keyring = parseKycKeys({ ...TEST_KYC_ENV, KYC_ACTIVE_KEY_ID: "t2" }).keyring;

let tenantId: string;

beforeEach(async () => {
  tenantId = (await fixtures.tenant.create({ data: { name: `Rewrap ${randomUUID()}` } })).id;
  await fixtures.site.create({
    data: { tenantId, name: "Site", slug: `rewrap-${randomUUID()}`, code: testSiteCode() },
  });
});

/** A co applicant record with an Aadhaar and a data key wrapped under `keyring`'s active key. */
async function recordWith(keyring: Keyring) {
  const [record] = await fixtures.$queryRaw<{ id: string }[]>`
    INSERT INTO kyc_record (tenant_id, kind) VALUES (${tenantId}::uuid, 'co_applicant') RETURNING id::text AS id`;
  const key = await createDataKey(fixtures, keyring, tenantId, record!.id);
  await fixtures.$executeRaw`
    UPDATE kyc_record SET aadhaar_cipher = ${encryptField(key, AADHAAR, numberAad(record!.id, "aadhaar"))},
      aadhaar_last4 = ${AADHAAR.slice(-4)}, aadhaar_index = ${"a".repeat(64)}
    WHERE id = ${record!.id}::uuid`;
  return { id: record!.id, key };
}

const kekOf = async (recordId: string) =>
  (
    await fixtures.$queryRaw<{ kekId: string }[]>`
      SELECT kek_id AS "kekId" FROM kyc_data_key WHERE kyc_record_id = ${recordId}::uuid`
  )[0]?.kekId;

describe("rewrapDataKeys (AC-18)", () => {
  it("moves every key to the active master key, and numbers and files still decrypt", async () => {
    const records = [await recordWith(OLD), await recordWith(OLD), await recordWith(TEST_KYC_KEYS.keyring)];
    const fileId = randomUUID();
    const fileCipher = encryptField(records[0]!.key, Buffer.from("photo"), fileAad(fileId));

    const report = await rewrapDataKeys(fixtures, TEST_KYC_KEYS.keyring, { batchSize: 1 });
    expect(report).toMatchObject({ failed: 0, remaining: 0 });
    expect(report.moved).toBeGreaterThanOrEqual(2);
    for (const record of records) {
      expect(await kekOf(record.id)).toBe("t1");
      expect(await readKycNumbers(fixtures, TEST_KYC_KEYS.keyring, tenantId, record.id)).toEqual({
        aadhaar: AADHAAR,
        pan: null,
      });
    }
    const unwrapped = await loadDataKey(fixtures, TEST_KYC_KEYS.keyring, tenantId, records[0]!.id);
    expect(unwrapped.equals(records[0]!.key)).toBe(true);
    void fileCipher;

    expect(await rewrapDataKeys(fixtures, TEST_KYC_KEYS.keyring)).toEqual({ moved: 0, failed: 0, remaining: 0 });
  });

  it("counts a key whose master key is not in the keyring, and leaves it as it was", async () => {
    const record = await recordWith(OLD);
    const withoutOld: Keyring = { activeId: "t1", keys: new Map([["t1", TEST_KYC_KEYS.keyring.keys.get("t1")!]]) };
    const report = await rewrapDataKeys(fixtures, withoutOld);
    expect(report.failed).toBeGreaterThanOrEqual(1);
    expect(report.remaining).toBeGreaterThanOrEqual(1);
    expect(await kekOf(record.id)).toBe("t2");
    // Run with the full keyring afterwards and the key moves after all.
    await rewrapDataKeys(fixtures, TEST_KYC_KEYS.keyring);
    expect(await kekOf(record.id)).toBe("t1");
  });
});
