/** Why a KYC value could not be decrypted (spec 0017): `erased` when the person's data key row is gone (#42). */
export type KycDecryptReason = "erased" | "unknown_kek" | "bad_key" | "bad_tag" | "bad_format";

/**
 * A KYC number or file that cannot be decrypted: a real failure, never an outcome. Callers answer
 * INTERNAL_SERVER_ERROR (500 on routes) and log it with the record id and reason only.
 */
export class KycDecryptError extends Error {
  constructor(
    readonly recordId: string,
    readonly reason: KycDecryptReason,
  ) {
    super(`KYC decrypt failed for record ${recordId}: ${reason}`);
    this.name = "KycDecryptError";
  }
}
