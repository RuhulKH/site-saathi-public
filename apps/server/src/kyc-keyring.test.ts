import { newDataKey, wrapKey } from "@site-saathi/api/lib/crypto/index";
import { TEST_KYC_ENV, TEST_KYC_KEYS } from "@site-saathi/api/test/kyc-keys";
import { afterEach, describe, expect, it, vi } from "vitest";

const logged = vi.hoisted(() => ({ errors: [] as unknown[] }));
vi.mock("evlog", () => ({ log: { error: (fields: unknown) => logged.errors.push(fields) } }));

const { checkKycKeysOrExit, kycKeysOrExit } = await import("./kyc-keyring");

class Exited extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}
const exit = (code: number): never => {
  throw new Exited(code);
};

afterEach(() => {
  logged.errors.length = 0;
});

/** A database that answers the startup check's two reads: the table is there, and these are the samples. */
function databaseWith(samples: { recordId: string; kekId: string; wrapped: Uint8Array }[] | null) {
  const answers = [[{ present: samples !== null }], samples ?? []];
  return { $queryRaw: vi.fn(() => Promise.resolve(answers.shift())) } as never;
}

describe("kycKeysOrExit (spec 0017, AC-18)", () => {
  it("returns the keys from a valid env", () => {
    expect(kycKeysOrExit(TEST_KYC_ENV, exit).keyring.activeId).toBe("t1");
  });

  it("logs kyc.keyring_invalid with ids only and stops on a malformed or missing key", () => {
    expect(() => kycKeysOrExit({ ...TEST_KYC_ENV, KYC_ACTIVE_KEY_ID: "t9" }, exit)).toThrow(Exited);
    expect(() => kycKeysOrExit({ ...TEST_KYC_ENV, KYC_INDEX_KEY: "short" }, exit)).toThrow(Exited);
    expect(logged.errors).toEqual([
      { message: "kyc.keyring_invalid", kyc: { reason: "active_id_unknown", keyIds: ["t9"] } },
      { message: "kyc.keyring_invalid", kyc: { reason: "index_key_malformed", keyIds: [] } },
    ]);
    expect(JSON.stringify(logged.errors)).not.toContain(TEST_KYC_ENV.KYC_INDEX_KEY);
  });
});

describe("checkKycKeysOrExit (spec 0017, AC-18)", () => {
  const t2 = TEST_KYC_KEYS.keyring.keys.get("t2")!;

  it("passes before the migration has run, and when every key in use unwraps", async () => {
    await expect(checkKycKeysOrExit(databaseWith(null), TEST_KYC_KEYS, exit)).resolves.toBeUndefined();
    const sample = { recordId: "r1", kekId: "t2", wrapped: wrapKey(t2, newDataKey(), "r1", "t2") };
    await expect(checkKycKeysOrExit(databaseWith([sample]), TEST_KYC_KEYS, exit)).resolves.toBeUndefined();
    expect(logged.errors).toEqual([]);
  });

  it("stops when a key id in use is not in the keyring, or a stored key does not unwrap", async () => {
    const unknown = { recordId: "r1", kekId: "old", wrapped: wrapKey(t2, newDataKey(), "r1", "old") };
    await expect(checkKycKeysOrExit(databaseWith([unknown]), TEST_KYC_KEYS, exit)).rejects.toThrow(Exited);
    const wrongKey = { recordId: "r2", kekId: "t1", wrapped: wrapKey(t2, newDataKey(), "r2", "t1") };
    await expect(checkKycKeysOrExit(databaseWith([wrongKey]), TEST_KYC_KEYS, exit)).rejects.toThrow(Exited);
    expect(logged.errors).toEqual([
      { message: "kyc.keyring_invalid", kyc: { reason: "kek_unknown", keyIds: ["old"] } },
      { message: "kyc.keyring_invalid", kyc: { reason: "unwrap_failed", keyIds: ["t1"] } },
    ]);
  });
});
