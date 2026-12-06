-- The two database roles (spec 0006). Idempotent; runs as the postgres superuser:
--   a fresh volume: the Postgres image runs it from /docker-entrypoint-initdb.d/
--   an existing database: bun run db:roles (from the repo root)
--
-- site_saathi_owner owns the database, the schema, and every object in it, and runs migrations.
-- site_saathi_app is what the server, the worker, and the scripts connect as; the audit_trail
-- migration grants its privileges. A role that exists keeps its password: rotate one by hand with
-- ALTER ROLE ... PASSWORD, then change the root .env.
\set ON_ERROR_STOP on

\getenv owner_password POSTGRES_OWNER_PASSWORD
\getenv app_password POSTGRES_APP_PASSWORD
-- true in dev and test only: Prisma's shadow database and the test database need CREATEDB.
\set owner_createdb false
\getenv owner_createdb POSTGRES_OWNER_CREATEDB

\if :{?owner_password}
\else
  DO $$ BEGIN RAISE EXCEPTION '01-roles.sql: POSTGRES_OWNER_PASSWORD is not set in the postgres container'; END $$;
\endif
\if :{?app_password}
\else
  DO $$ BEGIN RAISE EXCEPTION '01-roles.sql: POSTGRES_APP_PASSWORD is not set in the postgres container'; END $$;
\endif

SELECT format('CREATE ROLE site_saathi_owner LOGIN PASSWORD %L', :'owner_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'site_saathi_owner')
\gexec

SELECT format('CREATE ROLE site_saathi_app LOGIN PASSWORD %L', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'site_saathi_app')
\gexec

SELECT format('ALTER ROLE site_saathi_owner %s', CASE WHEN :'owner_createdb' = 'true' THEN 'CREATEDB' ELSE 'NOCREATEDB' END)
\gexec

-- No app role transaction lives longer than 60 seconds, so the audit exporter's low water line
-- (10 minutes) can never pass an entry that is still to commit (AC-1, AC-11).
ALTER ROLE site_saathi_app SET transaction_timeout = '60s';
ALTER ROLE site_saathi_app SET idle_in_transaction_session_timeout = '60s';

-- Lets tests SET LOCAL ROLE site_saathi_app to prove the app's privilege limits.
GRANT site_saathi_app TO site_saathi_owner;

-- The database and its dev test sibling (the test setup drops and creates that one as the owner).
DO $$
DECLARE
  db text;
BEGIN
  FOR db IN
    SELECT datname FROM pg_database WHERE datname IN (current_database(), current_database() || '_test')
  LOOP
    EXECUTE format('ALTER DATABASE %I OWNER TO site_saathi_owner', db);
  END LOOP;
END;
$$;

ALTER SCHEMA public OWNER TO site_saathi_owner;

-- Everything in public that is not the owner's yet and no extension owns. Indexes and TOAST tables
-- follow their table, and a sequence linked to a column follows its table.
DO $$
DECLARE
  obj record;
BEGIN
  FOR obj IN
    SELECT c.relkind, format('%I.%I', n.nspname, c.relname) AS name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm')
      AND c.relowner <> 'site_saathi_owner'::regrole
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER %s %s OWNER TO site_saathi_owner',
      CASE obj.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' ELSE 'TABLE' END,
      obj.name);
  END LOOP;

  FOR obj IN
    SELECT format('%I.%I', n.nspname, c.relname) AS name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'S'
      AND c.relowner <> 'site_saathi_owner'::regrole
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
          AND (d.deptype = 'e' OR (d.deptype IN ('a', 'i') AND d.refclassid = 'pg_class'::regclass)))
  LOOP
    EXECUTE format('ALTER SEQUENCE %s OWNER TO site_saathi_owner', obj.name);
  END LOOP;

  -- The Prisma enums and any domains.
  FOR obj IN
    SELECT format('%I.%I', n.nspname, t.typname) AS name
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public'
      AND t.typtype IN ('e', 'd')
      AND t.typowner <> 'site_saathi_owner'::regrole
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER TYPE %s OWNER TO site_saathi_owner', obj.name);
  END LOOP;

  -- The trigger functions of specs 0003 and 0004, and any later ones.
  FOR obj IN
    SELECT p.oid::regprocedure::text AS name
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind IN ('f', 'p')
      AND p.proowner <> 'site_saathi_owner'::regrole
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER ROUTINE %s OWNER TO site_saathi_owner', obj.name);
  END LOOP;
END;
$$;
