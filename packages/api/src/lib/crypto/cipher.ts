import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

/** The first byte of every ciphertext this module writes (spec 0017, Encryption). */
export const CIPHER_FORMAT_VERSION = 0x01;
export const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const ALGORITHM = "aes-256-gcm";

export type CipherFailure = "bad_format" | "bad_key" | "bad_tag";

/** A decrypt or unwrap that cannot succeed; carries a reason code, never key or plain bytes. */
export class CipherError extends Error {
  readonly reason: CipherFailure;

  constructor(reason: CipherFailure) {
    super(`Cipher failure: ${reason}`);
    this.name = "CipherError";
    this.reason = reason;
  }
}

function assertKey(key: Uint8Array) {
  if (key.length !== KEY_BYTES) {
    throw new CipherError("bad_key");
  }
}

/**
 * Encrypts `plaintext` with AES-256-GCM under `key`, binding it to `aad` (its record and
 * field, or its file id), so a ciphertext copied to another place fails to decrypt.
 * Output: format byte, 12 byte random nonce, ciphertext, 16 byte tag, in one buffer.
 */
export function encryptField(key: Uint8Array, plaintext: Uint8Array | string, aad: string): Buffer {
  assertKey(key);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const body = Buffer.concat([
    cipher.update(typeof plaintext === "string" ? Buffer.from(plaintext, "utf8") : plaintext),
    cipher.final(),
  ]);
  return Buffer.concat([Buffer.from([CIPHER_FORMAT_VERSION]), nonce, body, cipher.getAuthTag()]);
}

/**
 * Reverses `encryptField`. Throws `CipherError` when the format byte is unknown, the
 * buffer is too short, or the tag does not match the key and `aad` (a wrong key, a moved
 * ciphertext, or tampered bytes); it never returns unauthenticated bytes.
 */
export function decryptField(key: Uint8Array, blob: Uint8Array, aad: string): Buffer {
  assertKey(key);
  if (blob.length < 1 + NONCE_BYTES + TAG_BYTES || blob[0] !== CIPHER_FORMAT_VERSION) {
    throw new CipherError("bad_format");
  }
  const bytes = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
  const nonce = bytes.subarray(1, 1 + NONCE_BYTES);
  const tag = bytes.subarray(bytes.length - TAG_BYTES);
  const body = bytes.subarray(1 + NONCE_BYTES, bytes.length - TAG_BYTES);
  const decipher = createDecipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new CipherError("bad_tag");
  }
}

/** A fresh random 32 byte data key, created with each `kyc_record`. */
export function newDataKey(): Buffer {
  return randomBytes(KEY_BYTES);
}

/** The additional data a wrapped data key is bound to: its record and its master key id. */
export function dataKeyAad(recordId: string, kekId: string) {
  return `kyc_data_key:${recordId}:${kekId}`;
}

/** Wraps a data key under a master key (the same format as `encryptField`). */
export function wrapKey(kek: Uint8Array, dataKey: Uint8Array, recordId: string, kekId: string): Buffer {
  assertKey(dataKey);
  return encryptField(kek, dataKey, dataKeyAad(recordId, kekId));
}

/** Unwraps a data key; throws `CipherError` on a wrong master key, record, or id. */
export function unwrapKey(kek: Uint8Array, wrapped: Uint8Array, recordId: string, kekId: string): Buffer {
  const dataKey = decryptField(kek, wrapped, dataKeyAad(recordId, kekId));
  if (dataKey.length !== KEY_BYTES) {
    throw new CipherError("bad_format");
  }
  return dataKey;
}

export type FingerprintKind = "aadhaar" | "pan";

/**
 * The keyed duplicate fingerprint: HMAC-SHA256 over `{kind}:{tenantId}:{value}`, as 64
 * lowercase hex characters. The tenant id inside means the same number at two builders
 * gives two unrelated fingerprints; without the index key a guess cannot be tested.
 */
export function fingerprint(indexKey: Uint8Array, kind: FingerprintKind, tenantId: string, normalized: string) {
  assertKey(indexKey);
  return createHmac("sha256", indexKey).update(`${kind}:${tenantId}:${normalized}`, "utf8").digest("hex");
}
