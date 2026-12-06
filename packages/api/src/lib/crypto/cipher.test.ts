import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  CIPHER_FORMAT_VERSION,
  CipherError,
  decryptField,
  encryptField,
  fingerprint,
  newDataKey,
  unwrapKey,
  wrapKey,
} from "./cipher";

const KEY = Buffer.alloc(32, 7);
const OTHER_KEY = Buffer.alloc(32, 9);
const AAD = "kyc_record:0193a1b2-0000-7000-8000-000000000001:aadhaar";

function reasonOf(run: () => unknown) {
  try {
    run();
  } catch (error) {
    return error instanceof CipherError ? error.reason : "other";
  }
  return "none";
}

describe("encryptField and decryptField", () => {
  it("round trips text and bytes, and the ciphertext holds neither", () => {
    const blob = encryptField(KEY, "234567890124", AAD);
    expect(blob[0]).toBe(CIPHER_FORMAT_VERSION);
    expect(blob.length).toBe(1 + 12 + 12 + 16);
    expect(blob.toString("latin1")).not.toContain("234567890124");
    expect(decryptField(KEY, blob, AAD).toString("utf8")).toBe("234567890124");

    const bytes = randomBytes(5000);
    expect(decryptField(KEY, encryptField(KEY, bytes, "kyc_file:x"), "kyc_file:x").equals(bytes)).toBe(true);
  });

  it("uses a fresh nonce each time, so the same value never repeats a ciphertext", () => {
    expect(encryptField(KEY, "ABCDE1234F", AAD).equals(encryptField(KEY, "ABCDE1234F", AAD))).toBe(false);
  });

  it("refuses a wrong key, another record or field, and tampered bytes", () => {
    const blob = encryptField(KEY, "ABCDE1234F", AAD);
    expect(reasonOf(() => decryptField(OTHER_KEY, blob, AAD))).toBe("bad_tag");
    expect(reasonOf(() => decryptField(KEY, blob, AAD.replace("aadhaar", "pan")))).toBe("bad_tag");
    expect(reasonOf(() => decryptField(KEY, blob, AAD.replace("0001", "0002")))).toBe("bad_tag");

    const tampered = Buffer.from(blob);
    tampered[14] = (tampered[14] ?? 0) ^ 1;
    expect(reasonOf(() => decryptField(KEY, tampered, AAD))).toBe("bad_tag");
  });

  it("refuses an unknown format byte, a short buffer, and a key of the wrong size", () => {
    const blob = encryptField(KEY, "x", AAD);
    const wrongVersion = Buffer.from(blob);
    wrongVersion[0] = 0x02;
    expect(reasonOf(() => decryptField(KEY, wrongVersion, AAD))).toBe("bad_format");
    expect(reasonOf(() => decryptField(KEY, blob.subarray(0, 20), AAD))).toBe("bad_format");
    expect(reasonOf(() => encryptField(Buffer.alloc(16), "x", AAD))).toBe("bad_key");
  });

  it("decrypts a view into a larger buffer, as a bytea read from Postgres may be", () => {
    const blob = encryptField(KEY, "ABCDE1234F", AAD);
    const backing = Buffer.concat([Buffer.alloc(9, 1), blob, Buffer.alloc(5, 2)]);
    const view = new Uint8Array(backing.buffer, backing.byteOffset + 9, blob.length);
    expect(decryptField(KEY, view, AAD).toString("utf8")).toBe("ABCDE1234F");
  });
});

describe("wrapKey and unwrapKey", () => {
  it("round trips a data key bound to its record and master key id", () => {
    const dataKey = newDataKey();
    const wrapped = wrapKey(KEY, dataKey, "record-1", "k1");
    expect(unwrapKey(KEY, wrapped, "record-1", "k1").equals(dataKey)).toBe(true);
    expect(reasonOf(() => unwrapKey(KEY, wrapped, "record-2", "k1"))).toBe("bad_tag");
    expect(reasonOf(() => unwrapKey(KEY, wrapped, "record-1", "k2"))).toBe("bad_tag");
    expect(reasonOf(() => unwrapKey(OTHER_KEY, wrapped, "record-1", "k1"))).toBe("bad_tag");
  });

  it("gives a different data key every time", () => {
    expect(newDataKey().equals(newDataKey())).toBe(false);
  });
});

describe("fingerprint", () => {
  it("is 64 lowercase hex characters and stable for the same inputs", () => {
    const value = fingerprint(KEY, "aadhaar", "tenant-a", "234567890124");
    expect(value).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprint(KEY, "aadhaar", "tenant-a", "234567890124")).toBe(value);
  });

  it("differs by tenant, by kind, and by index key", () => {
    const base = fingerprint(KEY, "pan", "tenant-a", "ABCDE1234F");
    expect(fingerprint(KEY, "pan", "tenant-b", "ABCDE1234F")).not.toBe(base);
    expect(fingerprint(KEY, "aadhaar", "tenant-a", "ABCDE1234F")).not.toBe(base);
    expect(fingerprint(OTHER_KEY, "pan", "tenant-a", "ABCDE1234F")).not.toBe(base);
  });
});
