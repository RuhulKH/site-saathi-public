// Global setup for the `db-postgres` Vitest project (spec 0003): constraint tests run against real
// Postgres, in a separate `<dev database>_test` database on the dev server. Each run drops it,
// creates it again, and applies every migration, so payments (which can never be deleted) start clean.
// Spec 0006: the owner login creates and migrates it; tests run app behavior as the app login, and the
// teardown fails the run if any write without an audit context was recorded as `unknown`.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import pg from "pg";
import type { TestProject } from "vitest/node";

// The ProvidedContext type for `databaseUrl`; types only, nothing loads at run time.
import type {} from "./database";

const dbPackageDir = fileURLToPath(new URL("../..", import.meta.url));

function run(args: string[], env: NodeJS.ProcessEnv = process.env) {
  return execFileSync("bun", ["run", "--bun", ...args], { cwd: dbPackageDir, env, encoding: "utf8", stdio: "pipe" });
}

type DevUrls = { DATABASE_URL: string; MIGRATE_DATABASE_URL: string };

function devUrls(): DevUrls {
  const { DATABASE_URL, MIGRATE_DATABASE_URL } = process.env;
  if (DATABASE_URL && MIGRATE_DATABASE_URL) return { DATABASE_URL, MIGRATE_DATABASE_URL };
  return JSON.parse(
    run(["varlock", "load", "--path", ".", "--format", "json", "--filter", "DATABASE_URL,MIGRATE_DATABASE_URL"]),
  ) as DevUrls;
}

function withTestSuffix(value: string): URL {
  const url = new URL(value);
  url.pathname = `${url.pathname}_test`;
  return url;
}

/**
 * TEST_DATABASE_URL (app login) and TEST_MIGRATE_DATABASE_URL (owner login) when set; else the dev
 * URLs with `_test` added to the database name.
 */
function testDatabaseUrls(): { app: URL; owner: URL } {
  const { TEST_DATABASE_URL, TEST_MIGRATE_DATABASE_URL } = process.env;
  if (TEST_DATABASE_URL && TEST_MIGRATE_DATABASE_URL) {
    return { app: new URL(TEST_DATABASE_URL), owner: new URL(TEST_MIGRATE_DATABASE_URL) };
  }
  const dev = devUrls();
  return { app: withTestSuffix(dev.DATABASE_URL), owner: withTestSuffix(dev.MIGRATE_DATABASE_URL) };
}

export default async function setup(project: TestProject) {
  const { app, owner } = testDatabaseUrls();
  const name = decodeURIComponent(owner.pathname.slice(1));
  // This database is dropped on every run: refuse anything that is not clearly a test database.
  if (!name.endsWith("_test") || decodeURIComponent(app.pathname.slice(1)) !== name) {
    throw new Error(
      `Refusing to reset "${name}": the constraint test database name must end in _test, the same for both logins.`,
    );
  }

  // The owner may create databases in dev and test only (POSTGRES_OWNER_CREATEDB, spec 0006).
  const maintenance = new URL(owner);
  maintenance.pathname = "/postgres";
  const client = new pg.Client({ connectionString: maintenance.toString() });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS ${client.escapeIdentifier(name)} WITH (FORCE)`);
    await client.query(`CREATE DATABASE ${client.escapeIdentifier(name)}`);
  } finally {
    await client.end();
  }

  run(["prisma", "migrate", "deploy"], {
    ...process.env,
    DATABASE_URL: app.toString(),
    MIGRATE_DATABASE_URL: owner.toString(),
  });

  // A second copy of the fresh schema, made before any test connects, for the tests that read the
  // whole audit trail (export and verify): other files' writes never reach it (spec 0006).
  const isolatedName = `${name}_isolated`;
  const admin = new pg.Client({ connectionString: maintenance.toString() });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(isolatedName)} WITH (FORCE)`);
    await admin.query(
      `CREATE DATABASE ${admin.escapeIdentifier(isolatedName)} TEMPLATE ${admin.escapeIdentifier(name)}`,
    );
  } finally {
    await admin.end();
  }
  const isolated = (url: URL) => {
    const copy = new URL(url);
    copy.pathname = `/${encodeURIComponent(isolatedName)}`;
    return copy.toString();
  };

  project.provide("databaseUrl", app.toString());
  project.provide("ownerDatabaseUrl", owner.toString());
  project.provide("isolatedDatabaseUrl", isolated(app));
  project.provide("isolatedOwnerDatabaseUrl", isolated(owner));

  // AC-5: every write the app's own code makes carries a context. Fixtures write as `test:fixtures`
  // and database rule tests as the owner, so any `unknown` entry is a code path that forgot one.
  return async function teardown() {
    const check = new pg.Client({ connectionString: app.toString() });
    await check.connect();
    try {
      const { rows } = await check.query<{ count: string; tables: string[] | null }>(
        `SELECT count(*) AS count, array_agg(DISTINCT entity_type) AS tables FROM audit_event WHERE actor_type = 'unknown'`,
      );
      const count = Number(rows[0]?.count ?? 0);
      if (count > 0) {
        throw new Error(
          `${count} audit entries were recorded as actor unknown (tables: ${rows[0]?.tables?.join(", ")}). ` +
            "Some write ran without an audit context: use ctx.db.$transaction or auditedTransaction (spec 0006, AC-5).",
        );
      }
    } finally {
      await check.end();
    }
  };
}
