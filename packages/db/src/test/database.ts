import { randomInt } from "node:crypto";

import { inject } from "vitest";

import { createPrismaClient, type Database } from "../index";

const SITE_CODE_CHARACTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/**
 * A random 6 character `site.code` (spec 0005: `site_code_format`, unique per builder). Every site a
 * test inserts needs one; tests that read the code back pass their own instead.
 */
export function testSiteCode(): string {
  return Array.from({ length: 6 }, () => SITE_CODE_CHARACTERS[randomInt(SITE_CODE_CHARACTERS.length)]).join("");
}

declare module "vitest" {
  export interface ProvidedContext {
    /** The migrated constraint test database, as the app login (global setup of the `db-postgres` project). */
    databaseUrl: string;
    /** The same database as the owner login (spec 0006): database rule tests and privilege checks only. */
    ownerDatabaseUrl: string;
    /**
     * A second migrated database, as the app login, that only one test file uses at a time: for
     * tests that read the whole audit trail (export and verify), so other files' writes never reach it.
     */
    isolatedDatabaseUrl: string;
    /** The isolated database as the owner login. */
    isolatedOwnerDatabaseUrl: string;
  }
}

/**
 * The app login's guarded client on the constraint test database, as the server and the worker use
 * it: a write with no audit context is recorded as `unknown`, which fails the run. Only for
 * `*.pg.test.ts` files.
 */
export function createTestClient(options: { poolMax?: number } = {}) {
  return createPrismaClient({ DATABASE_URL: inject("databaseUrl") }, { poolMax: options.poolMax ?? 10 });
}

/** The audit context every fixture connection starts with: Postgres options, set per session. */
export const FIXTURE_ACTOR = "test:fixtures";

/**
 * The app login with a session wide audit context (`system`, `test:fixtures`), for the data a test
 * sets up and for library calls the test drives itself. A transaction's own context still wins.
 */
export function createFixtureClient(options: { poolMax?: number } = {}) {
  const url = new URL(inject("databaseUrl"));
  url.searchParams.set("options", `-c audit.actor_type=system -c audit.actor_id=${FIXTURE_ACTOR}`);
  return createPrismaClient({ DATABASE_URL: url.toString() }, { poolMax: options.poolMax ?? 10 });
}

/** Master data tables a test may mark soft deleted directly. */
type SoftDeleteTable = "site" | "site_member" | "plot" | "customer";

/**
 * Marks one row soft deleted with raw SQL, skipping `softDelete`'s live children checks: the state a
 * test needs for "a deleted plot or site turns up later". The client refuses `deletedAt` in update data.
 */
export async function markSoftDeleted(
  db: Database,
  table: SoftDeleteTable,
  id: string,
  by: string | null = null,
): Promise<void> {
  await db.$executeRawUnsafe(
    `UPDATE ${table} SET deleted_at = now(), deleted_by = $2 WHERE id = $1::uuid AND deleted_at IS NULL`,
    id,
    by,
  );
}
