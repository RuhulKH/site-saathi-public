import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import type { AccessChange } from "./listen";
import { testSiteCode } from "./test/database";

// The access_control migration's triggers (spec 0004), run for real. As the owner login, like the
// other database rule tests (spec 0006): raw SQL reaches every write path, a raw DELETE included,
// which is what AC-14 and AC-17 promise to cover.
const pool = new pg.Pool({ connectionString: inject("ownerDatabaseUrl"), max: 4 });

// A second connection listening as each server replica does. Other test files write meanwhile, so
// each test keeps only the payloads that name its own ids.
const listener = new pg.Client({ connectionString: inject("ownerDatabaseUrl") });
const received: Record<string, unknown>[] = [];

beforeAll(async () => {
  listener.on("notification", (message) => {
    if (message.channel === "access_changed" && message.payload) {
      received.push(JSON.parse(message.payload) as Record<string, unknown>);
    }
  });
  await listener.connect();
  await listener.query("LISTEN access_changed");
});

afterAll(async () => {
  await listener.end();
  await pool.end();
});

type Row = Record<string, unknown>;

async function insert(table: string, row: Row): Promise<Row> {
  const columns = Object.keys(row).map((column) => `"${column}"`);
  const placeholders = columns.map((_, index) => `$${index + 1}`);
  const { rows } = await pool.query(
    `INSERT INTO "${table}" (${columns.join(", ")}) VALUES (${placeholders.join(", ")}) RETURNING *`,
    Object.values(row),
  );
  return rows[0] as Row;
}

/** A tenant with two sites, its builder admin, a staff member on site one with a session, and a bystander. */
async function createWorld() {
  const id = () => randomUUID();
  const w = {
    tenant: id(),
    site: id(),
    otherSite: id(),
    admin: id(),
    staff: id(),
    other: id(),
    session: id(),
    adminMember: "",
    staffMember: "",
  };
  for (const user of [w.admin, w.staff, w.other]) {
    await insert("user", { id: user, name: "Person", email: `${user}@example.test`, updatedAt: new Date() });
  }
  await insert("tenant", { id: w.tenant, name: `Tenant ${w.tenant}` });
  for (const site of [w.site, w.otherSite]) {
    await insert("site", { id: site, tenant_id: w.tenant, name: "Site", slug: `site-${site}`, code: testSiteCode() });
  }
  w.adminMember = String(
    (await insert("tenant_member", { tenant_id: w.tenant, user_id: w.admin, role: "builder_admin" })).id,
  );
  w.staffMember = String(
    (await insert("site_member", { tenant_id: w.tenant, site_id: w.site, user_id: w.staff, role: "site_staff" })).id,
  );
  await insert("session", {
    id: w.session,
    token: `token-${w.session}`,
    expiresAt: new Date(Date.now() + 3_600_000),
    updatedAt: new Date(),
    userId: w.staff,
  });
  return w;
}

type World = Awaited<ReturnType<typeof createWorld>>;

let w: World;

beforeEach(async () => {
  w = await createWorld();
});

/**
 * Runs `write`, then returns every `access_changed` payload it sent that names one of this test's
 * ids, in the order sent. Postgres delivers notifications in commit order, so once a marker sent
 * after the write arrives, every payload the write sent has too.
 */
async function changesFrom(write: () => Promise<unknown>): Promise<AccessChange[]> {
  const from = received.length;
  await write();
  const marker = randomUUID();
  await pool.query("SELECT pg_notify('access_changed', $1)", [JSON.stringify({ kind: "marker", marker })]);
  await vi.waitFor(() => expect(received.slice(from).some((payload) => payload.marker === marker)).toBe(true));
  const ours = new Set(Object.values(w));
  return received
    .slice(from)
    .filter((payload) => Object.values(payload).some((value) => ours.has(value as string))) as AccessChange[];
}

const sql =
  (text: string, values: unknown[] = []) =>
  () =>
    pool.query(text, values);

describe("membership changes (AC-14)", () => {
  it("announces a new tenant membership with the user and tenant, and no site", async () => {
    const changes = await changesFrom(
      sql(`INSERT INTO tenant_member (tenant_id, user_id, role) VALUES ($1, $2, 'builder_admin')`, [w.tenant, w.staff]),
    );
    expect(changes).toEqual([{ kind: "user", userId: w.staff, tenantId: w.tenant }]);
  });

  it("announces a new site membership with the user, tenant, and site", async () => {
    const changes = await changesFrom(
      sql(`INSERT INTO site_member (tenant_id, site_id, user_id, role) VALUES ($1, $2, $3, 'broker')`, [
        w.tenant,
        w.otherSite,
        w.other,
      ]),
    );
    expect(changes).toEqual([{ kind: "user", userId: w.other, tenantId: w.tenant, siteId: w.otherSite }]);
  });

  it("announces a role change once, for the row's user", async () => {
    const changes = await changesFrom(sql(`UPDATE site_member SET role = 'broker' WHERE id = $1`, [w.staffMember]));
    expect(changes).toEqual([{ kind: "user", userId: w.staff, tenantId: w.tenant, siteId: w.site }]);
  });

  it("announces both users when a membership moves to someone else", async () => {
    const changes = await changesFrom(
      sql(`UPDATE site_member SET user_id = $2 WHERE id = $1`, [w.staffMember, w.other]),
    );
    expect(changes).toEqual([
      { kind: "user", userId: w.staff, tenantId: w.tenant, siteId: w.site },
      { kind: "user", userId: w.other, tenantId: w.tenant, siteId: w.site },
    ]);
  });

  it("announces both sites when a membership moves to another site", async () => {
    const changes = await changesFrom(
      sql(`UPDATE site_member SET site_id = $2 WHERE id = $1`, [w.staffMember, w.otherSite]),
    );
    expect(changes).toEqual([
      { kind: "user", userId: w.staff, tenantId: w.tenant, siteId: w.site },
      { kind: "user", userId: w.staff, tenantId: w.tenant, siteId: w.otherSite },
    ]);
  });

  it("announces a soft deleted membership", async () => {
    const changes = await changesFrom(sql(`UPDATE site_member SET deleted_at = now() WHERE id = $1`, [w.staffMember]));
    expect(changes).toEqual([{ kind: "user", userId: w.staff, tenantId: w.tenant, siteId: w.site }]);
  });

  it("announces a membership removed with a raw DELETE", async () => {
    const changes = await changesFrom(sql(`DELETE FROM site_member WHERE id = $1`, [w.staffMember]));
    expect(changes).toEqual([{ kind: "user", userId: w.staff, tenantId: w.tenant, siteId: w.site }]);
  });
});

describe("user, tenant, site, and session changes (AC-14, AC-23)", () => {
  it("announces a super admin flag change, and nothing for another column", async () => {
    expect(await changesFrom(sql(`UPDATE "user" SET is_super_admin = true WHERE id = $1`, [w.other]))).toEqual([
      { kind: "user", userId: w.other },
    ]);
    expect(await changesFrom(sql(`UPDATE "user" SET name = 'Renamed' WHERE id = $1`, [w.other]))).toEqual([]);
  });

  // covers: AC-13
  it("announces a tenant suspended and reactivated, and nothing for a rename or the same status", async () => {
    expect(await changesFrom(sql(`UPDATE tenant SET status = 'suspended' WHERE id = $1`, [w.tenant]))).toEqual([
      { kind: "tenant", tenantId: w.tenant },
    ]);
    expect(await changesFrom(sql(`UPDATE tenant SET status = 'suspended' WHERE id = $1`, [w.tenant]))).toEqual([]);
    expect(await changesFrom(sql(`UPDATE tenant SET name = 'Renamed' WHERE id = $1`, [w.tenant]))).toEqual([]);
    expect(await changesFrom(sql(`UPDATE tenant SET status = 'active' WHERE id = $1`, [w.tenant]))).toEqual([
      { kind: "tenant", tenantId: w.tenant },
    ]);
  });

  it("announces a site soft deleted, restored, and deleted, and nothing for a rename", async () => {
    const site = { kind: "site", siteId: w.otherSite, tenantId: w.tenant };
    expect(await changesFrom(sql(`UPDATE site SET deleted_at = now() WHERE id = $1`, [w.otherSite]))).toEqual([site]);
    expect(await changesFrom(sql(`UPDATE site SET deleted_at = NULL WHERE id = $1`, [w.otherSite]))).toEqual([site]);
    expect(await changesFrom(sql(`UPDATE site SET name = 'Renamed' WHERE id = $1`, [w.otherSite]))).toEqual([]);
    expect(await changesFrom(sql(`DELETE FROM site WHERE id = $1`, [w.otherSite]))).toEqual([site]);
  });

  // covers: AC-23
  it("announces a signed out session with its user", async () => {
    expect(await changesFrom(sql(`DELETE FROM session WHERE id = $1`, [w.session]))).toEqual([
      { kind: "session", sessionId: w.session, userId: w.staff },
    ]);
  });
});

/** Runs the statement and returns the Postgres error it raised (fails the test if none). */
async function rejection(run: () => Promise<unknown>): Promise<pg.DatabaseError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof pg.DatabaseError) return error;
    throw error;
  }
  throw new Error("expected Postgres to reject the statement, but it succeeded");
}

const LAST_ADMIN = { code: "23001", message: expect.stringContaining("tenant_member_keep_last_builder_admin") };

describe("the last builder admin (AC-17)", () => {
  it.each([
    ["soft deleted", `UPDATE tenant_member SET deleted_at = now() WHERE id = $1`],
    ["demoted", `UPDATE tenant_member SET role = 'accountant' WHERE id = $1`],
    ["deleted with raw SQL", `DELETE FROM tenant_member WHERE id = $1`],
  ])("refuses the tenant's last active builder admin being %s", async (_how, text) => {
    expect(await rejection(sql(text, [w.adminMember]))).toMatchObject(LAST_ADMIN);
  });

  it("refuses moving the last builder admin to another tenant", async () => {
    const otherTenant = randomUUID();
    await insert("tenant", { id: otherTenant, name: `Tenant ${otherTenant}` });
    expect(
      await rejection(sql(`UPDATE tenant_member SET tenant_id = $2 WHERE id = $1`, [w.adminMember, otherTenant])),
    ).toMatchObject(LAST_ADMIN);
  });

  it("allows removing a builder admin while another stays, but not the one left", async () => {
    const second = await insert("tenant_member", { tenant_id: w.tenant, user_id: w.staff, role: "builder_admin" });
    await pool.query(`UPDATE tenant_member SET deleted_at = now() WHERE id = $1`, [w.adminMember]);

    expect(await rejection(sql(`DELETE FROM tenant_member WHERE id = $1`, [second.id]))).toMatchObject(LAST_ADMIN);
  });

  it("lets exactly one of two concurrent removals of the last two builder admins commit", async () => {
    const second = await insert("tenant_member", { tenant_id: w.tenant, user_id: w.staff, role: "builder_admin" });
    const first = await pool.connect();
    const other = await pool.connect();
    try {
      const { rows } = await other.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const otherPid = rows[0]!.pid;
      await first.query("BEGIN");
      await other.query("BEGIN");
      await first.query(`UPDATE tenant_member SET deleted_at = now() WHERE id = $1`, [w.adminMember]);
      const blocked = other.query(`UPDATE tenant_member SET deleted_at = now() WHERE id = $1`, [second.id]).then(
        () => null,
        (error: pg.DatabaseError) => error,
      );
      // The second removal waits on the tenant row lock the first one holds: without it, each would
      // still see the other admin and both would commit.
      await vi.waitFor(async () => {
        const { rows: activity } = await pool.query<{ wait: string | null }>(
          "SELECT wait_event_type AS wait FROM pg_stat_activity WHERE pid = $1",
          [otherPid],
        );
        expect(activity[0]?.wait).toBe("Lock");
      });
      await first.query("COMMIT");
      const error = await blocked;
      await other.query("ROLLBACK");

      expect(error).toMatchObject(LAST_ADMIN);
      const { rows: admins } = await pool.query(
        `SELECT id FROM tenant_member WHERE tenant_id = $1 AND role = 'builder_admin' AND deleted_at IS NULL`,
        [w.tenant],
      );
      expect(admins).toEqual([{ id: second.id }]);
    } finally {
      first.release();
      other.release();
    }
  });
});

const MIGRATIONS_DIR = fileURLToPath(new URL("../prisma/migrations/", import.meta.url));

describe("the accountant move (AC-18)", () => {
  it("makes each live tenant accountant a site accountant on every live site, and reports the counts", async () => {
    // A scratch database migrated up to just before access_control, the move's starting point.
    const owner = new URL(inject("ownerDatabaseUrl"));
    const name = `${decodeURIComponent(owner.pathname.slice(1))}_accountant_move`;
    const maintenance = new URL(owner);
    maintenance.pathname = "/postgres";
    const admin = new pg.Client({ connectionString: maintenance.toString() });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(name)} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(name)}`);

    const scratch = new URL(owner);
    scratch.pathname = `/${encodeURIComponent(name)}`;
    const db = new pg.Client({ connectionString: scratch.toString() });
    const notices: string[] = [];
    db.on("notice", (notice) => notices.push(notice.message ?? ""));
    await db.connect();
    try {
      const migrations = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .toSorted();
      const run = (migration: string) => db.query(readFileSync(`${MIGRATIONS_DIR}${migration}/migration.sql`, "utf8"));
      // Each file runs as its own transaction, as a deploy does: the enum value commits before its use.
      for (const migration of migrations.filter((migration) => migration < "20261025100500_access_control")) {
        await run(migration);
      }

      const id = () => randomUUID();
      const ids = { a: id(), b: id(), a1: id(), a2: id(), aGone: id(), bGone: id() };
      const users = { accountant: id(), former: id(), lonely: id(), admin: id() };
      const at = (table: string, row: Row) => {
        const columns = Object.keys(row).map((column) => `"${column}"`);
        return db.query(
          `INSERT INTO "${table}" (${columns.join(", ")}) VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")})`,
          Object.values(row),
        );
      };
      for (const user of Object.values(users)) {
        await at("user", { id: user, name: "Person", email: `${user}@example.test`, updatedAt: new Date() });
      }
      await at("tenant", { id: ids.a, name: "Tenant A" });
      await at("tenant", { id: ids.b, name: "Tenant B" });
      for (const [site, tenant, deletedAt] of [
        [ids.a1, ids.a, null],
        [ids.a2, ids.a, null],
        [ids.aGone, ids.a, new Date()],
        [ids.bGone, ids.b, new Date()],
      ] as const) {
        await at("site", { id: site, tenant_id: tenant, name: "Site", slug: `site-${site}`, deleted_at: deletedAt });
      }
      await at("tenant_member", { tenant_id: ids.a, user_id: users.admin, role: "builder_admin" });
      await at("tenant_member", {
        tenant_id: ids.a,
        user_id: users.accountant,
        role: "accountant",
        created_by: "maker",
      });
      await at("tenant_member", {
        tenant_id: ids.a,
        user_id: users.former,
        role: "accountant",
        deleted_at: new Date(),
      });
      await at("tenant_member", { tenant_id: ids.b, user_id: users.lonely, role: "accountant" });
      // Already a site accountant on A1: the move leaves that row alone.
      await at("site_member", {
        tenant_id: ids.a,
        site_id: ids.a1,
        user_id: users.accountant,
        role: "accountant",
        created_by: "earlier",
      });

      await run("20261025100500_access_control");

      expect(notices).toContain(
        "access_control: converted 1 tenant accountant(s) into 1 site accountant row(s); 1 had no live site and got no access",
      );
      const { rows: siteRows } = await db.query(
        `SELECT site_id, user_id, created_by FROM site_member WHERE role = 'accountant' ORDER BY created_by`,
      );
      expect(siteRows).toEqual([
        { site_id: ids.a1, user_id: users.accountant, created_by: "earlier" },
        { site_id: ids.a2, user_id: users.accountant, created_by: "maker" },
      ]);
      const { rows: tenantRows } = await db.query(`SELECT user_id, role FROM tenant_member`);
      expect(tenantRows).toEqual([{ user_id: users.admin, role: "builder_admin" }]);
    } finally {
      await db.end();
      await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(name)} WITH (FORCE)`);
      await admin.end();
    }
  });
});
