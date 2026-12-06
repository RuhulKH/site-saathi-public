// Spec 0017, Configuration: prints one fresh random 32 byte key, base64, for KYC_MASTER_KEYS (as `id:key`) or
// KYC_INDEX_KEY. It stores nothing and reads no env, so it runs before any key exists.
// Usage, from apps/server: bun run kyc:keygen
// Production: docker compose run --rm server bun run kyc:keygen
import { randomBytes } from "node:crypto";

console.log(randomBytes(32).toString("base64"));
