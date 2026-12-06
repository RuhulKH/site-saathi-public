// One time setup (spec 0003, AC-11): makes an existing signed up account the builder admin of a
// tenant, creating the tenant if it does not exist, and optionally super admin. Running it again
// changes nothing. The only way is_super_admin is ever set.
// Usage, from apps/server: bun run bootstrap:tenant -- --tenant "<name>" --admin-email <email> [--super-admin]
// Production: docker compose run --rm server bun run bootstrap:tenant -- --tenant "<name>" --admin-email <email>
import { parseArgs } from "node:util";

import { auditedTransaction, createPrismaClient } from "@site-saathi/db";

import { ENV } from "../src/env.server";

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
      tenant: { type: "string" },
      "admin-email": { type: "string" },
      "super-admin": { type: "boolean", default: false },
    },
    strict: true,
  });
} catch (error) {
  fail(
    `${(error as Error).message}\nUsage: bun run bootstrap:tenant -- --tenant "<name>" --admin-email <email> [--super-admin]`,
  );
}

const tenantName = parsed.values.tenant?.trim();
const email = parsed.values["admin-email"]?.trim().toLowerCase();
const superAdmin = parsed.values["super-admin"];
if (!tenantName) fail("--tenant needs a tenant name. Nothing was written.");
if (!email) fail("--admin-email needs the email of a signed up account. Nothing was written.");

const db = createPrismaClient(ENV, { poolMax: 2 });

try {
  const user = await db.user.findUnique({
    where: { email },
    select: { id: true, isSuperAdmin: true },
  });
  if (!user) fail(`No account for ${email}. Sign up first at /login, then run this again.`);

  // Recorded as the system actor `script:bootstrap-tenant` (spec 0006), the super admin flag included.
  const context = {
    actorType: "system",
    actorId: "script:bootstrap-tenant",
    action: "script:bootstrap-tenant",
  } as const;
  const report = await auditedTransaction(db, context, async (tx) => {
    let tenant = await tx.tenant.findUnique({ where: { name: tenantName }, select: { id: true } });
    const tenantCreated = !tenant;
    tenant ??= await tx.tenant.create({ data: { name: tenantName }, select: { id: true } });

    const member = await tx.tenantMember.findFirst({
      where: { tenantId: tenant.id, userId: user.id, role: "builder_admin" },
      select: { id: true },
    });
    if (!member) {
      await tx.tenantMember.create({
        data: { tenantId: tenant.id, userId: user.id, role: "builder_admin" },
      });
    }

    const superAdminSet = superAdmin && !user.isSuperAdmin;
    if (superAdminSet) {
      await tx.user.update({ where: { id: user.id }, data: { isSuperAdmin: true } });
    }

    return { tenantCreated, memberAdded: !member, superAdminSet };
  });

  console.log(`Tenant "${tenantName}": ${report.tenantCreated ? "created" : "already existed"}`);
  console.log(`Builder admin ${email}: ${report.memberAdded ? "added" : "already a builder admin"}`);
  if (superAdmin) {
    console.log(`Super admin: ${report.superAdminSet ? "set" : "already set"}`);
  }
} finally {
  await db.$disconnect();
}
process.exit(0);
