import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";

import { testSiteCode } from "./test/database";
import { giveTestPlan, publishTestPriceList, testBookingPriceColumns } from "./test/prices";

// The audit trail's database rules (spec 0006), exercised with raw SQL through `pg` on both logins,
// which report the exact SQLSTATE of each refusal.
const app = new pg.Pool({ connectionString: inject("databaseUrl"), max: 4 });
const owner = new pg.Pool({ connectionString: inject("ownerDatabaseUrl"), max: 2 });

afterAll(async () => {
  await Promise.all([app.end(), owner.end()]);
});

type Context = {
  actorType: "user" | "system";
  actorId: string;
  action?: string;
  superAdmin?: boolean;
  reason?: string;
};

const USER: Context = { actorType: "user", actorId: "user-staff", action: "plot.hold" };
const SYSTEM: Context = { actorType: "system", actorId: "script:test", action: "script:test" };

/** Runs `work` in one transaction on `pool`, labelled with `context` first when given, then commits. */
async function inTransaction<T>(
  pool: pg.Pool,
  context: Context | null,
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (context) {
      await client.query(
        `SELECT set_config('audit.actor_type', $1, true), set_config('audit.actor_id', $2, true),
           set_config('audit.super_admin', $3, true), set_config('audit.action', $4, true),
           set_config('audit.request_id', '', true), set_config('audit.reason', $5, true)`,
        [
          context.actorType,
          context.actorId,
          context.superAdmin ? "true" : "false",
          context.action ?? "",
          context.reason ?? "",
        ],
      );
    }
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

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

type Entry = Record<string, unknown>;

const entriesOf = async (entityId: string): Promise<Entry[]> =>
  (await app.query("SELECT * FROM audit_event WHERE entity_id = $1 ORDER BY seq", [entityId])).rows as Entry[];

let w: { tenant: string; site: string; plot: string };

beforeEach(async () => {
  w = await inTransaction(app, SYSTEM, async (client) => {
    const tenant = (await client.query("INSERT INTO tenant (name) VALUES ($1) RETURNING id", [`Audit ${randomUUID()}`]))
      .rows[0].id;
    const site = (
      await client.query("INSERT INTO site (tenant_id, name, slug, code) VALUES ($1, 'Site', $2, $3) RETURNING id", [
        tenant,
        `audit-${randomUUID()}`,
        testSiteCode(),
      ])
    ).rows[0].id;
    const plot = (
      await client.query(
        "INSERT INTO plot (tenant_id, site_id, number, sort_order, area_sqft) VALUES ($1, $2, '1', 1, 480) RETURNING id",
        [tenant, site],
      )
    ).rows[0].id;
    return { tenant, site, plot };
  });
});

describe("one entry per changed row, in the writing transaction (AC-2)", () => {
  it("records an insert's whole row, the context, a content hash, and the row's tenant and site", async () => {
    const [entry] = await entriesOf(w.plot);
    expect(entry).toMatchObject({
      kind: "row_change",
      entity_type: "plot",
      op: "insert",
      tenant_id: w.tenant,
      site_id: w.site,
      actor_type: "system",
      actor_id: "script:test",
      action: "script:test",
      outcome: "success",
      changed_fields: [],
      before: null,
    });
    expect(entry!.after).toMatchObject({ id: w.plot, number: "1", status: "available", area_sqft: 480 });
    expect(entry!.content_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("uses a tenant row's own id as its tenant, and a site row's own id as its site", async () => {
    expect((await entriesOf(w.tenant))[0]).toMatchObject({ tenant_id: w.tenant, site_id: null });
    expect((await entriesOf(w.site))[0]).toMatchObject({ tenant_id: w.tenant, site_id: w.site });
  });

  it("records an update's changed fields only, with both sides, and a delete's whole row", async () => {
    await inTransaction(app, USER, (client) =>
      client.query("UPDATE plot SET status = 'reserved', reserved_reason = 'vip', updated_at = now() WHERE id = $1", [
        w.plot,
      ]),
    );
    const file = await inTransaction(app, SYSTEM, async (client) => {
      const id = randomUUID();
      await client.query(
        "INSERT INTO stored_file (id, key, kind, size, mime, sha256) VALUES ($1, $2, 'document', 1, 'application/pdf', $3)",
        [id, `test/${id}`, "0".repeat(64)],
      );
      await client.query("DELETE FROM stored_file WHERE id = $1", [id]);
      return id;
    });

    expect((await entriesOf(w.plot))[1]).toMatchObject({
      op: "update",
      actor_type: "user",
      actor_id: "user-staff",
      action: "plot.hold",
      changed_fields: ["reserved_reason", "status"],
      before: { status: "available", reserved_reason: null },
      after: { status: "reserved", reserved_reason: "vip" },
    });
    const [, deleted] = await entriesOf(file);
    expect(deleted).toMatchObject({
      op: "delete",
      after: null,
      before: expect.objectContaining({ id: file, kind: "document" }),
    });
  });

  it("leaves no entry when the transaction rolls back", async () => {
    await expect(
      inTransaction(app, USER, async (client) => {
        await client.query("UPDATE plot SET tags = ARRAY['x'] WHERE id = $1", [w.plot]);
        throw new Error("the rest failed");
      }),
    ).rejects.toThrow("the rest failed");
    expect(await entriesOf(w.plot)).toHaveLength(1);
  });

  it("refuses the write when the audit trigger fails", async () => {
    const error = await rejection(() =>
      inTransaction(app, { ...USER, actorType: "robot" as "user" }, (client) =>
        client.query("UPDATE plot SET tags = ARRAY['x'] WHERE id = $1", [w.plot]),
      ),
    );
    expect(error.code).toBe("22P02");
    expect((await app.query("SELECT tags FROM plot WHERE id = $1", [w.plot])).rows[0].tags).toEqual([]);
  });
});

describe("no entry for an update that changes only the stamps (AC-3)", () => {
  it("skips updated_at and updated_by alone, and a no op upsert", async () => {
    await inTransaction(app, USER, async (client) => {
      await client.query("UPDATE plot SET updated_at = now(), updated_by = 'someone' WHERE id = $1", [w.plot]);
      await client.query(
        `INSERT INTO plot (tenant_id, site_id, number, sort_order, area_sqft) VALUES ($1, $2, '1', 1, 480)
         ON CONFLICT (site_id, number) WHERE deleted_at IS NULL DO UPDATE SET updated_at = plot.updated_at`,
        [w.tenant, w.site],
      );
    });
    expect((await entriesOf(w.plot)).map((entry) => entry.op)).toEqual(["insert"]);
  });
});

describe("actor stamps (AC-6)", () => {
  it("fills created_by and updated_by from a user context, and leaves them null for a system one", async () => {
    const [byUser, bySystem] = [
      await inTransaction(
        app,
        USER,
        async (client) =>
          (
            await client.query("INSERT INTO tenant (name) VALUES ($1) RETURNING created_by, updated_by", [
              `U ${randomUUID()}`,
            ])
          ).rows[0],
      ),
      await inTransaction(
        app,
        SYSTEM,
        async (client) =>
          (
            await client.query("INSERT INTO tenant (name) VALUES ($1) RETURNING created_by, updated_by", [
              `S ${randomUUID()}`,
            ])
          ).rows[0],
      ),
    ];
    expect(byUser).toEqual({ created_by: "user-staff", updated_by: "user-staff" });
    expect(bySystem).toEqual({ created_by: null, updated_by: null });
  });

  it("keeps a value the statement set, stamps updated_by on a real change, and deleted_by on a soft delete", async () => {
    const stamps = await inTransaction(app, USER, async (client) => {
      const kept = (
        await client.query(
          "INSERT INTO tenant (name, created_by) VALUES ($1, 'explicit') RETURNING created_by, updated_by",
          [`K ${randomUUID()}`],
        )
      ).rows[0];
      const changed = (
        await client.query("UPDATE plot SET tags = ARRAY['corner'] WHERE id = $1 RETURNING updated_by", [w.plot])
      ).rows[0];
      const removed = (
        await client.query("UPDATE plot SET deleted_at = now() WHERE id = $1 RETURNING deleted_by, updated_by", [
          w.plot,
        ])
      ).rows[0];
      return { kept, changed, removed };
    });
    expect(stamps).toEqual({
      kept: { created_by: "explicit", updated_by: "user-staff" },
      changed: { updated_by: "user-staff" },
      removed: { deleted_by: "user-staff", updated_by: "user-staff" },
    });
  });

  it("lets booking_immutable check the row first and still accept the stamped updated_by", async () => {
    const booking = await inTransaction(app, SYSTEM, async (client) => {
      const customer = (
        await client.query(
          "INSERT INTO customer (tenant_id, name, mobile) VALUES ($1, 'Asha', '9876543210') RETURNING id",
          [w.tenant],
        )
      ).rows[0].id;
      const priceList = await publishTestPriceList(client, { tenantId: w.tenant, siteId: w.site });
      const price = testBookingPriceColumns(priceList.id, 100_000n);
      const id = (
        await client.query(
          `INSERT INTO booking (tenant_id, site_id, plot_id, customer_id, number, total_paise, booked_by,
           price_list_id, list_price_paise, price_snapshot)
         VALUES ($1, $2, $3, $4, $5, 100000, 'staff', $6, $7, $8) RETURNING id`,
          [
            w.tenant,
            w.site,
            w.plot,
            customer,
            `B-${randomUUID()}`,
            price.price_list_id,
            price.list_price_paise,
            price.price_snapshot,
          ],
        )
      ).rows[0].id as string;
      await giveTestPlan(client, { tenantId: w.tenant, siteId: w.site, bookingId: id, totalPaise: 100_000n });
      return id;
    });
    const updated = await inTransaction(
      app,
      USER,
      async (client) =>
        (
          await client.query("UPDATE booking SET status = 'cancelled' WHERE id = $1 RETURNING status, updated_by", [
            booking,
          ])
        ).rows[0],
    );
    expect(updated).toEqual({ status: "cancelled", updated_by: "user-staff" });
    expect((await entriesOf(booking)).at(-1)).toMatchObject({ op: "update", changed_fields: ["status"] });
  });
});

describe("who a write without a context is (AC-5)", () => {
  it("names a database login by session_user, even under SET ROLE", async () => {
    await inTransaction(owner, null, (client) =>
      client.query("UPDATE plot SET tags = ARRAY['owner'] WHERE id = $1", [w.plot]),
    );
    await inTransaction(owner, null, async (client) => {
      await client.query("SET LOCAL ROLE site_saathi_app");
      await client.query("UPDATE plot SET tags = ARRAY['as app'] WHERE id = $1", [w.plot]);
    });
    const [, asOwner, underSetRole] = await entriesOf(w.plot);
    expect(asOwner).toMatchObject({ actor_type: "database", actor_id: "site_saathi_owner", action: null });
    expect(underSetRole).toMatchObject({ actor_type: "database", actor_id: "site_saathi_owner" });
  });

  it("records any other write without a context as unknown, over a real app login connection", async () => {
    const client = await app.connect();
    try {
      await client.query("BEGIN");
      await client.query("UPDATE plot SET tags = ARRAY['nobody'] WHERE id = $1", [w.plot]);
      const { rows } = await client.query(
        "SELECT actor_type, actor_id FROM audit_event WHERE entity_id = $1 ORDER BY seq DESC LIMIT 1",
        [w.plot],
      );
      expect(rows[0]).toEqual({ actor_type: "unknown", actor_id: null });
    } finally {
      // Rolled back, so the run's own check for unknown entries stays clean.
      await client.query("ROLLBACK");
      client.release();
    }
  });
});

describe("the app login's limits (AC-1, AC-7)", () => {
  it.each([
    ["UPDATE audit_event SET reason = 'x'"],
    ["DELETE FROM audit_event"],
    ["TRUNCATE audit_event"],
    [
      "INSERT INTO audit_event (id, kind, entity_type, outcome, actor_type, content_hash, recorded_at) VALUES (uuidv7(), 'event', 'x', 'success', 'system', 'x', now())",
    ],
    ["DELETE FROM booking"],
    ["DELETE FROM plot"],
    ["UPDATE audit_export_mark SET exported_at = now()"],
    ["DELETE FROM _prisma_migrations"],
  ])("refuses %s", async (sql) => {
    const error = await rejection(() => app.query(sql));
    expect(error.code).toBe("42501");
  });

  it("cannot alter a table or switch its triggers off", async () => {
    expect((await rejection(() => app.query("ALTER TABLE plot DISABLE TRIGGER ALL"))).code).toBe("42501");
    expect(
      (await rejection(() => app.query("ALTER TABLE audit_event DISABLE TRIGGER audit_event_immutable"))).code,
    ).toBe("42501");
  });

  it("still deletes Better Auth rows and stored files, and runs every transaction under 60 seconds", async () => {
    await app.query("DELETE FROM verification WHERE false");
    await app.query("DELETE FROM stored_file WHERE false");
    const { rows } = await app.query(
      "SELECT current_setting('transaction_timeout') AS tx, current_setting('idle_in_transaction_session_timeout') AS idle",
    );
    expect(rows[0]).toEqual({ tx: "1min", idle: "1min" });
  });
});

describe("audit_event for the owner (AC-7)", () => {
  it.each([
    ["UPDATE audit_event SET reason = 'x' WHERE entity_id = $1"],
    ["DELETE FROM audit_event WHERE entity_id = $1"],
  ])("refuses %s on the immutability trigger", async (sql) => {
    const error = await rejection(() => owner.query(sql, [w.plot]));
    expect(error.code).toBe("23001");
    expect(error.message).toContain("audit_event_immutable");
  });

  it("refuses TRUNCATE on the statement trigger", async () => {
    const error = await rejection(() => owner.query("TRUNCATE audit_event"));
    expect(error.code).toBe("23001");
  });
});

describe("the content hash (AC-12)", () => {
  it.each(["UTC", "Asia/Kolkata"])("recomputes to the stored value under session time zone %s", async (zone) => {
    const client = await app.connect();
    try {
      await client.query(`SET TIME ZONE '${zone}'`);
      const { rows } = await client.query(
        `SELECT content_hash = audit_content_hash(id, tenant_id, site_id, kind, entity_type, entity_id, op, action, outcome,
           reason, actor_type, actor_id, actor_super_admin, request_id, changed_fields, before, after, recorded_at) AS same
         FROM audit_event WHERE entity_id = ANY($1)`,
        [[w.tenant, w.site, w.plot]],
      );
      expect(rows.map((row) => row.same)).toEqual([true, true, true]);
    } finally {
      client.release();
    }
  });
});

describe("user rows (AC-4)", () => {
  it("records only a change of the super admin flag, and only that column", async () => {
    const user = randomUUID();
    await inTransaction(app, SYSTEM, async (client) => {
      await client.query(`INSERT INTO "user" (id, name, email, "updatedAt") VALUES ($1, 'Someone', $2, now())`, [
        user,
        `${user}@example.test`,
      ]);
      await client.query(`UPDATE "user" SET name = 'Renamed', "emailVerified" = true WHERE id = $1`, [user]);
      await client.query(`UPDATE "user" SET is_super_admin = true WHERE id = $1`, [user]);
    });
    expect(await entriesOf(user)).toEqual([
      expect.objectContaining({
        entity_type: "user",
        op: "update",
        tenant_id: null,
        site_id: null,
        changed_fields: ["is_super_admin"],
        before: { is_super_admin: false },
        after: { is_super_admin: true },
      }),
    ]);
  });
});

type Denial = {
  tenant: string | null;
  site: string | null;
  entityType: string | null;
  entityId: string | null;
  action: string | null;
  reason: string | null;
  actor: string | null;
  requestId: string | null;
};

type DenialResult = { result: string; cap: string | null };

/** A refused site call by `actor`, as recordDenial sends it; `overrides` changes any argument. */
function siteDenial(actor: string, overrides: Partial<Denial> = {}): Denial {
  return {
    tenant: w.tenant,
    site: w.site,
    entityType: "site",
    entityId: w.site,
    action: "plot.hold",
    reason: "no_permission",
    actor,
    requestId: "request-denial",
    ...overrides,
  };
}

/** One call of the denial cap, as its own autocommit statement unless `client` holds a transaction. */
async function recordDenial(client: pg.Pool | pg.PoolClient, denial: Denial): Promise<DenialResult> {
  const { rows } = await client.query<DenialResult>(
    "SELECT result, cap FROM audit_record_denial($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8)",
    [
      denial.tenant,
      denial.site,
      denial.entityType,
      denial.entityId,
      denial.action,
      denial.reason,
      denial.actor,
      denial.requestId,
    ],
  );
  return rows[0]!;
}

const deniedBy = async (actor: string): Promise<Entry[]> =>
  (await app.query("SELECT * FROM audit_event WHERE actor_id = $1 AND outcome = 'denied' ORDER BY seq", [actor]))
    .rows as Entry[];

describe("the denial cap's function contract (AC-14)", () => {
  it("writes a refusal as a denied event entry with a content hash, and returns recorded with no cap", async () => {
    const actor = randomUUID();

    expect(await recordDenial(app, siteDenial(actor))).toEqual({ result: "recorded", cap: null });

    const [entry] = await deniedBy(actor);
    expect(entry).toMatchObject({
      kind: "event",
      op: null,
      outcome: "denied",
      tenant_id: w.tenant,
      site_id: w.site,
      entity_type: "site",
      entity_id: w.site,
      action: "plot.hold",
      reason: "no_permission",
      actor_type: "user",
      actor_super_admin: false,
      request_id: "request-denial",
      changed_fields: [],
      before: null,
      after: null,
    });
    const { rows } = await app.query(
      `SELECT content_hash = audit_content_hash(id, tenant_id, site_id, kind, entity_type, entity_id, op, action, outcome,
         reason, actor_type, actor_id, actor_super_admin, request_id, changed_fields, before, after, recorded_at) AS same
       FROM audit_event WHERE id = $1`,
      [entry!.id],
    );
    expect(rows[0]).toEqual({ same: true });
  });

  it("refuses a denial through audit_record_event, so no code path writes an uncapped one", async () => {
    const error = await rejection(() =>
      app.query(
        `SELECT audit_record_event($1::uuid, $2::uuid, 'site', $3, 'plot.hold', 'denied', 'no_permission', 'user', $4, false, NULL)`,
        [w.tenant, w.site, w.site, randomUUID()],
      ),
    );
    expect(error.code).toBe("23514");
    expect(error.message).toContain("audit_record_denial");
  });

  it.each([
    ["no actor", { actor: null }],
    ["no action", { action: null }],
    ["no reason", { reason: null }],
    ["no entity type", { entityType: null }],
    ["an entity type other than site, tenant, or platform", { entityType: "plot" }],
    ["a reason only the cap may write", { reason: "denial_cap_user" }],
  ])("refuses %s", async (_name, overrides: Partial<Denial>) => {
    const actor = randomUUID();

    const error = await rejection(() => recordDenial(app, siteDenial(actor, overrides)));

    expect(error.code).toBe("23514");
    expect(await deniedBy(actor)).toEqual([]);
  });

  it("matches the cap prefix literally, so _ in a reason is not a wildcard", async () => {
    expect(await recordDenial(app, siteDenial(randomUUID(), { reason: "denialXcapXuser" }))).toEqual({
      result: "recorded",
      cap: null,
    });
  });

  it("records a platform denial with no tenant, site, or entity id", async () => {
    const actor = randomUUID();
    const platform = siteDenial(actor, { tenant: null, site: null, entityType: "platform", entityId: null });

    expect(await recordDenial(app, platform)).toEqual({ result: "recorded", cap: null });
    expect(await deniedBy(actor)).toEqual([
      expect.objectContaining({ tenant_id: null, site_id: null, entity_type: "platform", entity_id: null }),
    ]);
  });
});

describe("the per user denial caps (AC-14)", () => {
  it("records 5 refusals of one action in a minute, then one denial_cap_action row, then nothing", async () => {
    const actor = randomUUID();
    const results: DenialResult[] = [];
    for (let call = 0; call < 7; call++) results.push(await recordDenial(app, siteDenial(actor)));

    expect(results).toEqual([
      ...Array.from({ length: 5 }, () => ({ result: "recorded", cap: null })),
      { result: "cap_row", cap: "denial_cap_action" },
      { result: "skipped", cap: null },
    ]);
    const entries = await deniedBy(actor);
    expect(entries.map((entry) => entry.reason)).toEqual([...Array(5).fill("no_permission"), "denial_cap_action"]);
    // The cap row carries what the refused denial would have.
    expect(entries.at(-1)).toMatchObject({
      tenant_id: w.tenant,
      site_id: w.site,
      entity_type: "site",
      entity_id: w.site,
      action: "plot.hold",
      request_id: "request-denial",
      actor_type: "user",
      outcome: "denied",
    });
  });

  it("still records the same user's other actions while one action is capped", async () => {
    const actor = randomUUID();
    for (let call = 0; call < 6; call++) await recordDenial(app, siteDenial(actor));

    expect(await recordDenial(app, siteDenial(actor, { action: "plot.release" }))).toEqual({
      result: "recorded",
      cap: null,
    });
  });

  it("records 20 refusals across actions in a minute, then one denial_cap_user row, then nothing", async () => {
    const actor = randomUUID();
    const results: DenialResult[] = [];
    for (let call = 0; call < 22; call++) {
      results.push(await recordDenial(app, siteDenial(actor, { action: `action.${call}` })));
    }

    expect(results.slice(0, 20).every((row) => row.result === "recorded")).toBe(true);
    expect(results.slice(20)).toEqual([
      { result: "cap_row", cap: "denial_cap_user" },
      { result: "skipped", cap: null },
    ]);
    const entries = await deniedBy(actor);
    expect(entries).toHaveLength(21);
    expect(entries.at(-1)).toMatchObject({ reason: "denial_cap_user", action: "action.20" });
  });

  it("decides 20 concurrent refusals of one user one at a time, and leaves another user unaffected", async () => {
    const actor = randomUUID();
    const other = randomUUID();
    const pool = new pg.Pool({ connectionString: inject("databaseUrl"), max: 20 });
    try {
      // Every connection open before the calls start, so they really run at once.
      const clients = await Promise.all(Array.from({ length: 20 }, () => pool.connect()));
      clients.forEach((client) => client.release());

      const results = await Promise.all(Array.from({ length: 20 }, () => recordDenial(pool, siteDenial(actor))));

      const count = (result: string) => results.filter((row) => row.result === result).length;
      expect([count("recorded"), count("cap_row"), count("skipped")]).toEqual([5, 1, 14]);
      expect(results.find((row) => row.result === "cap_row")?.cap).toBe("denial_cap_action");
      const entries = await deniedBy(actor);
      expect(entries.map((entry) => entry.reason)).toEqual([...Array(5).fill("no_permission"), "denial_cap_action"]);

      expect(await recordDenial(pool, siteDenial(other))).toEqual({ result: "recorded", cap: null });
    } finally {
      await pool.end();
    }
  });
});

/** Runs `work` as the owner in one transaction that is always rolled back, so nothing it writes stays. */
async function rolledBack(work: (client: pg.PoolClient) => Promise<void>): Promise<void> {
  const client = await owner.connect();
  try {
    await client.query("BEGIN");
    await work(client);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}

type Backdated = {
  count: number;
  /** How long ago, as a Postgres interval. */
  age: string;
  /** null: a different user for every row. */
  actor: string | null;
  action?: string;
  tenant?: string | null;
  site?: string | null;
};

/**
 * Inserts well formed backdated `denied` rows as the owner (the windows read clock_timestamp(), so
 * only the owner can make old rows): each with a uuidv7() id, the backdated recorded_at, and its own
 * content hash. The immutability triggers block only UPDATE, DELETE, and TRUNCATE.
 */
async function backdate(client: pg.PoolClient, rows: Backdated): Promise<void> {
  const tenant = rows.tenant === undefined ? w.tenant : rows.tenant;
  const site = rows.site === undefined ? w.site : rows.site;
  await client.query(
    `INSERT INTO audit_event (id, tenant_id, site_id, kind, entity_type, entity_id, op, action, outcome, reason,
       actor_type, actor_id, actor_super_admin, request_id, changed_fields, before, after, content_hash, recorded_at)
     SELECT v.id, v.tenant_id, v.site_id, 'event', 'site', v.entity_id, NULL, v.action, 'denied', 'no_permission',
       'user', v.actor_id, false, NULL, '{}', NULL, NULL,
       audit_content_hash(v.id, v.tenant_id, v.site_id, 'event', 'site', v.entity_id, NULL, v.action, 'denied',
         'no_permission', 'user', v.actor_id, false, NULL, '{}', NULL, NULL, v.recorded_at),
       v.recorded_at
     FROM (
       SELECT uuidv7() AS id, $1::uuid AS tenant_id, $2::uuid AS site_id, $3::text AS entity_id, $4::text AS action,
         COALESCE($5::text, gen_random_uuid()::text) AS actor_id,
         date_trunc('milliseconds', clock_timestamp() - $6::interval) AS recorded_at
       FROM generate_series(1, $7::integer)
     ) AS v`,
    [tenant, site, w.site, rows.action ?? "plot.hold", rows.actor, rows.age, rows.count],
  );
}

const outsiderDenial = (actor: string, overrides: Partial<Denial> = {}) =>
  siteDenial(actor, { tenant: null, site: null, ...overrides });

describe("the denial cap's windows (AC-14)", () => {
  it("counts 200 of a user's rows in the last day: the next refusal writes denial_cap_day once, the one after nothing", async () => {
    await rolledBack(async (client) => {
      const actor = randomUUID();
      await backdate(client, { count: 200, age: "23 hours", actor, action: "plot.release" });

      expect(await recordDenial(client, siteDenial(actor))).toEqual({ result: "cap_row", cap: "denial_cap_day" });
      expect(await recordDenial(client, siteDenial(actor, { action: "site.view" }))).toEqual({
        result: "skipped",
        cap: null,
      });
      const { rows } = await client.query(
        "SELECT reason, action FROM audit_event WHERE actor_id = $1 AND recorded_at > now() - interval '1 hour'",
        [actor],
      );
      expect(rows).toEqual([{ reason: "denial_cap_day", action: "plot.hold" }]);
    });
  });

  it("slides: rows just inside a window count, rows just past 60 seconds or 24 hours do not", async () => {
    await rolledBack(async (client) => {
      const inside = randomUUID();
      const pastMinute = randomUUID();
      const pastMinuteAcross = randomUUID();
      const pastDay = randomUUID();
      await backdate(client, { count: 5, age: "50 seconds", actor: inside });
      await backdate(client, { count: 5, age: "61 seconds", actor: pastMinute });
      for (let index = 0; index < 20; index++) {
        await backdate(client, { count: 1, age: "61 seconds", actor: pastMinuteAcross, action: `action.${index}` });
      }
      await backdate(client, { count: 200, age: "24 hours 1 minute", actor: pastDay });

      expect(await recordDenial(client, siteDenial(inside))).toEqual({ result: "cap_row", cap: "denial_cap_action" });
      expect(await recordDenial(client, siteDenial(pastMinute))).toEqual({ result: "recorded", cap: null });
      expect(await recordDenial(client, siteDenial(pastMinuteAcross))).toEqual({ result: "recorded", cap: null });
      expect(await recordDenial(client, siteDenial(pastDay))).toEqual({ result: "recorded", cap: null });
    });
  });

  it("caps every outsider together at 1,000 rows a day, with one cap row from anyone, never a member", async () => {
    await rolledBack(async (client) => {
      await backdate(client, { count: 1000, age: "1 hour", actor: null, tenant: null, site: null });

      expect(await recordDenial(client, outsiderDenial(randomUUID()))).toEqual({
        result: "cap_row",
        cap: "denial_cap_outside",
      });
      // Another outsider finds that cap row: one per window, from any user.
      expect(await recordDenial(client, outsiderDenial(randomUUID()))).toEqual({ result: "skipped", cap: null });
      // A member of the probed builder is capped per user only, so a swarm cannot silence them.
      expect(await recordDenial(client, siteDenial(randomUUID()))).toEqual({ result: "recorded", cap: null });
      // A platform refusal has no tenant either, but probed no builder.
      const platform = { tenant: null, site: null, entityType: "platform", entityId: null };
      expect(await recordDenial(client, siteDenial(randomUUID(), platform))).toEqual({ result: "recorded", cap: null });

      const { rows } = await client.query(
        "SELECT tenant_id, site_id, entity_type, entity_id FROM audit_event WHERE reason = 'denial_cap_outside'",
      );
      expect(rows).toEqual([{ tenant_id: null, site_id: null, entity_type: "site", entity_id: w.site }]);
    });
  });

  it("counts outsider rows of the last day only", async () => {
    await rolledBack(async (client) => {
      await backdate(client, { count: 1000, age: "24 hours 1 minute", actor: null, tenant: null, site: null });

      expect(await recordDenial(client, outsiderDenial(randomUUID()))).toEqual({ result: "recorded", cap: null });
    });
  });
});
