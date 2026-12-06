// Makes an existing signed up account a customer on one site, with a linked customer row (spec 0005,
// AC-20). A walk in buyer already on file by that mobile gets this account linked and keeps their
// saved name. Running it again changes nothing. #14 and #20 replace it with verified self sign up.
// Usage, from apps/server: bun run add:customer -- --site <slug> --email <email> --name <name> --mobile <mobile>
// Production: docker compose run --rm server bun run add:customer -- --site <slug> --email <email> --name <name> --mobile <mobile>
import { parseArgs } from "node:util";

import { MOBILE_PATTERN } from "@site-saathi/api/access/customers";
import { CustomerLinkRefused, linkCustomerAccount } from "@site-saathi/api/lib/customers";
import { auditedTransaction, createPrismaClient } from "@site-saathi/db";

import { ENV } from "../src/env.server";

const USAGE = "Usage: bun run add:customer -- --site <slug> --email <email> --name <name> --mobile <mobile>";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

// `bun run <script> -- ...` passes the separator through; drop it so the flags parse.
const argv = process.argv.slice(2);
let parsed;
try {
  parsed = parseArgs({
    args: argv[0] === "--" ? argv.slice(1) : argv,
    options: {
      site: { type: "string" },
      email: { type: "string" },
      name: { type: "string" },
      mobile: { type: "string" },
    },
    strict: true,
  });
} catch (error) {
  fail(`${(error as Error).message}\n${USAGE}`);
}

const slug = parsed.values.site?.trim();
const email = parsed.values.email?.trim().toLowerCase();
const name = parsed.values.name?.trim();
const mobile = parsed.values.mobile?.trim();
if (!slug) fail(`--site needs the site's slug. Nothing was written.\n${USAGE}`);
if (!email) fail(`--email needs the email of a signed up account. Nothing was written.\n${USAGE}`);
if (!name || name.length > 120)
  fail(`--name needs the buyer's name (1 to 120 characters). Nothing was written.\n${USAGE}`);
if (!mobile || !MOBILE_PATTERN.test(mobile)) {
  fail(`--mobile needs a 10 digit Indian mobile starting with 6 to 9, without +91. Nothing was written.\n${USAGE}`);
}

const db = createPrismaClient(ENV, { poolMax: 2 });

try {
  const user = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (!user) fail(`No account for ${email}. Sign up first at /login, then run this again. Nothing was written.`);
  // The soft delete filter (spec 0003) keeps live sites only.
  const site = await db.site.findFirst({ where: { slug }, select: { id: true, tenantId: true, name: true } });
  if (!site) fail(`No live site with the slug "${slug}". Nothing was written.`);

  // Recorded as the system actor `script:add-customer` (spec 0006).
  const context = { actorType: "system", actorId: "script:add-customer", action: "script:add-customer" } as const;
  let report;
  try {
    // A refusal throws inside the transaction, so it rolls back and nothing is written.
    report = await auditedTransaction(db, context, (tx) =>
      linkCustomerAccount(tx, { tenantId: site.tenantId, siteId: site.id, userId: user.id, mobile, name }),
    );
  } catch (error) {
    if (error instanceof CustomerLinkRefused) fail(`${email}: ${error.message} Nothing was written.`);
    throw error;
  }

  console.log(`Customer ${mobile} at ${site.name}:`);
  console.log(`  customer row: ${report.created ? "created" : "already on file"} (name "${report.savedName}")`);
  console.log(`  account ${email}: ${report.linked ? "linked" : "already linked"}`);
  console.log(`  customer role on the site: ${report.memberAdded ? "added" : "already there"}`);
} finally {
  await db.$disconnect();
}
process.exit(0);
