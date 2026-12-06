import { parseKycKeys, type KycKeys } from "../lib/crypto";

/** Fixed KYC keys for tests only (spec 0017, Configuration): never used anywhere else. */
export const TEST_KYC_ENV = {
  KYC_MASTER_KEYS: `t1:${Buffer.alloc(32, 0x11).toString("base64")},t2:${Buffer.alloc(32, 0x22).toString("base64")}`,
  KYC_ACTIVE_KEY_ID: "t1",
  KYC_INDEX_KEY: Buffer.alloc(32, 0x33).toString("base64"),
};

export const TEST_KYC_KEYS: KycKeys = parseKycKeys(TEST_KYC_ENV);
