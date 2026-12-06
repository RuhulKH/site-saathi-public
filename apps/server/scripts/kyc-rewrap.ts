// Spec 0017, AC-18: moves every KYC data key to the master key KYC_ACTIVE_KEY_ID names, without touching a number or a
// file. Safe to run twice or after a crash. Prints counts only. Remove an old master key from KYC_MASTER_KEYS only once a
// run reports "remaining: 0", then restart the servers.
// Usage, from apps/server: bun run kyc:rewrap
// Production: docker compose run --rm server bun run kyc:rewrap
import { parseKycKeys } from "@site-saathi/api/lib/crypto/index";
import { rewrapDataKeys } from "@site-saathi/api/modules/kyc/rewrap";
import { createPrismaClient } from "@site-saathi/db";

import { ENV } from "../src/env.server";

const db = createPrismaClient(ENV, { poolMax: 2 });
try {
  const { keyring } = parseKycKeys(ENV);
  const report = await rewrapDataKeys(db, keyring);
  console.log(`KYC data keys moved to "${keyring.activeId}": ${report.moved}`);
  console.log(`could not unwrap: ${report.failed}, still on another master key: ${report.remaining}`);
  if (report.failed > 0) process.exitCode = 1;
} finally {
  await db.$disconnect();
}
