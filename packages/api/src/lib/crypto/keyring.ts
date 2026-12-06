import { KEY_BYTES } from "./cipher";

export const KEK_ID_PATTERN = /^[a-z0-9]{1,16}$/;
const BASE64_32_BYTES = /^[A-Za-z0-9+/]{43}=$/;

/** The master keys that wrap data keys, by id, plus the id that wraps new ones. */
export type Keyring = {
  activeId: string;
  keys: ReadonlyMap<string, Buffer>;
};

/** Everything the KYC service needs to encrypt: the master keys and the fingerprint key. */
export type KycKeys = {
  keyring: Keyring;
  indexKey: Buffer;
};

export type KeyringFailure =
  | "master_keys_missing"
  | "master_key_malformed"
  | "master_key_duplicate"
  | "active_id_missing"
  | "active_id_unknown"
  | "index_key_missing"
  | "index_key_malformed";

/** A keyring or index key that cannot be used; names ids only, never key material. */
export class KeyringError extends Error {
  readonly reason: KeyringFailure;
  readonly keyIds: readonly string[];

  constructor(reason: KeyringFailure, keyIds: readonly string[] = []) {
    super(`KYC keyring invalid: ${reason}${keyIds.length > 0 ? ` (${keyIds.join(", ")})` : ""}`);
    this.name = "KeyringError";
    this.reason = reason;
    this.keyIds = keyIds;
  }
}

function decodeKey(value: string) {
  if (!BASE64_32_BYTES.test(value)) {
    return null;
  }
  const bytes = Buffer.from(value, "base64");
  return bytes.length === KEY_BYTES ? bytes : null;
}

/**
 * Parses `KYC_MASTER_KEYS` (comma separated `id:base64` entries, each a 32 byte key) and
 * `KYC_ACTIVE_KEY_ID`. Throws `KeyringError` on any malformed entry, a repeated id, or an
 * active id that is not in the list, so a bad deploy stops at startup (spec 0017, AC-18).
 */
export function parseKeyring(masterKeys: string | undefined, activeId: string | undefined): Keyring {
  const entries = (masterKeys ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  if (entries.length === 0) {
    throw new KeyringError("master_keys_missing");
  }
  const keys = new Map<string, Buffer>();
  for (const [index, entry] of entries.entries()) {
    const separator = entry.indexOf(":");
    const id = separator > 0 ? entry.slice(0, separator) : "";
    const key = separator > 0 ? decodeKey(entry.slice(separator + 1)) : null;
    if (!KEK_ID_PATTERN.test(id) || key === null) {
      // The entry's position, not its text: a malformed entry may hold key material.
      throw new KeyringError("master_key_malformed", KEK_ID_PATTERN.test(id) ? [id] : [`#${index + 1}`]);
    }
    if (keys.has(id)) {
      throw new KeyringError("master_key_duplicate", [id]);
    }
    keys.set(id, key);
  }
  const active = (activeId ?? "").trim();
  if (active === "") {
    throw new KeyringError("active_id_missing");
  }
  if (!keys.has(active)) {
    throw new KeyringError("active_id_unknown", KEK_ID_PATTERN.test(active) ? [active] : []);
  }
  return { activeId: active, keys };
}

/** Parses `KYC_INDEX_KEY`, a base64 32 byte key; throws `KeyringError` when missing or malformed. */
export function parseIndexKey(value: string | undefined): Buffer {
  const trimmed = (value ?? "").trim();
  if (trimmed === "") {
    throw new KeyringError("index_key_missing");
  }
  const key = decodeKey(trimmed);
  if (key === null) {
    throw new KeyringError("index_key_malformed");
  }
  return key;
}

/** Builds both keys from the server env at once; throws `KeyringError` on the first problem. */
export function parseKycKeys(env: {
  KYC_MASTER_KEYS?: string | undefined;
  KYC_ACTIVE_KEY_ID?: string | undefined;
  KYC_INDEX_KEY?: string | undefined;
}): KycKeys {
  return {
    keyring: parseKeyring(env.KYC_MASTER_KEYS, env.KYC_ACTIVE_KEY_ID),
    indexKey: parseIndexKey(env.KYC_INDEX_KEY),
  };
}

/** The master key for `kekId`, or null when this server's keyring does not hold it. */
export function masterKeyOf(keyring: Keyring, kekId: string) {
  return keyring.keys.get(kekId) ?? null;
}
