-- ---------------------------------------------------------------------------
-- Hand written (spec 0004): tenant and site access control. No new tables.
-- Prisma's diff ignores CHECKs and triggers, so a rebuilt or squashed history must carry them over.
-- The presence test in packages/db reads pg_constraint and pg_trigger for every name below.
-- ---------------------------------------------------------------------------

-- Accountant moves from a tenant role to a site role. Runs before any trigger below exists, so the
-- move fires no notifications and no last builder admin check. Each live tenant accountant becomes
-- a site accountant on every live site of its tenant; one whose tenant has no live site gets no access.
DO $$
DECLARE
  converted integer;
  without_site integer;
  site_rows integer;
BEGIN
  SELECT
    count(*) FILTER (WHERE EXISTS (
      SELECT 1 FROM "site" s WHERE s."tenant_id" = tm."tenant_id" AND s."deleted_at" IS NULL)),
    count(*) FILTER (WHERE NOT EXISTS (
      SELECT 1 FROM "site" s WHERE s."tenant_id" = tm."tenant_id" AND s."deleted_at" IS NULL))
  INTO converted, without_site
  FROM "tenant_member" tm
  WHERE tm."role" = 'accountant' AND tm."deleted_at" IS NULL;

  INSERT INTO "site_member" ("tenant_id", "site_id", "user_id", "role", "created_by", "updated_by")
  SELECT s."tenant_id", s."id", tm."user_id", 'accountant', tm."created_by", NULL
  FROM "tenant_member" tm
  JOIN "site" s ON s."tenant_id" = tm."tenant_id" AND s."deleted_at" IS NULL
  WHERE tm."role" = 'accountant' AND tm."deleted_at" IS NULL
  ON CONFLICT ("site_id", "user_id", "role") WHERE "deleted_at" IS NULL DO NOTHING;
  GET DIAGNOSTICS site_rows = ROW_COUNT;

  RAISE NOTICE 'access_control: converted % tenant accountant(s) into % site accountant row(s); % had no live site and got no access',
    converted, site_rows, without_site;

  DELETE FROM "tenant_member" WHERE "role" = 'accountant';
END;
$$;

-- tenant_member: accountant is a site role now. The dead TenantRole value goes in a cleanup migration.
ALTER TABLE "tenant_member" ADD CONSTRAINT "tenant_member_no_accountant" CHECK ("role" <> 'accountant');

-- A tenant always keeps at least one active builder admin, whatever the write path. Locking the
-- tenant row queues concurrent removals; under READ COMMITTED (the Postgres default) the next
-- statement sees the other transaction's commit, so of two removals of the last two admins one fails.
CREATE FUNCTION "tenant_member_keep_last_builder_admin"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- Only an active builder admin row that stops being one: deleted, soft deleted, demoted, or moved.
  IF OLD."role" = 'builder_admin' AND OLD."deleted_at" IS NULL
    AND (TG_OP = 'DELETE' OR NEW."role" <> 'builder_admin' OR NEW."deleted_at" IS NOT NULL
      OR NEW."tenant_id" <> OLD."tenant_id") THEN
    PERFORM 1 FROM "tenant" WHERE "id" = OLD."tenant_id" FOR UPDATE;
    IF NOT EXISTS (
      SELECT 1 FROM "tenant_member"
      WHERE "tenant_id" = OLD."tenant_id" AND "role" = 'builder_admin' AND "deleted_at" IS NULL
        AND "id" <> OLD."id"
    ) THEN
      RAISE EXCEPTION 'tenant_member_keep_last_builder_admin: tenant % must keep at least one active builder admin', OLD."tenant_id"
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "tenant_member_keep_last_builder_admin"
BEFORE UPDATE OR DELETE ON "tenant_member"
FOR EACH ROW
EXECUTE FUNCTION "tenant_member_keep_last_builder_admin"();

-- Every access change is announced on the channel access_changed, delivered at commit. Each server
-- replica listens, drops its cached roles, and closes the affected live streams within 1 second.

-- Memberships: the old row on UPDATE and DELETE, the new row on INSERT, and on UPDATE also the new
-- row when it moved to another user, tenant, or site. siteId only for site_member.
CREATE FUNCTION "notify_access_changed"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  old_row jsonb;
  new_row jsonb;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    old_row := to_jsonb(OLD);
    PERFORM pg_notify('access_changed', jsonb_strip_nulls(jsonb_build_object(
      'kind', 'user', 'userId', old_row->>'user_id', 'tenantId', old_row->>'tenant_id', 'siteId', old_row->>'site_id'
    ))::text);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    new_row := to_jsonb(NEW);
    IF old_row IS NULL
      OR (new_row->'user_id', new_row->'tenant_id', new_row->'site_id')
        IS DISTINCT FROM (old_row->'user_id', old_row->'tenant_id', old_row->'site_id') THEN
      PERFORM pg_notify('access_changed', jsonb_strip_nulls(jsonb_build_object(
        'kind', 'user', 'userId', new_row->>'user_id', 'tenantId', new_row->>'tenant_id', 'siteId', new_row->>'site_id'
      ))::text);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER "tenant_member_access_changed"
AFTER INSERT OR UPDATE OR DELETE ON "tenant_member"
FOR EACH ROW
EXECUTE FUNCTION "notify_access_changed"();

CREATE TRIGGER "site_member_access_changed"
AFTER INSERT OR UPDATE OR DELETE ON "site_member"
FOR EACH ROW
EXECUTE FUNCTION "notify_access_changed"();

-- The super admin flag.
CREATE FUNCTION "notify_user_access_changed"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('access_changed', jsonb_build_object('kind', 'user', 'userId', NEW."id")::text);
  RETURN NULL;
END;
$$;

CREATE TRIGGER "user_access_changed"
AFTER UPDATE OF "is_super_admin" ON "user"
FOR EACH ROW
WHEN (OLD."is_super_admin" IS DISTINCT FROM NEW."is_super_admin")
EXECUTE FUNCTION "notify_user_access_changed"();

-- Suspending or reactivating a tenant.
CREATE FUNCTION "notify_tenant_access_changed"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('access_changed', jsonb_build_object('kind', 'tenant', 'tenantId', NEW."id")::text);
  RETURN NULL;
END;
$$;

CREATE TRIGGER "tenant_access_changed"
AFTER UPDATE OF "status" ON "tenant"
FOR EACH ROW
WHEN (OLD."status" IS DISTINCT FROM NEW."status")
EXECUTE FUNCTION "notify_tenant_access_changed"();

-- Soft deleting, restoring, or deleting a site.
CREATE FUNCTION "notify_site_access_changed"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."deleted_at" IS NOT DISTINCT FROM NEW."deleted_at" THEN
    RETURN NULL;
  END IF;
  PERFORM pg_notify('access_changed', jsonb_build_object('kind', 'site', 'siteId', OLD."id", 'tenantId', OLD."tenant_id")::text);
  RETURN NULL;
END;
$$;

CREATE TRIGGER "site_access_changed"
AFTER UPDATE OF "deleted_at" OR DELETE ON "site"
FOR EACH ROW
EXECUTE FUNCTION "notify_site_access_changed"();

-- Sign out (Better Auth deletes the session row). Better Auth's columns are camelCase.
CREATE FUNCTION "notify_session_access_changed"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('access_changed', jsonb_build_object('kind', 'session', 'sessionId', OLD."id", 'userId', OLD."userId")::text);
  RETURN NULL;
END;
$$;

CREATE TRIGGER "session_access_changed"
AFTER DELETE ON "session"
FOR EACH ROW
EXECUTE FUNCTION "notify_session_access_changed"();
