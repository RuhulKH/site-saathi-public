import { KeyringError, parseKycKeys, type KycKeys } from "@site-saathi/api/lib/crypto/index";
import { checkKeyring, storedKeySamples } from "@site-saathi/api/modules/kyc/keys";
import type { Database } from "@site-saathi/db";
import { log } from "evlog";

type KycEnv = Parameters<typeof parseKycKeys>[0];
type Exit = (code: number) => never;

const exitProcess: Exit = (code) => process.exit(code);

/**
 * The KYC keys from the server env (spec 0017, AC-18). A missing or malformed key logs `kyc.keyring_invalid` with the
 * failing ids (never key material) and stops the process, so the server never serves a request without them.
 */
export function kycKeysOrExit(env: KycEnv, exit: Exit = exitProcess): KycKeys {
  try {
    return parseKycKeys(env);
  } catch (error) {
    if (!(error instanceof KeyringError)) throw error;
    log.error({ message: "kyc.keyring_invalid", kyc: { reason: error.reason, keyIds: [...error.keyIds] } });
    return exit(1);
  }
}

/**
 * The startup check before listening (AC-18): the active key wraps and unwraps, every master key id a stored data key
 * uses is in the keyring, and the oldest key of each unwraps. Otherwise it logs `kyc.keyring_invalid` and stops.
 */
export async function checkKycKeysOrExit(
  db: Pick<Database, "$queryRaw">,
  keys: KycKeys,
  exit: Exit = exitProcess,
): Promise<void> {
  const check = checkKeyring(keys.keyring, await storedKeySamples(db));
  if (check.ok) return;
  log.error({ message: "kyc.keyring_invalid", kyc: { reason: check.reason, keyIds: check.keyIds } });
  exit(1);
}
