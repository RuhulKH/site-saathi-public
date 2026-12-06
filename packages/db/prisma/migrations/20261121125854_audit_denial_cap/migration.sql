-- Hand edited (spec 0006, AC-14): run as the owner, so audit_record_denial belongs to
-- site_saathi_owner like the other audit functions and runs with its rights.
DO $$
BEGIN
  IF current_user <> 'site_saathi_owner' THEN
    RAISE EXCEPTION 'audit_denial_cap: migrations run as site_saathi_owner (MIGRATE_DATABASE_URL), not %.', current_user;
  END IF;
END;
$$;

-- CreateIndex
CREATE INDEX "audit_event_denied_actor_idx" ON "audit_event"("actor_id", "recorded_at") WHERE (outcome = 'denied'::"AuditOutcome");

-- CreateIndex
CREATE INDEX "audit_event_denied_outside_idx" ON "audit_event"("recorded_at") WHERE ((outcome = 'denied'::"AuditOutcome") AND (tenant_id IS NULL) AND (entity_type <> 'platform'::text));

-- ---------------------------------------------------------------------------
-- Hand written (spec 0006, the denial cap): Prisma's diff ignores these, so a rebuilt or squashed
-- history must carry them over. The presence test in packages/db (migration-guards.pg.test.ts)
-- lists every name below.
-- ---------------------------------------------------------------------------

-- The only way a refused call enters audit_event (AC-8, AC-14). Refusals are the one kind of entry
-- any signed in user can cause at will, so the database bounds them: per user 5 a minute for one
-- action, 20 a minute, and 200 a day, and 1,000 a day across every caller who probes a builder
-- they hold no membership in (an outsider denial: no tenant, a site or tenant scope). Past a cap it
-- writes one cap row per cap window, then nothing; the refusal still lives in the logs.
-- Always called as its own autocommit statement, so its per user lock lasts only for that call and
-- its row is committed before the next caller counts. Returns `result` (recorded, cap_row, skipped)
-- and `cap`, the reason of the cap row this call wrote (null unless result is cap_row).
CREATE FUNCTION "audit_record_denial"(
  p_tenant_id uuid, p_site_id uuid, p_entity_type text, p_entity_id text, p_action text, p_reason text,
  p_actor_id text, p_request_id text, OUT result text, OUT cap text
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp SET lock_timeout = '250ms'
AS $$
DECLARE
  v_now timestamptz;
  v_outside boolean;
  v_day integer;
  v_minute integer;
  v_action integer;
  v_outsiders integer := 0;
  v_cap text;
BEGIN
  IF p_actor_id IS NULL OR p_action IS NULL OR p_reason IS NULL OR p_entity_type IS NULL THEN
    RAISE EXCEPTION 'audit_record_denial: the actor, action, reason, and entity type are required'
      USING ERRCODE = 'check_violation';
  END IF;
  -- The three scope kinds recordDenial sends, so "outsider" means the same here and in AC-14.
  IF p_entity_type NOT IN ('site', 'tenant', 'platform') THEN
    RAISE EXCEPTION 'audit_record_denial: the entity type must be site, tenant, or platform'
      USING ERRCODE = 'check_violation';
  END IF;
  -- Only this function writes cap rows. starts_with, not LIKE, where _ matches any character.
  IF starts_with(p_reason, 'denial_cap_') THEN
    RAISE EXCEPTION 'audit_record_denial: denial_cap_ reasons are written by the cap only'
      USING ERRCODE = 'check_violation';
  END IF;
  v_outside := p_tenant_id IS NULL AND p_entity_type <> 'platform';

  -- One user's denials are decided one at a time; different users never wait on each other. A wait
  -- past lock_timeout raises (recordDenial logs it as not recorded). The function is VOLATILE, so
  -- each statement below takes a fresh snapshot and sees the previous holder's committed row. The
  -- windows read one clock, taken after the lock, so a wait never skews them.
  PERFORM pg_advisory_xact_lock(hashtextextended('audit_denial:' || p_actor_id, 0));
  v_now := clock_timestamp();

  -- The user's counts, cap rows included, from the newest 201 of their denials in the last day: no
  -- limit is above 200, so older rows from before the cap never slow the locked read.
  SELECT count(*),
         count(*) FILTER (WHERE recent.recorded_at > v_now - interval '60 seconds'),
         count(*) FILTER (WHERE recent.recorded_at > v_now - interval '60 seconds' AND recent.action = p_action)
    INTO v_day, v_minute, v_action
    FROM (
      SELECT e.recorded_at, e.action FROM audit_event e
      WHERE e.outcome = 'denied' AND e.actor_id = p_actor_id AND e.recorded_at > v_now - interval '24 hours'
      ORDER BY e.recorded_at DESC
      LIMIT 201
    ) AS recent;

  -- Every user's outsider rows in the last day. No global lock: one queue for every outsider refusal
  -- would choke exactly during a swarm, so concurrent calls can pass the limit by at most the
  -- number of open connections.
  IF v_outside THEN
    SELECT count(*) INTO v_outsiders
      FROM (
        SELECT 1 FROM audit_event e
        WHERE e.outcome = 'denied' AND e.tenant_id IS NULL AND e.entity_type <> 'platform'
          AND e.recorded_at > v_now - interval '24 hours'
        LIMIT 1001
      ) AS outsiders;
  END IF;

  -- A limit is reached when its count is at least that number; the first reached names the cap.
  v_cap := CASE
    WHEN v_outside AND v_outsiders >= 1000 THEN 'denial_cap_outside'
    WHEN v_day >= 200 THEN 'denial_cap_day'
    WHEN v_minute >= 20 THEN 'denial_cap_user'
    WHEN v_action >= 5 THEN 'denial_cap_action'
  END;

  IF v_cap IS NULL THEN
    PERFORM audit_insert_entry(
      p_tenant_id, p_site_id, 'event', p_entity_type, p_entity_id, NULL, p_action, 'denied', p_reason,
      'user', p_actor_id, false, p_request_id, '{}', NULL, NULL
    );
    result := 'recorded';
    RETURN;
  END IF;

  -- One cap row per cap window. Its own query, never the newest 201 above: a cap row older than
  -- those would be missed and written twice. Only the first cap reached is considered.
  IF v_cap = 'denial_cap_outside' THEN
    PERFORM 1 FROM audit_event e
      WHERE e.outcome = 'denied' AND e.tenant_id IS NULL AND e.entity_type <> 'platform'
        AND e.recorded_at > v_now - interval '24 hours' AND e.reason = v_cap
      LIMIT 1;
  ELSE
    PERFORM 1 FROM audit_event e
      WHERE e.outcome = 'denied' AND e.actor_id = p_actor_id AND e.reason = v_cap
        AND e.recorded_at > v_now - CASE WHEN v_cap = 'denial_cap_day' THEN interval '24 hours' ELSE interval '60 seconds' END
        AND (v_cap <> 'denial_cap_action' OR e.action = p_action)
      LIMIT 1;
  END IF;
  IF FOUND THEN
    result := 'skipped';
    RETURN;
  END IF;

  -- The cap row carries the refused denial's tenant, site, entity, action, and request id.
  PERFORM audit_insert_entry(
    p_tenant_id, p_site_id, 'event', p_entity_type, p_entity_id, NULL, p_action, 'denied', v_cap,
    'user', p_actor_id, false, p_request_id, '{}', NULL, NULL
  );
  result := 'cap_row';
  cap := v_cap;
END;
$$;

-- Replaces spec 0006's first version (same signature, owner, and grant): a denial may no longer
-- enter here, so no code path can write an uncapped one. Every attribute is restated, because
-- CREATE OR REPLACE resets any it leaves out (an invoker's rights function would fail every app call).
CREATE OR REPLACE FUNCTION "audit_record_event"(
  p_tenant_id uuid, p_site_id uuid, p_entity_type text, p_entity_id text, p_action text,
  p_outcome "AuditOutcome", p_reason text, p_actor_type "AuditActorType", p_actor_id text,
  p_super_admin boolean, p_request_id text
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_outcome = 'denied' THEN
    RAISE EXCEPTION 'audit_record_event: a denial is recorded through audit_record_denial'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN audit_insert_entry(
    p_tenant_id, p_site_id, 'event', p_entity_type, p_entity_id, NULL, p_action, p_outcome, p_reason,
    p_actor_type, p_actor_id, p_super_admin, p_request_id, '{}', NULL, NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION "audit_record_denial" FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "audit_record_denial" TO site_saathi_app;
