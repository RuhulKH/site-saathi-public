-- Hand written (spec 0006): refuse to run before the roles exist, or as any login but the owner, so
-- every object below, and the SECURITY DEFINER functions above all, belong to site_saathi_owner.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'site_saathi_owner')
    OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'site_saathi_app') THEN
    RAISE EXCEPTION 'audit_trail: the roles site_saathi_owner and site_saathi_app do not exist. Run bun run db:roles (infra/postgres/init/01-roles.sql) first.';
  END IF;
  IF current_user <> 'site_saathi_owner' THEN
    RAISE EXCEPTION 'audit_trail: migrations run as site_saathi_owner (MIGRATE_DATABASE_URL), not %.', current_user;
  END IF;
END;
$$;

-- CreateEnum
CREATE TYPE "AuditKind" AS ENUM ('row_change', 'event');

-- CreateEnum
CREATE TYPE "AuditOp" AS ENUM ('insert', 'update', 'delete');

-- CreateEnum
CREATE TYPE "AuditOutcome" AS ENUM ('success', 'denied');

-- CreateEnum
CREATE TYPE "AuditActorType" AS ENUM ('user', 'system', 'database', 'unknown');

-- CreateTable
CREATE TABLE "audit_event" (
    "id" UUID NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "tenant_id" UUID,
    "site_id" UUID,
    "kind" "AuditKind" NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT,
    "op" "AuditOp",
    "action" TEXT,
    "outcome" "AuditOutcome" NOT NULL,
    "reason" TEXT,
    "actor_type" "AuditActorType" NOT NULL,
    "actor_id" TEXT,
    "actor_super_admin" BOOLEAN NOT NULL DEFAULT false,
    "request_id" TEXT,
    "changed_fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "before" JSONB,
    "after" JSONB,
    "content_hash" TEXT NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "audit_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_export_mark" (
    "audit_event_id" UUID NOT NULL,
    "exported_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_export_mark_pkey" PRIMARY KEY ("audit_event_id")
);

-- CreateTable
CREATE TABLE "audit_export_state" (
    "chain" TEXT NOT NULL,
    "last_hash" TEXT,
    "low_water_seq" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_export_state_pkey" PRIMARY KEY ("chain")
);

-- CreateIndex
CREATE UNIQUE INDEX "audit_event_seq_key" ON "audit_event"("seq");

-- CreateIndex
CREATE INDEX "audit_event_tenant_id_entity_type_entity_id_seq_idx" ON "audit_event"("tenant_id", "entity_type", "entity_id", "seq");

-- CreateIndex
CREATE INDEX "audit_event_tenant_id_site_id_recorded_at_idx" ON "audit_event"("tenant_id", "site_id", "recorded_at");

-- ---------------------------------------------------------------------------
-- Hand written (spec 0006): the audit trail's functions, triggers, and grants.
-- Prisma's diff ignores them, so a rebuilt or squashed history must carry them over.
-- The presence test in packages/db reads pg_proc and pg_trigger for every name below.
-- Every function runs as its owner (site_saathi_owner) with a fixed search_path.
-- ---------------------------------------------------------------------------

-- The one content hash. The trigger and audit:verify both call it over the same stored values, so
-- nothing is hashed again in JavaScript. recorded_at is rendered in UTC to the millisecond, so neither
-- the connection's time zone nor microseconds change the result; jsonb's text output is deterministic.
CREATE FUNCTION "audit_content_hash"(
  p_id uuid, p_tenant_id uuid, p_site_id uuid, p_kind "AuditKind", p_entity_type text, p_entity_id text,
  p_op "AuditOp", p_action text, p_outcome "AuditOutcome", p_reason text, p_actor_type "AuditActorType",
  p_actor_id text, p_actor_super_admin boolean, p_request_id text, p_changed_fields text[],
  p_before jsonb, p_after jsonb, p_recorded_at timestamptz
) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT encode(sha256(convert_to(jsonb_build_object(
    'id', p_id,
    'tenant_id', p_tenant_id,
    'site_id', p_site_id,
    'kind', p_kind,
    'entity_type', p_entity_type,
    'entity_id', p_entity_id,
    'op', p_op,
    'action', p_action,
    'outcome', p_outcome,
    'reason', p_reason,
    'actor_type', p_actor_type,
    'actor_id', p_actor_id,
    'actor_super_admin', p_actor_super_admin,
    'request_id', p_request_id,
    'changed_fields', p_changed_fields,
    'before', p_before,
    'after', p_after,
    'recorded_at', to_char(p_recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  )::text, 'UTF8')), 'hex')
$$;

-- The transaction's audit context, set by setAuditContext (packages/db/src/audit.ts). A setting
-- reads as an empty string once the transaction that set it has ended, hence every NULLIF. With no
-- context, a database login is named (session_user, so a SET ROLE still counts) and anything else
-- is unknown (AC-5).
CREATE FUNCTION "audit_context"(
  OUT actor_type "AuditActorType", OUT actor_id text, OUT super_admin boolean,
  OUT action text, OUT request_id text, OUT reason text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  configured text := NULLIF(current_setting('audit.actor_type', true), '');
BEGIN
  IF configured IS NULL THEN
    IF session_user IN ('site_saathi_owner', 'postgres') THEN
      actor_type := 'database';
      actor_id := session_user::text;
    ELSE
      actor_type := 'unknown';
    END IF;
    super_admin := false;
    RETURN;
  END IF;
  actor_type := configured::"AuditActorType";
  actor_id := NULLIF(current_setting('audit.actor_id', true), '');
  super_admin := COALESCE(NULLIF(current_setting('audit.super_admin', true), '')::boolean, false);
  action := NULLIF(current_setting('audit.action', true), '');
  request_id := NULLIF(current_setting('audit.request_id', true), '');
  reason := NULLIF(current_setting('audit.reason', true), '');
END;
$$;

-- Both writers insert through here, so id, recorded_at, and content_hash are set the same way every time.
CREATE FUNCTION "audit_insert_entry"(
  p_tenant_id uuid, p_site_id uuid, p_kind "AuditKind", p_entity_type text, p_entity_id text,
  p_op "AuditOp", p_action text, p_outcome "AuditOutcome", p_reason text, p_actor_type "AuditActorType",
  p_actor_id text, p_actor_super_admin boolean, p_request_id text, p_changed_fields text[],
  p_before jsonb, p_after jsonb
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  entry_id uuid := uuidv7();
  recorded timestamptz := date_trunc('milliseconds', clock_timestamp());
  changed text[] := COALESCE(p_changed_fields, '{}');
  super_admin boolean := COALESCE(p_actor_super_admin, false);
BEGIN
  INSERT INTO "audit_event" (
    "id", "tenant_id", "site_id", "kind", "entity_type", "entity_id", "op", "action", "outcome", "reason",
    "actor_type", "actor_id", "actor_super_admin", "request_id", "changed_fields", "before", "after",
    "content_hash", "recorded_at"
  ) VALUES (
    entry_id, p_tenant_id, p_site_id, p_kind, p_entity_type, p_entity_id, p_op, p_action, p_outcome, p_reason,
    p_actor_type, p_actor_id, super_admin, p_request_id, changed, p_before, p_after,
    audit_content_hash(
      entry_id, p_tenant_id, p_site_id, p_kind, p_entity_type, p_entity_id, p_op, p_action, p_outcome,
      p_reason, p_actor_type, p_actor_id, super_admin, p_request_id, changed, p_before, p_after, recorded
    ),
    recorded
  );
  RETURN entry_id;
END;
$$;

-- One entry per changed row, in the writing transaction (AC-2). Insert: after is the whole row.
-- Update: both sides hold only the changed fields, and an update that changes nothing but
-- updated_at and updated_by writes nothing (AC-3). Delete: before is the whole row. Trigger
-- arguments, when given, name the only columns recorded (user: is_super_admin).
CREATE FUNCTION "audit_row_change"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  old_row jsonb;
  new_row jsonb;
  row_data jsonb;
  changed text[] := '{}';
  before_row jsonb;
  after_row jsonb;
  ctx record;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    old_row := to_jsonb(OLD);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    new_row := to_jsonb(NEW);
  END IF;
  row_data := COALESCE(new_row, old_row);

  IF TG_NARGS > 0 THEN
    old_row := (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(old_row) AS e WHERE e.key = ANY (TG_ARGV));
    new_row := (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(new_row) AS e WHERE e.key = ANY (TG_ARGV));
  END IF;

  IF TG_OP = 'UPDATE' THEN
    SELECT COALESCE(array_agg(k ORDER BY k COLLATE "C"), '{}')
    INTO changed
    FROM jsonb_object_keys(new_row) AS k
    WHERE k NOT IN ('updated_at', 'updated_by')
      AND new_row -> k IS DISTINCT FROM old_row -> k;
    IF cardinality(changed) = 0 THEN
      RETURN NULL;
    END IF;
    before_row := (SELECT jsonb_object_agg(k, old_row -> k) FROM unnest(changed) AS k);
    after_row := (SELECT jsonb_object_agg(k, new_row -> k) FROM unnest(changed) AS k);
  ELSE
    before_row := old_row;
    after_row := new_row;
  END IF;

  SELECT * INTO ctx FROM audit_context();
  PERFORM audit_insert_entry(
    (CASE TG_TABLE_NAME WHEN 'tenant' THEN row_data ->> 'id' ELSE row_data ->> 'tenant_id' END)::uuid,
    (CASE TG_TABLE_NAME WHEN 'site' THEN row_data ->> 'id' ELSE row_data ->> 'site_id' END)::uuid,
    'row_change', TG_TABLE_NAME, row_data ->> 'id', lower(TG_OP)::"AuditOp",
    ctx.action, 'success', ctx.reason, ctx.actor_type, ctx.actor_id, ctx.super_admin, ctx.request_id,
    changed, before_row, after_row
  );
  RETURN NULL;
END;
$$;

-- Actor stamps from the context's user (AC-6); a system, database, or unknown actor stamps nothing,
-- and a value the statement set is kept. On update, updated_by moves only when some other column
-- really changed, so a no op upsert stamps nothing. Runs after the table's other BEFORE triggers
-- (name order), so payment_immutable checks the row before the stamp touches updated_by.
CREATE FUNCTION "stamp_actor"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  actor text;
  old_row jsonb;
  new_row jsonb;
BEGIN
  IF NULLIF(current_setting('audit.actor_type', true), '') IS DISTINCT FROM 'user' THEN
    RETURN NEW;
  END IF;
  actor := NULLIF(current_setting('audit.actor_id', true), '');
  IF actor IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW."created_by" := COALESCE(NEW."created_by", actor);
    NEW."updated_by" := COALESCE(NEW."updated_by", actor);
    RETURN NEW;
  END IF;

  old_row := to_jsonb(OLD);
  new_row := to_jsonb(NEW);
  IF NEW."updated_by" IS NOT DISTINCT FROM OLD."updated_by"
    AND (new_row - ARRAY['updated_at', 'updated_by']) IS DISTINCT FROM (old_row - ARRAY['updated_at', 'updated_by']) THEN
    NEW."updated_by" := actor;
  END IF;
  -- A soft delete that names no deleted_by. Only master data tables have the column.
  IF new_row ? 'deleted_by'
    AND old_row ->> 'deleted_at' IS NULL AND new_row ->> 'deleted_at' IS NOT NULL
    AND new_row ->> 'deleted_by' IS NULL THEN
    NEW := jsonb_populate_record(NEW, jsonb_build_object('deleted_by', actor));
  END IF;
  RETURN NEW;
END;
$$;

-- audit_event is append only for every login, the owner included, while these triggers are enabled.
-- Disabling them is detected by audit:verify against the hash chained file, not prevented (AC-7).
CREATE FUNCTION "audit_event_immutable"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'audit_event_immutable: audit entries are never changed or deleted (% refused)', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "audit_event_immutable"
BEFORE UPDATE OR DELETE ON "audit_event"
FOR EACH ROW
EXECUTE FUNCTION "audit_event_immutable"();

CREATE TRIGGER "audit_event_no_truncate"
BEFORE TRUNCATE ON "audit_event"
FOR EACH STATEMENT
EXECUTE FUNCTION "audit_event_immutable"();

-- An event entry: denials, super admin access, receipt reprints, history views (AC-8). Returns its id.
-- The caller names the actor; the app takes it only from ctx.access or a job's constant.
CREATE FUNCTION "audit_record_event"(
  p_tenant_id uuid, p_site_id uuid, p_entity_type text, p_entity_id text, p_action text,
  p_outcome "AuditOutcome", p_reason text, p_actor_type "AuditActorType", p_actor_id text,
  p_super_admin boolean, p_request_id text
) RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT audit_insert_entry(
    p_tenant_id, p_site_id, 'event', p_entity_type, p_entity_id, NULL, p_action, p_outcome, p_reason,
    p_actor_type, p_actor_id, p_super_admin, p_request_id, '{}', NULL, NULL
  )
$$;

-- Audited tables: every table in public is audited or named on the exclusion list (AC-4). hold
-- (#7) and every later domain table add <table>_audit and <table>_stamp_actor in their own migration.
CREATE TRIGGER "tenant_audit" AFTER INSERT OR UPDATE OR DELETE ON "tenant" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "tenant_member_audit" AFTER INSERT OR UPDATE OR DELETE ON "tenant_member" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "site_audit" AFTER INSERT OR UPDATE OR DELETE ON "site" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "site_member_audit" AFTER INSERT OR UPDATE OR DELETE ON "site_member" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "plot_audit" AFTER INSERT OR UPDATE OR DELETE ON "plot" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "customer_audit" AFTER INSERT OR UPDATE OR DELETE ON "customer" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "booking_audit" AFTER INSERT OR UPDATE OR DELETE ON "booking" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "payment_audit" AFTER INSERT OR UPDATE OR DELETE ON "payment" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "stored_file_audit" AFTER INSERT OR UPDATE OR DELETE ON "stored_file" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();

-- user: only the super admin flag, so no Better Auth value ever enters the trail.
CREATE TRIGGER "user_super_admin_audit"
AFTER UPDATE OF "is_super_admin" ON "user"
FOR EACH ROW
WHEN (OLD."is_super_admin" IS DISTINCT FROM NEW."is_super_admin")
EXECUTE FUNCTION "audit_row_change"('is_super_admin');

-- Actor stamps on every audited table with created_by and updated_by (stored_file has no updated_by).
CREATE TRIGGER "tenant_stamp_actor" BEFORE INSERT OR UPDATE ON "tenant" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
CREATE TRIGGER "tenant_member_stamp_actor" BEFORE INSERT OR UPDATE ON "tenant_member" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
CREATE TRIGGER "site_stamp_actor" BEFORE INSERT OR UPDATE ON "site" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
CREATE TRIGGER "site_member_stamp_actor" BEFORE INSERT OR UPDATE ON "site_member" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
CREATE TRIGGER "plot_stamp_actor" BEFORE INSERT OR UPDATE ON "plot" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
CREATE TRIGGER "customer_stamp_actor" BEFORE INSERT OR UPDATE ON "customer" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
CREATE TRIGGER "booking_stamp_actor" BEFORE INSERT OR UPDATE ON "booking" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
CREATE TRIGGER "payment_stamp_actor" BEFORE INSERT OR UPDATE ON "payment" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();

-- Grants to the app login (AC-1). Existing objects first, then the per table changes; default
-- privileges cover tables and sequences the owner creates later, so they need no grant.
DO $$
BEGIN
  EXECUTE format('GRANT CONNECT, TEMP ON DATABASE %I TO site_saathi_app', current_database());
END;
$$;
GRANT USAGE ON SCHEMA public TO site_saathi_app;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO site_saathi_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO site_saathi_app;

-- Spec 0003's hard delete class: Better Auth's tables and stored_file (the orphan sweeper).
GRANT DELETE ON "user", "session", "account", "verification", "stored_file" TO site_saathi_app;

-- The app only reads the trail; entries come only from the owner's functions.
REVOKE INSERT, UPDATE ON "audit_event" FROM site_saathi_app;
REVOKE UPDATE ON "audit_export_mark" FROM site_saathi_app;
-- Migrations are the owner's alone. (Prisma's shadow database has no history table.)
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    REVOKE ALL ON "_prisma_migrations" FROM site_saathi_app;
  END IF;
END;
$$;

ALTER DEFAULT PRIVILEGES FOR ROLE site_saathi_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE ON TABLES TO site_saathi_app;
ALTER DEFAULT PRIVILEGES FOR ROLE site_saathi_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO site_saathi_app;

REVOKE ALL ON FUNCTION "audit_content_hash" FROM PUBLIC;
REVOKE ALL ON FUNCTION "audit_context" FROM PUBLIC;
REVOKE ALL ON FUNCTION "audit_insert_entry" FROM PUBLIC;
REVOKE ALL ON FUNCTION "audit_row_change" FROM PUBLIC;
REVOKE ALL ON FUNCTION "stamp_actor" FROM PUBLIC;
REVOKE ALL ON FUNCTION "audit_event_immutable" FROM PUBLIC;
REVOKE ALL ON FUNCTION "audit_record_event" FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "audit_content_hash" TO site_saathi_app;
GRANT EXECUTE ON FUNCTION "audit_record_event" TO site_saathi_app;
