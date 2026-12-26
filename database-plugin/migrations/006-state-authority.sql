-- DB02 v6 only; typed state, versioned cache and derived indexes. 001–005 remain byte-identical.
-- Versioned scheduler guard; the safe v5 permit RPC remains compatible with v6.
CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_scheduler_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(
  SELECT 1 FROM cluster_db_plugin.identity() n
  WHERE n.cluster_id='DB02' AND n.node_id='DB02-01' AND n.instance_id=p_instance AND n.schema_version=6
 ) THEN RAISE EXCEPTION 'SCHEDULER_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;

-- State receipt reconciliation needs capacity even when every ordinary DB02
-- data slot is quarantined. Reuse the existing authoritative pool and reserve
-- exactly one slot inside, never beyond, its hard cap. Cache/index share work.

CREATE OR REPLACE FUNCTION cluster_db_plugin.acquire_permit_v5(
  p_instance uuid, p_pool text, p_owner uuid, p_tenant uuid, p_operation_id uuid,
  p_operation_name text, p_units integer, p_ttl_ms integer, p_effective_limit integer
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  pool cluster_db_plugin.permit_pools%ROWTYPE;
  pol cluster_db_plugin.tenant_operation_policies%ROWTYPE;
  t timestamptz;
  in_use integer;
  work_in_use integer;
  recon_in_use integer;
  class_name text;
  reserve_cap integer;
  tenant_in_use integer;
  effective_cap integer;
  nearest_ts timestamptz;
  retry_after integer;
  new_token bigint;
  new_id uuid;
  new_until timestamptz;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_pool IS NULL OR p_owner IS NULL OR p_units IS NULL OR p_units <= 0
    OR p_ttl_ms IS NULL OR p_ttl_ms <= 0
    OR (p_effective_limit IS NOT NULL AND p_effective_limit <= 0)
    OR (p_operation_name IS NOT NULL AND p_operation_name !~ '^[a-z][a-z0-9._-]{0,63}$')
  THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;

  SELECT * INTO pool FROM cluster_db_plugin.permit_pools WHERE pool_id = p_pool FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PERMIT_POOL_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF p_units > pool.max_batch_units OR p_ttl_ms > pool.max_lease_ms THEN
    RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001';
  END IF;

  reserve_cap := CASE WHEN pool.target_cluster='DB01' OR (pool.target_cluster='DB02' AND pool.pool_id='db02.state') THEN 1 ELSE 0 END;
  class_name := CASE WHEN p_operation_name IN ('resource.operation','state.lookup') THEN 'reconciliation' ELSE 'work' END;
  IF class_name='reconciliation' AND
      (reserve_cap=0 OR p_units<>1 OR p_tenant IS NULL OR p_operation_id IS NOT NULL
       OR (p_operation_name='resource.operation' AND pool.target_cluster<>'DB01')
       OR (p_operation_name='state.lookup' AND (pool.target_cluster<>'DB02' OR pool.pool_id<>'db02.state')))
  THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;

  t := clock_timestamp();
  -- Lease expiry alone never frees capacity: transition ACTIVE -> QUARANTINED first.
  UPDATE cluster_db_plugin.permit_grants
  SET status = 'QUARANTINED',
      quarantine_until = lease_until + pool.quarantine_ms * interval '1 millisecond',
      outcome = coalesce(outcome, 'lease_expired_quarantined')
  WHERE pool_id = p_pool AND status = 'ACTIVE' AND lease_until <= t;

  -- quarantine_until is an operator alert threshold only, NEVER a release bound.
  -- With Neon HTTP neither server execution termination nor rollback can be
  -- established by client abort alone. No timer releases quarantined units.

  IF NOT pool.enabled THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'POOL_DISABLED', 'retryAfterMs', NULL);
  END IF;

  IF p_operation_id IS NOT NULL AND EXISTS(
    SELECT 1 FROM cluster_db_plugin.permit_grants
    WHERE pool_id = p_pool AND operation_id = p_operation_id AND status IN ('ACTIVE','QUARANTINED')
  ) THEN
    RAISE EXCEPTION 'OPERATION_IN_FLIGHT_OR_QUARANTINED' USING ERRCODE='P0001';
  END IF;

  IF p_tenant IS NOT NULL AND p_operation_name IS NOT NULL THEN
    SELECT * INTO pol FROM cluster_db_plugin.tenant_operation_policies
    WHERE tenant_id = p_tenant AND operation_name = p_operation_name;
    IF FOUND THEN
      IF NOT pol.enabled THEN
        RAISE EXCEPTION 'TENANT_POLICY_DISABLED' USING ERRCODE='P0001';
      END IF;
      IF pol.max_batch_size IS NOT NULL AND p_units > pol.max_batch_size THEN
        RAISE EXCEPTION 'TENANT_BATCH_LIMIT' USING ERRCODE='P0001';
      END IF;
      IF pol.max_concurrency IS NOT NULL THEN
        SELECT coalesce(sum(units), 0)::integer INTO tenant_in_use
        FROM cluster_db_plugin.permit_grants
        WHERE pool_id = p_pool AND tenant_id = p_tenant AND permit_class=class_name
          AND status IN ('ACTIVE','QUARANTINED');
        IF tenant_in_use + p_units > pol.max_concurrency THEN
          RAISE EXCEPTION 'TENANT_CONCURRENCY_EXCEEDED' USING ERRCODE='P0001';
        END IF;
      END IF;
    END IF;
  END IF;

  effective_cap := CASE WHEN class_name='reconciliation' THEN reserve_cap
    ELSE LEAST(GREATEST(0,pool.hard_cap-reserve_cap), pool.soft_limit, COALESCE(p_effective_limit, pool.hard_cap)) END;
  SELECT coalesce(sum(units), 0)::integer,
         coalesce(sum(units) FILTER (WHERE permit_class='work'),0)::integer,
         coalesce(sum(units) FILTER (WHERE permit_class='reconciliation'),0)::integer,
         min(lease_until) FILTER (WHERE status='ACTIVE' AND lease_until>t)
  INTO in_use, work_in_use, recon_in_use, nearest_ts
  FROM cluster_db_plugin.permit_grants
  WHERE pool_id = p_pool AND status IN ('ACTIVE','QUARANTINED');

  IF in_use + p_units > pool.hard_cap OR
    (CASE WHEN class_name='reconciliation' THEN recon_in_use ELSE work_in_use END) + p_units > effective_cap
  THEN
    retry_after := CASE
      WHEN nearest_ts IS NULL THEN pool.quarantine_ms
      ELSE GREATEST(1, LEAST(pool.max_lease_ms,
        ceil(extract(epoch from (nearest_ts - t)) * 1000)::integer))
    END;
    RETURN jsonb_build_object(
      'granted', false, 'reason', 'POOL_EXHAUSTED',
      'inUse', in_use, 'effectiveCap', effective_cap, 'hardCap', pool.hard_cap,
      'permitClass', class_name, 'reconciliationReserve', reserve_cap,
      'retryAfterMs', retry_after
    );
  END IF;

  new_token := pool.next_token + 1;
  new_id := gen_random_uuid();
  new_until := t + p_ttl_ms * interval '1 millisecond';
  UPDATE cluster_db_plugin.permit_pools SET next_token = new_token, updated_at = t WHERE pool_id = p_pool;
  INSERT INTO cluster_db_plugin.permit_grants(
    permit_id, pool_id, tenant_id, operation_id, owner_id, units, token, permit_class, operation_name,
    status, acquired_at, lease_until
  ) VALUES (
    new_id, p_pool, p_tenant, p_operation_id, p_owner, p_units, new_token, class_name, p_operation_name,
    'ACTIVE', t, new_until
  );
  RETURN jsonb_build_object(
    'granted', true, 'permitId', new_id, 'poolId', p_pool,
    'token', new_token::text, 'units', p_units,
    'leaseUntil', new_until, 'inUse', in_use + p_units,
    'effectiveCap', effective_cap, 'hardCap', pool.hard_cap,
    'permitClass', class_name, 'reconciliationReserve', reserve_cap
  );
END $$;


CREATE OR REPLACE FUNCTION cluster_db_plugin.permit_pool_status(
  p_instance uuid, p_pool text
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  pool cluster_db_plugin.permit_pools%ROWTYPE;
  t timestamptz;
  bucket bigint;
  active_units integer;
  quarantined_units integer;
  overdue_units integer;
  recon_units integer;
  reserve_cap integer;
  retry_used integer;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  SELECT * INTO pool FROM cluster_db_plugin.permit_pools WHERE pool_id = p_pool;
  IF NOT FOUND THEN RAISE EXCEPTION 'PERMIT_POOL_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  t := clock_timestamp();
  bucket := floor(extract(epoch from t) * 1000)::bigint / pool.retry_window_ms;
  reserve_cap := CASE WHEN pool.target_cluster='DB01' OR (pool.target_cluster='DB02' AND pool.pool_id='db02.state') THEN 1 ELSE 0 END;
  SELECT coalesce(sum(units) FILTER (WHERE status = 'ACTIVE' AND lease_until > t), 0)::integer,
         coalesce(sum(units) FILTER (WHERE status = 'QUARANTINED' OR (status = 'ACTIVE' AND lease_until <= t)), 0)::integer,
         coalesce(sum(units) FILTER (WHERE (status='QUARANTINED' AND quarantine_until<=t)
             OR (status='ACTIVE' AND lease_until + pool.quarantine_ms * interval '1 millisecond'<=t)),0)::integer,
         coalesce(sum(units) FILTER (WHERE permit_class='reconciliation'),0)::integer
  INTO active_units, quarantined_units, overdue_units, recon_units
  FROM cluster_db_plugin.permit_grants
  WHERE pool_id = p_pool AND status IN ('ACTIVE','QUARANTINED');
  SELECT coalesce(used, 0)::integer INTO retry_used
  FROM cluster_db_plugin.permit_retry_windows WHERE pool_id = p_pool AND bucket_id = bucket;
  RETURN jsonb_build_object(
    'poolId', pool.pool_id, 'targetCluster', pool.target_cluster,
    'hardCap', pool.hard_cap, 'softLimit', pool.soft_limit,
    'activeUnits', active_units, 'quarantinedUnits', quarantined_units,
    'overdueQuarantinedUnits', overdue_units, 'reconciliationRequired', quarantined_units>0,
    'reconciliationReserve', reserve_cap, 'reconciliationInUse', recon_units,
    'ordinaryHardCap', GREATEST(0,pool.hard_cap-reserve_cap),
    'retryUsed', coalesce(retry_used, 0), 'retryLimit', pool.retry_budget_max,
    'enabled', pool.enabled
  );
END $$;


-- S0.5 PRD09/10: DB02 typed authority state; no raw credentials or session tokens.
CREATE TABLE cluster_db_plugin.authority_state (
 tenant_id uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('session','credential','task')),
 state_id uuid NOT NULL, subject_id uuid NOT NULL, credential_ref uuid,
 status text NOT NULL CHECK(status IN ('active','revoked','pending','running','succeeded','failed','cancelled')),
 version bigint NOT NULL CHECK(version>0),
 expires_at timestamptz NOT NULL, security_deadline timestamptz NOT NULL,
 changed_at timestamptz NOT NULL, PRIMARY KEY(tenant_id,kind,state_id),
 CHECK(expires_at<=security_deadline),
 CHECK((kind='task' AND credential_ref IS NULL AND status IN ('pending','running','succeeded','failed','cancelled')) OR
 (kind='session' AND credential_ref IS NULL AND status IN ('active','revoked')) OR
 (kind='credential' AND credential_ref IS NOT NULL AND status IN ('active','revoked')))
);
CREATE TABLE cluster_db_plugin.state_operation_ledger (
 tenant_id uuid NOT NULL, operation_id uuid NOT NULL,
 payload_hash text NOT NULL CHECK(payload_hash ~ '^[0-9a-f]{64}$'),
 receipt jsonb NOT NULL, PRIMARY KEY(tenant_id,operation_id)
);
CREATE TABLE cluster_db_plugin.state_outbox (
 sequence_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 tenant_id uuid NOT NULL, operation_id uuid NOT NULL, event_id uuid NOT NULL UNIQUE,
 kind text NOT NULL CHECK(kind IN ('session','credential','task')), state_id uuid NOT NULL,
 version bigint NOT NULL CHECK(version>0), authority_epoch bigint NOT NULL CHECK(authority_epoch>0),
 action text NOT NULL CHECK(action IN ('create','renew','revoke','transition')),
 created_at timestamptz NOT NULL,
 UNIQUE(tenant_id,operation_id), UNIQUE(tenant_id,kind,state_id,version),
 FOREIGN KEY(tenant_id,operation_id) REFERENCES cluster_db_plugin.state_operation_ledger(tenant_id,operation_id)
);
CREATE INDEX state_outbox_tenant_cursor ON cluster_db_plugin.state_outbox(tenant_id,sequence_id);
-- The permit pool must be explicitly registered by the deployment owner. This
-- helper is not a separate RPC. Check and hold the grant until state SQL ends.
CREATE FUNCTION cluster_db_plugin.assert_state_permit(p_instance uuid,p_tenant uuid,p_permit uuid,p_permit_owner uuid,p_permit_token bigint,p_name text,p_operation uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF p_tenant IS NULL OR NOT EXISTS (
   SELECT 1 FROM cluster_db_plugin.permit_grants g JOIN cluster_db_plugin.permit_pools pool ON pool.pool_id=g.pool_id
   WHERE g.pool_id='db02.state' AND pool.target_cluster='DB02' AND g.tenant_id=p_tenant
   AND g.permit_id=p_permit AND g.owner_id=p_permit_owner AND g.token=p_permit_token
   AND g.status='ACTIVE' AND g.lease_until>clock_timestamp() AND g.units=1
   AND g.operation_name=p_name AND g.operation_id IS NOT DISTINCT FROM p_operation FOR SHARE OF g
 ) THEN RAISE EXCEPTION 'STATE_PERMIT_REJECTED' USING ERRCODE='P0001'; END IF;
END $$;
CREATE FUNCTION cluster_db_plugin.assert_state_read(p_tenant uuid,p_epoch bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_epoch IS NULL OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.partition_authority
 WHERE namespace='database.state' AND partition_key=p_tenant::text
 AND epoch=p_epoch AND enabled FOR SHARE)
 THEN RAISE EXCEPTION 'FENCE_REJECTED' USING ERRCODE='P0001'; END IF;
END $$;
CREATE FUNCTION cluster_db_plugin.state_json(a cluster_db_plugin.authority_state,t timestamptz)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('kind',a.kind,'stateId',a.state_id,'subjectId',a.subject_id,
 'credentialRef',a.credential_ref,'version',a.version::text,'status',a.status,
 'expiresAt',a.expires_at,'securityDeadline',a.security_deadline,'changedAt',a.changed_at,
 'authoritativeAt',t,'expired',a.expires_at<=t,
 'usable',a.status='active' AND a.expires_at>t)
$$;
CREATE FUNCTION cluster_db_plugin.state_read(p_instance uuid,p_tenant uuid,p_epoch bigint,p_kind text,p_state uuid,p_permit uuid,p_permit_owner uuid,p_permit_token bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a cluster_db_plugin.authority_state%ROWTYPE;
BEGIN
 PERFORM cluster_db_plugin.assert_state_permit(p_instance,p_tenant,p_permit,p_permit_owner,p_permit_token,'state.read',NULL);
 PERFORM cluster_db_plugin.assert_state_read(p_tenant,p_epoch);
 PERFORM cluster_db_plugin.assert_state_permit(p_instance,p_tenant,p_permit,p_permit_owner,p_permit_token,'state.read',NULL);
 IF p_kind IS NULL OR p_kind NOT IN ('session','credential','task') OR p_state IS NULL
 THEN RAISE EXCEPTION 'STATE_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 SELECT * INTO a FROM cluster_db_plugin.authority_state WHERE tenant_id=p_tenant AND kind=p_kind AND state_id=p_state;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN cluster_db_plugin.state_json(a,clock_timestamp());
END $$;
CREATE FUNCTION cluster_db_plugin.state_mutate(
 p_instance uuid,p_tenant uuid,p_epoch bigint,p_owner uuid,p_token bigint,p_operation uuid,
 p_kind text,p_state uuid,p_action text,p_expected bigint,p_subject uuid,p_ref uuid,p_status text,
 p_expires timestamptz,p_security timestamptz,p_permit uuid,p_permit_owner uuid,p_permit_token bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a cluster_db_plugin.authority_state%ROWTYPE; old cluster_db_plugin.state_operation_ledger%ROWTYPE;
 h text; t timestamptz; event uuid; result jsonb;
BEGIN
 PERFORM cluster_db_plugin.assert_state_permit(p_instance,p_tenant,p_permit,p_permit_owner,p_permit_token,'state.mutate',p_operation);
 PERFORM cluster_db_plugin.assert_fence('database.state',p_tenant::text,p_epoch,p_owner,p_token);
 PERFORM cluster_db_plugin.assert_state_permit(p_instance,p_tenant,p_permit,p_permit_owner,p_permit_token,'state.mutate',p_operation);
 IF p_operation IS NULL OR p_kind IS NULL OR p_kind NOT IN ('session','credential','task') OR p_state IS NULL
 OR p_action IS NULL OR p_action NOT IN ('create','renew','revoke','transition')
 OR (p_action='create' AND p_expected IS NOT NULL)
 OR (p_action<>'create' AND (p_expected IS NULL OR p_expected<=0))
 OR (p_action<>'create' AND (p_subject IS NOT NULL OR p_ref IS NOT NULL OR p_security IS NOT NULL))
 OR (p_action IN ('revoke','transition') AND p_expires IS NOT NULL)
 OR (p_action<>'transition' AND p_status IS NOT NULL)
 OR (p_action='transition' AND (p_status IS NULL OR p_status NOT IN ('running','succeeded','failed','cancelled')))
 OR (p_action='create' AND (p_subject IS NULL OR (p_kind='credential')<>(p_ref IS NOT NULL)
 OR p_expires IS NULL OR p_security IS NULL OR NOT isfinite(p_expires) OR NOT isfinite(p_security)))
 OR (p_action='renew' AND (p_expires IS NULL OR NOT isfinite(p_expires)))
 THEN RAISE EXCEPTION 'STATE_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 h:=encode(sha256(convert_to(jsonb_build_array(p_kind,p_state,p_action,p_expected,p_subject,p_ref,p_status,extract(epoch from p_expires),extract(epoch from p_security))::text,'UTF8')),'hex');
 SELECT * INTO old FROM cluster_db_plugin.state_operation_ledger WHERE tenant_id=p_tenant AND operation_id=p_operation;
 IF FOUND THEN
   IF old.payload_hash<>h THEN RAISE EXCEPTION 'STATE_OPERATION_CONFLICT' USING ERRCODE='P0001'; END IF;
   RETURN old.receipt;
 END IF;
 t:=clock_timestamp();
 SELECT * INTO a FROM cluster_db_plugin.authority_state WHERE tenant_id=p_tenant AND kind=p_kind AND state_id=p_state FOR UPDATE;
 IF p_action='create' THEN
  IF FOUND THEN RAISE EXCEPTION 'STATE_VERSION_CONFLICT' USING ERRCODE='P0001'; END IF;
  IF p_expires<=t OR p_expires>p_security THEN RAISE EXCEPTION 'STATE_SECURITY_DEADLINE' USING ERRCODE='P0001'; END IF;
  INSERT INTO cluster_db_plugin.authority_state VALUES(p_tenant,p_kind,p_state,p_subject,p_ref,
   CASE WHEN p_kind='task' THEN 'pending' ELSE 'active' END,1,p_expires,p_security,t) RETURNING * INTO a;
 ELSE
  IF NOT FOUND OR a.version<>p_expected THEN RAISE EXCEPTION 'STATE_VERSION_CONFLICT' USING ERRCODE='P0001'; END IF;
  IF p_action='renew' THEN
   IF p_kind='task' OR a.status<>'active' OR a.expires_at<=t OR p_expires<=t OR p_expires>a.security_deadline
   THEN RAISE EXCEPTION 'STATE_SECURITY_DEADLINE' USING ERRCODE='P0001'; END IF;
   UPDATE cluster_db_plugin.authority_state SET expires_at=p_expires,version=version+1,changed_at=t
   WHERE tenant_id=p_tenant AND kind=p_kind AND state_id=p_state RETURNING * INTO a;
  ELSIF p_action='revoke' THEN
   IF p_kind='task' OR a.status<>'active' THEN RAISE EXCEPTION 'STATE_TRANSITION_REJECTED' USING ERRCODE='P0001'; END IF;
   UPDATE cluster_db_plugin.authority_state SET status='revoked',version=version+1,changed_at=t
   WHERE tenant_id=p_tenant AND kind=p_kind AND state_id=p_state RETURNING * INTO a;
  ELSE
   IF p_kind<>'task' OR NOT ((a.status='pending' AND p_status IN ('running','cancelled')) OR
     (a.status='running' AND p_status IN ('succeeded','failed','cancelled')))
     OR (a.expires_at<=t AND p_status NOT IN ('failed','cancelled'))
   THEN RAISE EXCEPTION 'STATE_TRANSITION_REJECTED' USING ERRCODE='P0001'; END IF;
   UPDATE cluster_db_plugin.authority_state SET status=p_status,version=version+1,changed_at=t
   WHERE tenant_id=p_tenant AND kind=p_kind AND state_id=p_state RETURNING * INTO a;
  END IF;
 END IF;
 event:=gen_random_uuid();
 -- Receipt is historical commit identity only, never a reusable session grant.
 result:=jsonb_build_object('operationId',p_operation,'eventId',event,'kind',a.kind,'stateId',a.state_id,'version',a.version::text);
 INSERT INTO cluster_db_plugin.state_operation_ledger VALUES(p_tenant,p_operation,h,result);
 INSERT INTO cluster_db_plugin.state_outbox(tenant_id,operation_id,event_id,kind,state_id,version,authority_epoch,action,created_at)
 VALUES(p_tenant,p_operation,event,a.kind,a.state_id,a.version,p_epoch,p_action,t);
 RETURN result;
END $$;
CREATE FUNCTION cluster_db_plugin.state_operation(p_instance uuid,p_tenant uuid,p_epoch bigint,p_operation uuid,p_permit uuid,p_permit_owner uuid,p_permit_token bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 PERFORM cluster_db_plugin.assert_state_permit(p_instance,p_tenant,p_permit,p_permit_owner,p_permit_token,'state.lookup',NULL);
 PERFORM cluster_db_plugin.assert_state_read(p_tenant,p_epoch);
 PERFORM cluster_db_plugin.assert_state_permit(p_instance,p_tenant,p_permit,p_permit_owner,p_permit_token,'state.lookup',NULL);
 SELECT receipt INTO result FROM cluster_db_plugin.state_operation_ledger WHERE tenant_id=p_tenant AND operation_id=p_operation;
 RETURN result;
END $$;
CREATE FUNCTION cluster_db_plugin.state_outbox_list(p_instance uuid,p_tenant uuid,p_epoch bigint,p_after bigint,p_limit integer,p_permit uuid,p_permit_owner uuid,p_permit_token bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 PERFORM cluster_db_plugin.assert_state_permit(p_instance,p_tenant,p_permit,p_permit_owner,p_permit_token,'state.outbox',NULL);
 PERFORM cluster_db_plugin.assert_state_read(p_tenant,p_epoch);
 PERFORM cluster_db_plugin.assert_state_permit(p_instance,p_tenant,p_permit,p_permit_owner,p_permit_token,'state.outbox',NULL);
 IF p_after IS NULL OR p_after<0 OR p_limit IS NULL OR p_limit<1 OR p_limit>1000
 THEN RAISE EXCEPTION 'STATE_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('sequence',r.sequence_id::text,'eventId',r.event_id,'operationId',r.operation_id,
 'kind',r.kind,'stateId',r.state_id,'version',r.version::text,'authorityEpoch',r.authority_epoch::text,'action',r.action,'createdAt',r.created_at)
 ORDER BY r.sequence_id),'[]'::jsonb) INTO result FROM
 (SELECT * FROM cluster_db_plugin.state_outbox WHERE tenant_id=p_tenant AND sequence_id>p_after ORDER BY sequence_id LIMIT p_limit) r;
 RETURN result;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA cluster_db_plugin FROM PUBLIC;

-- Shared derived cache only: not an authority for resource data or authorization.
CREATE TABLE cluster_db_plugin.derived_cache_v6 (
  tenant_id uuid NOT NULL,
  cache_key text NOT NULL CHECK(cache_key ~ '^[a-f0-9]{64}$'),
  revision bigint NOT NULL CHECK(revision>=0),
  value jsonb CHECK(octet_length(value::text)<=65536),
  expires_at timestamptz,
  lease_token uuid,
  lease_until timestamptz,
  touched_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(tenant_id,cache_key)
);
CREATE INDEX derived_cache_expiry_v6 ON cluster_db_plugin.derived_cache_v6(touched_at);
CREATE FUNCTION cluster_db_plugin.cache_claim_v6(p_instance uuid,p_tenant uuid,p_key text,p_rev bigint,p_lease_ms integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r cluster_db_plugin.derived_cache_v6%ROWTYPE; t timestamptz; token uuid;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF p_tenant IS NULL OR p_key IS NULL OR p_key !~ '^[a-f0-9]{64}$' OR p_rev IS NULL OR p_rev<0 OR
 p_lease_ms IS NULL OR p_lease_ms NOT BETWEEN 100 AND 10000 THEN RAISE EXCEPTION 'CACHE_INVALID'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||p_key,661));
 SELECT * INTO r FROM cluster_db_plugin.derived_cache_v6 WHERE tenant_id=p_tenant AND cache_key=p_key FOR UPDATE;
 t:=clock_timestamp();
 IF NOT FOUND THEN
   PERFORM pg_advisory_xact_lock(661,6);
   IF (SELECT count(*) FROM cluster_db_plugin.derived_cache_v6)>=2048 THEN
     DELETE FROM cluster_db_plugin.derived_cache_v6 c WHERE (tenant_id,cache_key) IN
     (SELECT tenant_id,cache_key FROM cluster_db_plugin.derived_cache_v6
      WHERE (lease_until IS NULL OR lease_until<=t) AND (expires_at IS NULL OR expires_at<=t)
      ORDER BY touched_at LIMIT 32 FOR UPDATE SKIP LOCKED);
   END IF;
   IF (SELECT count(*) FROM cluster_db_plugin.derived_cache_v6)>=2048 THEN RETURN jsonb_build_object('status','capacity'); END IF;
   INSERT INTO cluster_db_plugin.derived_cache_v6(tenant_id,cache_key,revision) VALUES(p_tenant,p_key,p_rev) RETURNING * INTO r;
 END IF;
 IF r.revision>p_rev THEN RETURN jsonb_build_object('status','stale'); END IF;
 IF r.revision=p_rev AND r.value IS NOT NULL AND r.expires_at>t THEN
   RETURN jsonb_build_object('status','hit','revision',r.revision::text,'value',r.value,'ttlMs',floor(extract(epoch from (r.expires_at-t))*1000));
 END IF;
 IF r.revision=p_rev AND r.lease_until>t THEN RETURN jsonb_build_object('status','busy'); END IF;
 token:=gen_random_uuid();
 UPDATE cluster_db_plugin.derived_cache_v6 SET revision=p_rev,value=NULL,expires_at=NULL,lease_token=token,
 lease_until=t+p_lease_ms*interval '1 millisecond',touched_at=t WHERE tenant_id=p_tenant AND cache_key=p_key;
 RETURN jsonb_build_object('status','claimed','token',token);
END $$;
CREATE FUNCTION cluster_db_plugin.cache_publish_v6(p_instance uuid,p_tenant uuid,p_key text,p_rev bigint,p_token uuid,p_value jsonb,p_ttl_ms integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF p_value IS NULL OR octet_length(p_value::text)>65536 OR p_ttl_ms IS NULL OR p_ttl_ms NOT BETWEEN 100 AND 30000 THEN RAISE EXCEPTION 'CACHE_INVALID'; END IF;
 UPDATE cluster_db_plugin.derived_cache_v6 SET value=p_value,expires_at=clock_timestamp()+p_ttl_ms*interval '1 millisecond',
 lease_token=NULL,lease_until=NULL,touched_at=clock_timestamp()
 WHERE tenant_id=p_tenant AND cache_key=p_key AND revision=p_rev AND lease_token=p_token AND lease_until>clock_timestamp();
 RETURN FOUND;
END $$;
CREATE FUNCTION cluster_db_plugin.cache_invalidate_v6(p_instance uuid,p_tenant uuid,p_key text,p_rev bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF p_tenant IS NULL OR p_key IS NULL OR p_key !~ '^[a-f0-9]{64}$' OR p_rev IS NULL OR p_rev<0 THEN RAISE EXCEPTION 'CACHE_INVALID'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||p_key,661));
 UPDATE cluster_db_plugin.derived_cache_v6 SET revision=p_rev,value=NULL,expires_at=NULL,lease_token=NULL,lease_until=NULL,touched_at=clock_timestamp()
 WHERE tenant_id=p_tenant AND cache_key=p_key AND revision<p_rev;
 RETURN FOUND;
END $$;
REVOKE ALL ON cluster_db_plugin.derived_cache_v6 FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_db_plugin.cache_claim_v6(uuid,uuid,text,bigint,integer),cluster_db_plugin.cache_publish_v6(uuid,uuid,text,bigint,uuid,jsonb,integer),cluster_db_plugin.cache_invalidate_v6(uuid,uuid,text,bigint) FROM PUBLIC;

-- DB02 private mapping and derived indexes. These hints NEVER authorize routing/writes.
-- Mapping initialization is owner-only; no cutover, relocation or arbitrary target.
CREATE TABLE cluster_db_plugin.namespace_index (
 namespace text PRIMARY KEY CHECK(namespace ~ '^[a-z][a-z0-9._-]{0,127}$'),
 cluster_id text NOT NULL REFERENCES cluster_db_plugin.registry_nodes(cluster_id) CHECK(cluster_id IN ('DB01','DB02')),
 version bigint NOT NULL DEFAULT 1 CHECK(version=1)
);
CREATE TABLE cluster_db_plugin.shard_index (
 namespace text NOT NULL REFERENCES cluster_db_plugin.namespace_index(namespace),
 shard_key text NOT NULL CHECK(length(shard_key) BETWEEN 1 AND 256),
 version bigint NOT NULL DEFAULT 1 CHECK(version=1),
 PRIMARY KEY(namespace,shard_key)
);
CREATE FUNCTION cluster_db_plugin.index_mapping(p_instance uuid,p_namespace text,p_shard text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF p_namespace IS NULL OR p_namespace !~ '^[a-z][a-z0-9._-]{0,127}$'
 OR (p_shard IS NOT NULL AND length(p_shard) NOT BETWEEN 1 AND 256)
 THEN RAISE EXCEPTION 'INDEX_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 SELECT jsonb_build_object('authoritative',false,'namespace',n.namespace,'shard',s.shard_key,
   'node',r.node_id,'version',n.version::text)
 INTO result FROM cluster_db_plugin.namespace_index n
 JOIN cluster_db_plugin.registry_nodes r USING(cluster_id)
 LEFT JOIN cluster_db_plugin.shard_index s ON s.namespace=n.namespace AND s.shard_key=p_shard
 WHERE n.namespace=p_namespace AND (p_shard IS NULL OR s.shard_key IS NOT NULL);
 RETURN result;
END $$;

-- Derived projections only. Source revision is per record, monotonically
-- increasing, including deletion tombstones. Source DB remains authoritative.
CREATE TABLE cluster_db_plugin.index_generation (
 tenant_id uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('resource','state')),
 active bigint NOT NULL DEFAULT 1 CHECK(active>0),
 building bigint CHECK(building>active),
 PRIMARY KEY(tenant_id,kind)
);
CREATE TABLE cluster_db_plugin.index_entries (
 tenant_id uuid NOT NULL, kind text NOT NULL, generation bigint NOT NULL CHECK(generation>0),
 entry_id uuid NOT NULL, source_version bigint NOT NULL CHECK(source_version>0),
 status text NOT NULL CHECK(status ~ '^[a-z][a-z0-9._-]{0,63}$'),
 deleted boolean NOT NULL,
 PRIMARY KEY(tenant_id,kind,generation,entry_id),
 FOREIGN KEY(tenant_id,kind) REFERENCES cluster_db_plugin.index_generation(tenant_id,kind)
);
CREATE INDEX index_entries_live ON cluster_db_plugin.index_entries(tenant_id,kind,generation,entry_id) WHERE NOT deleted;

-- Internal and owner-only; invoked under generation row lock.
CREATE FUNCTION cluster_db_plugin.index_put_internal(p_tenant uuid,p_kind text,p_generation bigint,p_entry uuid,p_version bigint,p_status text,p_deleted boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_tenant IS NULL OR p_kind IS NULL OR p_kind NOT IN ('resource','state') OR p_entry IS NULL
 OR p_version IS NULL OR p_version<=0 OR p_status IS NULL OR p_status !~ '^[a-z][a-z0-9._-]{0,63}$' OR p_deleted IS NULL
 THEN RAISE EXCEPTION 'INDEX_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 IF EXISTS(SELECT 1 FROM cluster_db_plugin.index_entries e WHERE e.tenant_id=p_tenant AND e.kind=p_kind
 AND e.generation=p_generation AND e.entry_id=p_entry AND e.source_version=p_version
 AND (e.status IS DISTINCT FROM p_status OR e.deleted IS DISTINCT FROM p_deleted))
 THEN RAISE EXCEPTION 'INDEX_SOURCE_CONFLICT' USING ERRCODE='P0001'; END IF;
 INSERT INTO cluster_db_plugin.index_entries(tenant_id,kind,generation,entry_id,source_version,status,deleted)
 VALUES(p_tenant,p_kind,p_generation,p_entry,p_version,p_status,p_deleted)
 ON CONFLICT(tenant_id,kind,generation,entry_id) DO UPDATE SET source_version=excluded.source_version,status=excluded.status,deleted=excluded.deleted
 WHERE cluster_db_plugin.index_entries.source_version<excluded.source_version;
END $$;

-- Owner provisions tenant/kind generation explicitly, preventing arbitrary
-- tenants allocating an index via ordinary writes.
CREATE FUNCTION cluster_db_plugin.index_apply(p_instance uuid,p_tenant uuid,p_kind text,p_entry uuid,p_version bigint,p_status text,p_deleted boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g cluster_db_plugin.index_generation%ROWTYPE; latest cluster_db_plugin.index_entries%ROWTYPE;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 SELECT * INTO g FROM cluster_db_plugin.index_generation WHERE tenant_id=p_tenant AND kind=p_kind FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'INDEX_NOT_INITIALIZED' USING ERRCODE='P0001'; END IF;
 -- Active and in-flight rebuild receive the same event in one DB02 transaction.
 PERFORM cluster_db_plugin.index_put_internal(p_tenant,p_kind,g.active,p_entry,p_version,p_status,p_deleted);
 IF g.building IS NOT NULL THEN
  SELECT * INTO STRICT latest FROM cluster_db_plugin.index_entries WHERE tenant_id=p_tenant AND kind=p_kind AND generation=g.active AND entry_id=p_entry;
  PERFORM cluster_db_plugin.index_put_internal(p_tenant,p_kind,g.building,p_entry,latest.source_version,latest.status,latest.deleted);
 END IF;
 RETURN jsonb_build_object('authoritative',false,'generation',g.active::text);
END $$;

-- One page snapshot holds a shared generation lock until return. Cursor must
-- specify generation if used; stale generation rejected after atomic flip.
CREATE FUNCTION cluster_db_plugin.index_page(p_instance uuid,p_tenant uuid,p_kind text,p_generation bigint,p_after uuid,p_limit integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g cluster_db_plugin.index_generation%ROWTYPE; result jsonb; has_more boolean; next_key uuid;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF p_tenant IS NULL OR p_kind IS NULL OR p_kind NOT IN ('resource','state') OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100
 OR (p_after IS NOT NULL AND p_generation IS NULL)
 THEN RAISE EXCEPTION 'INDEX_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 SELECT * INTO g FROM cluster_db_plugin.index_generation WHERE tenant_id=p_tenant AND kind=p_kind FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'INDEX_NOT_INITIALIZED' USING ERRCODE='P0001'; END IF;
 IF p_generation IS NOT NULL AND g.active<>p_generation THEN RAISE EXCEPTION 'INDEX_GENERATION_CONFLICT' USING ERRCODE='P0001'; END IF;
 WITH candidates AS (
 SELECT entry_id,source_version,status FROM cluster_db_plugin.index_entries
 WHERE tenant_id=p_tenant AND kind=p_kind AND generation=g.active AND NOT deleted AND (p_after IS NULL OR entry_id>p_after)
 ORDER BY entry_id LIMIT p_limit+1
 ), page AS (SELECT * FROM candidates ORDER BY entry_id LIMIT p_limit)
 SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('id',entry_id,'sourceVersion',source_version::text,'status',status) ORDER BY entry_id) FROM page),'[]'::jsonb),
 (SELECT count(*)>p_limit FROM candidates), (SELECT entry_id FROM page ORDER BY entry_id DESC LIMIT 1)
 INTO result,has_more,next_key;
 RETURN jsonb_build_object('authoritative',false,'generation',g.active::text,'items',result,'next',CASE WHEN has_more THEN next_key ELSE NULL END);
END $$;

-- Owner initiates a rebuild, then scans the source with its consistent
-- snapshot boundary (including tombstones), stages pages and certifies
-- full scan externally before activating. The DB cannot attest cross-DB
-- completeness. Rebuild must never be treated as source authority.
CREATE FUNCTION cluster_db_plugin.index_begin_rebuild(p_instance uuid,p_tenant uuid,p_kind text,p_expected bigint)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE next_generation bigint;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 UPDATE cluster_db_plugin.index_generation SET building=active+1
 WHERE tenant_id=p_tenant AND kind=p_kind AND active=p_expected AND building IS NULL
 RETURNING building INTO next_generation;
 IF NOT FOUND THEN RAISE EXCEPTION 'INDEX_GENERATION_CONFLICT' USING ERRCODE='P0001'; END IF;
 RETURN next_generation;
END $$;
CREATE FUNCTION cluster_db_plugin.index_stage(p_instance uuid,p_tenant uuid,p_kind text,p_generation bigint,p_entry uuid,p_version bigint,p_status text,p_deleted boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g cluster_db_plugin.index_generation%ROWTYPE;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 SELECT * INTO g FROM cluster_db_plugin.index_generation WHERE tenant_id=p_tenant AND kind=p_kind FOR UPDATE;
 IF NOT FOUND OR g.building IS NULL OR g.building IS DISTINCT FROM p_generation
 THEN RAISE EXCEPTION 'INDEX_GENERATION_CONFLICT' USING ERRCODE='P0001'; END IF;
 PERFORM cluster_db_plugin.index_put_internal(p_tenant,p_kind,p_generation,p_entry,p_version,p_status,p_deleted);
END $$;
CREATE FUNCTION cluster_db_plugin.index_activate(p_instance uuid,p_tenant uuid,p_kind text,p_expected bigint,p_building bigint)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 UPDATE cluster_db_plugin.index_generation SET active=building,building=NULL
 WHERE tenant_id=p_tenant AND kind=p_kind AND active=p_expected AND building=p_building AND building IS NOT NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'INDEX_GENERATION_CONFLICT' USING ERRCODE='P0001'; END IF;
 RETURN p_building;
END $$;
-- Owner-only bounded cleanup of inactive generations. Never removes active or staged rows.
CREATE FUNCTION cluster_db_plugin.index_prune(p_instance uuid,p_tenant uuid,p_kind text,p_limit integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g cluster_db_plugin.index_generation%ROWTYPE; removed integer;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'INDEX_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 SELECT * INTO g FROM cluster_db_plugin.index_generation WHERE tenant_id=p_tenant AND kind=p_kind FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'INDEX_NOT_INITIALIZED' USING ERRCODE='P0001'; END IF;
 WITH old AS (SELECT generation,entry_id FROM cluster_db_plugin.index_entries WHERE tenant_id=p_tenant AND kind=p_kind AND generation<g.active ORDER BY generation,entry_id LIMIT p_limit)
 DELETE FROM cluster_db_plugin.index_entries e USING old WHERE e.tenant_id=p_tenant AND e.kind=p_kind AND e.generation=old.generation AND e.entry_id=old.entry_id;
 GET DIAGNOSTICS removed=ROW_COUNT;
 RETURN removed;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cluster_db_plugin FROM PUBLIC;

-- Least privilege: migration runner grants exact runtime RPC signatures.
REVOKE ALL ON ALL TABLES IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA cluster_db_plugin FROM PUBLIC;
