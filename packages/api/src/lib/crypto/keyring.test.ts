import { describe, expect, it } from "vitest";

import { KeyringError, masterKeyOf, parseIndexKey, parseKeyring, parseKycKeys } from "./keyring";

const K1 = Buffer.alloc(32, 1).toString("base64");
const K2 = Buffer.alloc(32, 2).toString("base64");

function failureOf(run: () => unknown) {
  try {
    run();
  } catch (error) {
    if (error instanceof KeyringError) {
      return { reason: error.reason, keyIds: [...error.keyIds], message: error.message };
    }
    throw error;
  }
  return null;
}

describe("parseKeyring", () => {
  it("reads every id and key and the active id", () => {
    const keyring = parseKeyring(` k1:${K1} , k2:${K2} `, "k2");
    expect(keyring.activeId).toBe("k2");
    expect([...keyring.keys.keys()]).toEqual(["k1", "k2"]);
    expect(masterKeyOf(keyring, "k1")?.equals(Buffer.alloc(32, 1))).toBe(true);
    expect(masterKeyOf(keyring, "k3")).toBeNull();
  });

  it("refuses a missing list, a missing active id, and an active id not in the list", () => {
    expect(failureOf(() => parseKeyring(undefined, "k1"))?.reason).toBe("master_keys_missing");
    expect(failureOf(() => parseKeyring(" , ", "k1"))?.reason).toBe("master_keys_missing");
    expect(failureOf(() => parseKeyring(`k1:${K1}`, undefined))?.reason).toBe("active_id_missing");
    expect(failureOf(() => parseKeyring(`k1:${K1}`, "k9"))).toMatchObject({
      reason: "active_id_unknown",
      keyIds: ["k9"],
    });
  });

  it("refuses malformed entries, short keys, bad ids, and repeated ids", () => {
    expect(failureOf(() => parseKeyring(K1, "k1"))).toMatchObject({ reason: "master_key_malformed", keyIds: ["#1"] });
    expect(failureOf(() => parseKeyring(`k1:${Buffer.alloc(16).toString("base64")}`, "k1"))).toMatchObject({
      reason: "master_key_malformed",
      keyIds: ["k1"],
    });
    expect(failureOf(() => parseKeyring(`K1:${K1}`, "K1"))?.reason).toBe("master_key_malformed");
    expect(failureOf(() => parseKeyring(`k1:${K1.replace("=", "")}`, "k1"))?.reason).toBe("master_key_malformed");
    expect(failureOf(() => parseKeyring(`k1:${K1},k1:${K2}`, "k1"))).toMatchObject({
      reason: "master_key_duplicate",
      keyIds: ["k1"],
    });
  });

  it("never puts key material in the error", () => {
    const failure = failureOf(() => parseKeyring(`${K1.slice(0, 20)}:${K1}`, "k1"));
    expect(failure?.reason).toBe("master_key_malformed");
    expect(failure?.message).not.toContain(K1.slice(0, 20));
    expect(failure?.message).not.toContain(K1);
  });
});

describe("parseIndexKey and parseKycKeys", () => {
  it("reads a 32 byte key and refuses a missing or malformed one", () => {
    expect(parseIndexKey(K2).equals(Buffer.alloc(32, 2))).toBe(true);
    expect(failureOf(() => parseIndexKey(""))?.reason).toBe("index_key_missing");
    expect(failureOf(() => parseIndexKey("not base64"))?.reason).toBe("index_key_malformed");
  });

  it("builds both from the env", () => {
    const keys = parseKycKeys({ KYC_MASTER_KEYS: `k1:${K1}`, KYC_ACTIVE_KEY_ID: "k1", KYC_INDEX_KEY: K2 });
    expect(keys.keyring.activeId).toBe("k1");
    expect(keys.indexKey.length).toBe(32);
    expect(failureOf(() => parseKycKeys({ KYC_MASTER_KEYS: `k1:${K1}`, KYC_ACTIVE_KEY_ID: "k1" }))?.reason).toBe(
      "index_key_missing",
    );
  });
});
