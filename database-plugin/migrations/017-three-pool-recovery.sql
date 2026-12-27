-- DB02 v17: separate logical lanes, fenced server execution and bounded recovery.

CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_scheduler_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.identity() n
  WHERE n.cluster_id='DB02' AND n.node_id='DB02-01' AND n.instance_id=p_instance AND n.schema_version=17)
 THEN RAISE EXCEPTION 'SCHEDULER_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;

ALTER TABLE cluster_db_plugin.permit_grants
 ADD COLUMN fenced_execution boolean NOT NULL DEFAULT false,
 ADD COLUMN realtime_eligible boolean NOT NULL DEFAULT false,
 ADD COLUMN lane text CHECK(lane IN ('static','dynamic','reconciliation')),
 ADD COLUMN lane_entered_at timestamptz;
CREATE INDEX permit_three_pool_live ON cluster_db_plugin.permit_grants(pool_id,lane,lane_entered_at,permit_id)
 WHERE status IN ('ACTIVE','QUARANTINED');
-- Legacy grants have no server fence and must retain their existing evidence requirement.
UPDATE cluster_db_plugin.permit_pools SET hard_cap=7,soft_limit=6
 WHERE pool_id='db02.state' AND target_cluster='DB02';

CREATE FUNCTION cluster_db_plugin.permit_fence_key(p_id uuid)
RETURNS bigint LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT hashtextextended('cluster-db02-execution:'||p_id::text,0)
$$;

-- Called only while holding the pool lock. A pending grant is fenced before
-- testing its execution lock. A late HTTP request can never start once fenced.
-- Legacy/remote grants are NOT automatically released.
CREATE FUNCTION cluster_db_plugin.sweep_three_pool_locked(p_limit integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g record; n integer:=0;
BEGIN
 FOR g IN SELECT permit_id FROM cluster_db_plugin.permit_grants
  WHERE pool_id='db02.state' AND fenced_execution
   AND (status='QUARANTINED' OR (status='ACTIVE' AND lease_until<=clock_timestamp()))
  ORDER BY acquired_at,permit_id LIMIT p_limit FOR UPDATE SKIP LOCKED
 LOOP
  UPDATE cluster_db_plugin.permit_grants SET status='QUARANTINED',
   quarantine_until=coalesce(quarantine_until,clock_timestamp()),outcome=coalesce(outcome,'lease_expired_quarantined')
   WHERE permit_id=g.permit_id AND status='ACTIVE';
  IF pg_try_advisory_xact_lock(cluster_db_plugin.permit_fence_key(g.permit_id)) THEN
   UPDATE cluster_db_plugin.permit_grants SET status='RELEASED',released_at=clock_timestamp(),outcome='confirmed_aborted'
    WHERE permit_id=g.permit_id;
   n:=n+1;
  END IF;
 END LOOP;
 RETURN n;
END $$;
CREATE FUNCTION cluster_db_plugin.sweep_three_pool(p_instance uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE n integer;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 PERFORM 1 FROM cluster_db_plugin.permit_pools WHERE pool_id='db02.state' FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('released',0); END IF;
 n:=cluster_db_plugin.sweep_three_pool_locked(32);
 RETURN jsonb_build_object('released',n);
END $$;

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
  IF p_pool='db02.state' THEN RAISE EXCEPTION 'SCHEDULER_UPGRADE_REQUIRED' USING ERRCODE='P0001'; END IF;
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


-- Stable internal classifications, not a browser-supplied privilege.
CREATE FUNCTION cluster_db_plugin.three_pool_realtime(p_name text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT p_name IN ('parameter.read','parameter.write','chat.submit','chat.cancel','chat.read','chat.events.read','chat.usage','chat.metrics.list','state.read','index.page','index.mapping')
$$;

CREATE FUNCTION cluster_db_plugin.acquire_permit_v17(
 p_instance uuid,p_pool text,p_owner uuid,p_tenant uuid,p_operation_id uuid,
 p_operation_name text,p_units integer,p_ttl_ms integer,p_effective_limit integer,p_realtime boolean DEFAULT false
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE pool cluster_db_plugin.permit_pools%ROWTYPE; pol cluster_db_plugin.tenant_operation_policies%ROWTYPE;
 t timestamptz; lane_name text; pref text; class_name text; victim uuid; tok bigint; pid uuid; until_at timestamptz;
 physical integer; lane_units integer; tenant_units integer; lane_cap integer; ordinary integer;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF p_pool IS DISTINCT FROM 'db02.state' THEN
  RETURN cluster_db_plugin.acquire_permit_v5(p_instance,p_pool,p_owner,p_tenant,p_operation_id,p_operation_name,p_units,p_ttl_ms,p_effective_limit);
 END IF;
 IF p_owner IS NULL OR p_units IS DISTINCT FROM 1 OR p_ttl_ms IS NULL OR p_ttl_ms<=0
  OR p_operation_name IS NULL OR p_operation_name NOT IN ('parameter.read','parameter.write','chat.submit','chat.claim','chat.renew','chat.checkpoint','chat.events.append','chat.round.begin','chat.round.submit','chat.round.finish','chat.round.finish.events','chat.transition','chat.cancel','chat.read','chat.events.read','chat.usage','chat.dispatch.take','chat.sweep','chat.metrics.record','chat.metrics.list','cache.claim','cache.publish','cache.invalidate','index.mapping','index.page','index.apply','sync.claim','sync.finish','sync.status','sync.apply','state.read','state.mutate','state.lookup','state.outbox')
  OR (p_effective_limit IS NOT NULL AND p_effective_limit<=0)
 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 SELECT * INTO pool FROM cluster_db_plugin.permit_pools WHERE pool_id=p_pool AND target_cluster='DB02' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PERMIT_POOL_NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF p_ttl_ms>pool.max_lease_ms OR p_units>pool.max_batch_units THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 IF NOT pool.enabled THEN RETURN jsonb_build_object('granted',false,'reason','POOL_DISABLED','retryAfterMs',NULL); END IF;
 PERFORM cluster_db_plugin.sweep_three_pool_locked(32);
 t:=clock_timestamp();
 IF p_operation_id IS NOT NULL AND EXISTS(SELECT 1 FROM cluster_db_plugin.permit_grants WHERE pool_id=p_pool AND operation_id=p_operation_id AND status IN ('ACTIVE','QUARANTINED'))
 THEN RAISE EXCEPTION 'OPERATION_IN_FLIGHT_OR_QUARANTINED' USING ERRCODE='P0001'; END IF;
 class_name:=CASE WHEN p_operation_name='state.lookup' THEN 'reconciliation' ELSE 'work' END;
 IF class_name='reconciliation' AND (p_tenant IS NULL OR p_operation_id IS NOT NULL) THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 IF p_tenant IS NOT NULL THEN
  SELECT * INTO pol FROM cluster_db_plugin.tenant_operation_policies WHERE tenant_id=p_tenant AND operation_name=p_operation_name;
  IF FOUND THEN
   IF NOT pol.enabled THEN RAISE EXCEPTION 'TENANT_POLICY_DISABLED' USING ERRCODE='P0001'; END IF;
   IF pol.max_batch_size IS NOT NULL AND p_units>pol.max_batch_size THEN RAISE EXCEPTION 'TENANT_BATCH_LIMIT' USING ERRCODE='P0001'; END IF;
   SELECT coalesce(sum(units),0) INTO tenant_units FROM cluster_db_plugin.permit_grants WHERE pool_id=p_pool AND tenant_id=p_tenant AND permit_class=class_name AND status IN ('ACTIVE','QUARANTINED');
   IF pol.max_concurrency IS NOT NULL AND tenant_units+1>pol.max_concurrency THEN RAISE EXCEPTION 'TENANT_CONCURRENCY_EXCEEDED' USING ERRCODE='P0001'; END IF;
  END IF;
 END IF;
 pref:=CASE WHEN class_name='reconciliation' THEN 'reconciliation' WHEN p_realtime IS TRUE AND cluster_db_plugin.three_pool_realtime(p_operation_name) THEN 'dynamic' ELSE 'static' END;
 lane_name:=pref;
 lane_cap:=CASE WHEN pref='reconciliation' THEN 1 ELSE 3 END;
 SELECT coalesce(sum(units),0) INTO lane_units FROM cluster_db_plugin.permit_grants WHERE pool_id=p_pool AND status='ACTIVE' AND lane=lane_name;
 -- Dynamic overflow may wait in static priority, never backfill dynamic with non-realtime work.
 IF lane_name='dynamic' AND lane_units>=3 THEN
  lane_name:='static';
  SELECT coalesce(sum(units),0) INTO lane_units FROM cluster_db_plugin.permit_grants WHERE pool_id=p_pool AND status='ACTIVE' AND lane='static';
 END IF;
 IF lane_name='static' AND lane_units>=3 THEN
  -- At most one unresolved preemption while the physical budget is full.
  -- Another admission retry must not cascade-cancel all remaining jobs.
  IF NOT EXISTS(SELECT 1 FROM cluster_db_plugin.permit_grants WHERE pool_id=p_pool AND status='QUARANTINED' AND outcome='static_preempted')
    OR (SELECT coalesce(sum(units),0) FROM cluster_db_plugin.permit_grants WHERE pool_id=p_pool AND permit_class='work' AND status IN ('ACTIVE','QUARANTINED'))<LEAST(6,GREATEST(0,pool.hard_cap-1),pool.soft_limit,coalesce(p_effective_limit,6))
  THEN
  SELECT permit_id INTO victim FROM cluster_db_plugin.permit_grants WHERE pool_id=p_pool AND status='ACTIVE' AND lane='static' AND fenced_execution
    ORDER BY lane_entered_at,permit_id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF victim IS NOT NULL THEN
   UPDATE cluster_db_plugin.permit_grants SET status='QUARANTINED',quarantine_until=t,outcome='static_preempted' WHERE permit_id=victim;
   lane_units:=lane_units-1;
   PERFORM cluster_db_plugin.sweep_three_pool_locked(32);
  END IF;
  END IF;
 END IF;
 SELECT coalesce(sum(units),0),coalesce(sum(units) FILTER(WHERE permit_class='work'),0) INTO physical,ordinary
 FROM cluster_db_plugin.permit_grants WHERE pool_id=p_pool AND status IN ('ACTIVE','QUARANTINED');
 IF lane_units>=lane_cap OR physical+1>LEAST(pool.hard_cap,7)
  OR (class_name='work' AND ordinary+1>LEAST(6,GREATEST(0,pool.hard_cap-1),pool.soft_limit,coalesce(p_effective_limit,6)))
  OR (class_name='reconciliation' AND physical-ordinary>=1)
 THEN RETURN jsonb_build_object('granted',false,'reason','POOL_EXHAUSTED','retryAfterMs',LEAST(pool.quarantine_ms,1000),'inUse',physical,'preempted',victim IS NOT NULL); END IF;
 tok:=pool.next_token+1;pid:=gen_random_uuid();until_at:=t+p_ttl_ms*interval '1 millisecond';
 UPDATE cluster_db_plugin.permit_pools SET next_token=tok,updated_at=t WHERE pool_id=p_pool;
 INSERT INTO cluster_db_plugin.permit_grants(permit_id,pool_id,tenant_id,operation_id,owner_id,units,token,permit_class,operation_name,status,acquired_at,lease_until,fenced_execution,realtime_eligible,lane,lane_entered_at)
 VALUES(pid,p_pool,p_tenant,p_operation_id,p_owner,1,tok,class_name,p_operation_name,'ACTIVE',t,until_at,true,pref='dynamic',lane_name,t);
 RETURN jsonb_build_object('granted',true,'permitId',pid,'poolId',p_pool,'token',tok::text,'units',1,'leaseUntil',until_at,'inUse',physical+1,'permitClass',class_name,'reconciliationReserve',1,'fencedExecution',true,'lane',lane_name,'preferredLane',pref,'preempted',victim IS NOT NULL);
END $$;

-- Move a reservation atomically before dispatch; a running SQL keeps its lane.
-- Only realtime-classified operations may use dynamic. No new physical permit.
CREATE FUNCTION cluster_db_plugin.transfer_three_pool(p_instance uuid,p_id uuid,p_owner uuid,p_token bigint,p_lane text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g cluster_db_plugin.permit_grants%ROWTYPE; n integer;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF p_lane IS NULL OR p_lane NOT IN ('static','dynamic') THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 PERFORM 1 FROM cluster_db_plugin.permit_pools WHERE pool_id='db02.state' FOR UPDATE;
 IF NOT pg_try_advisory_xact_lock(cluster_db_plugin.permit_fence_key(p_id)) THEN RETURN jsonb_build_object('transferred',false); END IF;
 SELECT * INTO g FROM cluster_db_plugin.permit_grants WHERE permit_id=p_id FOR UPDATE;
 IF NOT FOUND OR g.owner_id IS DISTINCT FROM p_owner OR g.token IS DISTINCT FROM p_token OR NOT g.fenced_execution OR g.permit_class<>'work' OR g.status<>'ACTIVE' OR g.lease_until<=clock_timestamp() THEN RAISE EXCEPTION 'PERMIT_REJECTED' USING ERRCODE='P0001'; END IF;
 IF p_lane='dynamic' AND NOT g.realtime_eligible THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 IF g.lane=p_lane THEN RETURN jsonb_build_object('transferred',true,'lane',p_lane); END IF;
 SELECT count(*) INTO n FROM cluster_db_plugin.permit_grants WHERE pool_id='db02.state' AND status='ACTIVE' AND lane=p_lane;
 IF n>=3 THEN RETURN jsonb_build_object('transferred',false,'lane',g.lane); END IF;
 UPDATE cluster_db_plugin.permit_grants SET lane=p_lane,lane_entered_at=clock_timestamp() WHERE permit_id=p_id;
 RETURN jsonb_build_object('transferred',true,'lane',p_lane);
END $$;

-- A single statement owns the execution fence and terminal release. A lost
-- HTTP acknowledgement cannot strand a committed operation. Preemption fences
-- a late dispatch; if already executing, the final CAS rolls back its writes.
CREATE FUNCTION cluster_db_plugin.execute_permit_v17(p_instance uuid,p_id uuid,p_owner uuid,p_token bigint,p_name text,p_args jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g cluster_db_plugin.permit_grants%ROWTYPE; value jsonb;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF p_id IS NULL OR p_owner IS NULL OR p_token IS NULL OR p_args IS NULL OR jsonb_typeof(p_args)<>'array' OR (p_args->>0)::uuid IS DISTINCT FROM p_instance
 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 IF NOT pg_try_advisory_xact_lock(cluster_db_plugin.permit_fence_key(p_id)) THEN RAISE EXCEPTION 'PERMIT_REJECTED' USING ERRCODE='P0001'; END IF;
 SELECT * INTO g FROM cluster_db_plugin.permit_grants WHERE permit_id=p_id;
 IF NOT FOUND OR NOT g.fenced_execution OR g.pool_id<>'db02.state' OR g.owner_id IS DISTINCT FROM p_owner OR g.token IS DISTINCT FROM p_token
  OR g.operation_name IS DISTINCT FROM p_name OR g.status<>'ACTIVE' OR g.lease_until<=clock_timestamp()
 THEN RAISE EXCEPTION 'PERMIT_REJECTED' USING ERRCODE='P0001'; END IF;
 IF p_name LIKE 'state.%' AND ((p_args->>1)::uuid IS DISTINCT FROM g.tenant_id
   OR (p_args->>(jsonb_array_length(p_args)-3))::uuid IS DISTINCT FROM p_id
   OR (p_args->>(jsonb_array_length(p_args)-2))::uuid IS DISTINCT FROM p_owner
   OR (p_args->>(jsonb_array_length(p_args)-1))::bigint IS DISTINCT FROM p_token)
 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 IF (p_name LIKE 'cache.%' OR p_name IN ('index.page','index.apply')) AND (p_args->>1)::uuid IS DISTINCT FROM g.tenant_id
 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 IF p_name='sync.apply' AND ((p_args->>1)::jsonb->>'tenantId')::uuid IS DISTINCT FROM g.tenant_id
 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 CASE p_name
  WHEN 'parameter.read' THEN
   IF jsonb_array_length(p_args)<>1 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.admin_parameters_read((p_args->>0)::uuid)) INTO value;
  WHEN 'parameter.write' THEN
   IF jsonb_array_length(p_args)<>3 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.admin_parameters_write((p_args->>0)::uuid,(p_args->>1)::bigint,(p_args->>2)::jsonb)) INTO value;
  WHEN 'chat.submit' THEN
   IF jsonb_array_length(p_args)<>9 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.chat_task_submit((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::uuid,(p_args->>3)::text,(p_args->>4)::text,(p_args->>5)::text,(p_args->>6)::jsonb,(p_args->>7)::text,(p_args->>8)::bigint)) INTO value;
  WHEN 'chat.claim' THEN
   IF jsonb_array_length(p_args)<>6 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.chat_task_claim((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::uuid,(p_args->>3)::uuid,(p_args->>4)::text,(p_args->>5)::integer)) INTO value;
  WHEN 'chat.renew' THEN
   IF jsonb_array_length(p_args)<>6 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.chat_task_renew_lease((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::uuid,(p_args->>3)::uuid,(p_args->>4)::bigint,(p_args->>5)::integer)) INTO value;
  WHEN 'chat.checkpoint' THEN
   IF jsonb_array_length(p_args)<>8 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.chat_task_checkpoint((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::uuid,(p_args->>3)::uuid,(p_args->>4)::bigint,(p_args->>5)::bigint,(p_args->>6)::jsonb,(p_args->>7)::text)) INTO value;
  WHEN 'chat.events.append' THEN
   IF jsonb_array_length(p_args)<>6 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.chat_task_append_events((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::uuid,(p_args->>3)::uuid,(p_args->>4)::bigint,(p_args->>5)::jsonb)) INTO value;
  WHEN 'chat.round.begin' THEN
   IF jsonb_array_length(p_args)<>15 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.chat_task_begin_round((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::uuid,(p_args->>3)::uuid,(p_args->>4)::bigint,(p_args->>5)::integer,(p_args->>6)::uuid,(p_args->>7)::uuid,(p_args->>8)::uuid,(p_args->>9)::text,(p_args->>10)::text,(p_args->>11)::bigint,(p_args->>12)::bigint,(p_args->>13)::bigint,(p_args->>14)::integer)) INTO value;
  WHEN 'chat.round.submit' THEN
   IF jsonb_array_length(p_args)<>7 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.chat_task_mark_submitted((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::uuid,(p_args->>3)::uuid,(p_args->>4)::bigint,(p_args->>5)::integer,(p_args->>6)::text)) INTO value;
  WHEN 'chat.round.finish' THEN
   IF jsonb_array_length(p_args)<>10 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.chat_task_finish_round((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::uuid,(p_args->>3)::uuid,(p_args->>4)::bigint,(p_args->>5)::integer,(p_args->>6)::text,(p_args->>7)::jsonb,(p_args->>8)::bigint,(p_args->>9)::text)) INTO value;
  WHEN 'chat.round.finish.events' THEN
   IF jsonb_array_length(p_args)<>11 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.chat_task_finish_round_events((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::uuid,(p_args->>3)::uuid,(p_args->>4)::bigint,(p_args->>5)::integer,(p_args->>6)::text,(p_args->>7)::jsonb,(p_args->>8)::bigint,(p_args->>9)::text,(p_args->>10)::jsonb)) INTO value;
  WHEN 'chat.transition' THEN
   IF jsonb_array_length(p_args)<>7 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.chat_task_transition((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::uuid,(p_args->>3)::uuid,(p_args->>4)::bigint,(p_args->>5)::text,(p_args->>6)::text)) INTO value;
  WHEN 'chat.cancel' THEN
   IF jsonb_array_length(p_args)<>3 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.chat_task_cancel((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::uuid)) INTO value;
  WHEN 'chat.read' THEN
   IF jsonb_array_length(p_args)<>3 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.chat_task_read((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::uuid)) INTO value;
  WHEN 'chat.events.read' THEN
   IF jsonb_array_length(p_args)<>5 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.chat_task_events((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::uuid,(p_args->>3)::bigint,(p_args->>4)::integer)) INTO value;
  WHEN 'chat.usage' THEN
   IF jsonb_array_length(p_args)<>2 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.chat_task_usage((p_args->>0)::uuid,(p_args->>1)::uuid)) INTO value;
  WHEN 'chat.dispatch.take' THEN
   IF jsonb_array_length(p_args)<>1 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.chat_task_take_dispatches((p_args->>0)::uuid)) INTO value;
  WHEN 'chat.sweep' THEN
   IF jsonb_array_length(p_args)<>2 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.chat_task_sweep((p_args->>0)::uuid,(p_args->>1)::bigint)) INTO value;
  WHEN 'chat.metrics.record' THEN
   IF jsonb_array_length(p_args)<>5 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.chat_provider_metrics_record((p_args->>0)::uuid,(p_args->>1)::text,(p_args->>2)::boolean,(p_args->>3)::integer,(p_args->>4)::text)) INTO value;
  WHEN 'chat.metrics.list' THEN
   IF jsonb_array_length(p_args)<>1 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.chat_provider_metrics_list((p_args->>0)::uuid)) INTO value;
  WHEN 'cache.claim' THEN
   IF jsonb_array_length(p_args)<>5 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.cache_claim_v6((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::text,(p_args->>3)::bigint,(p_args->>4)::integer)) INTO value;
  WHEN 'cache.publish' THEN
   IF jsonb_array_length(p_args)<>7 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.cache_publish_v6((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::text,(p_args->>3)::bigint,(p_args->>4)::uuid,(p_args->>5)::jsonb,(p_args->>6)::integer)) INTO value;
  WHEN 'cache.invalidate' THEN
   IF jsonb_array_length(p_args)<>4 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.cache_invalidate_v6((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::text,(p_args->>3)::bigint)) INTO value;
  WHEN 'index.mapping' THEN
   IF jsonb_array_length(p_args)<>3 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.index_mapping((p_args->>0)::uuid,(p_args->>1)::text,(p_args->>2)::text)) INTO value;
  WHEN 'index.page' THEN
   IF jsonb_array_length(p_args)<>6 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.index_page((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::text,(p_args->>3)::bigint,(p_args->>4)::uuid,(p_args->>5)::integer)) INTO value;
  WHEN 'index.apply' THEN
   IF jsonb_array_length(p_args)<>7 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.index_apply((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::text,(p_args->>3)::uuid,(p_args->>4)::bigint,(p_args->>5)::text,(p_args->>6)::boolean)) INTO value;
  WHEN 'sync.claim' THEN
   IF jsonb_array_length(p_args)<>5 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.sync_claim((p_args->>0)::uuid,(p_args->>1)::text,(p_args->>2)::uuid,(p_args->>3)::integer,(p_args->>4)::integer)) INTO value;
  WHEN 'sync.finish' THEN
   IF jsonb_array_length(p_args)<>8 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.sync_finish((p_args->>0)::uuid,(p_args->>1)::text,(p_args->>2)::uuid,(p_args->>3)::uuid,(p_args->>4)::uuid,(p_args->>5)::text,(p_args->>6)::integer,(p_args->>7)::text)) INTO value;
  WHEN 'sync.status' THEN
   IF jsonb_array_length(p_args)<>2 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.sync_status((p_args->>0)::uuid,(p_args->>1)::text)) INTO value;
  WHEN 'sync.apply' THEN
   IF jsonb_array_length(p_args)<>2 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.sync_apply((p_args->>0)::uuid,(p_args->>1)::jsonb)) INTO value;
  WHEN 'state.read' THEN
   IF jsonb_array_length(p_args)<>8 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.state_read((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::bigint,(p_args->>3)::text,(p_args->>4)::uuid,(p_args->>5)::uuid,(p_args->>6)::uuid,(p_args->>7)::bigint)) INTO value;
  WHEN 'state.mutate' THEN
   IF jsonb_array_length(p_args)<>18 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.state_mutate((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::bigint,(p_args->>3)::uuid,(p_args->>4)::bigint,(p_args->>5)::uuid,(p_args->>6)::text,(p_args->>7)::uuid,(p_args->>8)::text,(p_args->>9)::bigint,(p_args->>10)::uuid,(p_args->>11)::uuid,(p_args->>12)::text,(p_args->>13)::timestamptz,(p_args->>14)::timestamptz,(p_args->>15)::uuid,(p_args->>16)::uuid,(p_args->>17)::bigint)) INTO value;
  WHEN 'state.lookup' THEN
   IF jsonb_array_length(p_args)<>7 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.state_operation((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::bigint,(p_args->>3)::uuid,(p_args->>4)::uuid,(p_args->>5)::uuid,(p_args->>6)::bigint)) INTO value;
  WHEN 'state.outbox' THEN
   IF jsonb_array_length(p_args)<>8 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT to_jsonb(cluster_db_plugin.state_outbox_list((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::bigint,(p_args->>3)::bigint,(p_args->>4)::integer,(p_args->>5)::uuid,(p_args->>6)::uuid,(p_args->>7)::bigint)) INTO value;
  ELSE RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001';
 END CASE;
 UPDATE cluster_db_plugin.permit_grants SET status='RELEASED',released_at=clock_timestamp(),outcome='ok'
  WHERE permit_id=p_id AND status='ACTIVE' AND lease_until>clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'PERMIT_PREEMPTED' USING ERRCODE='P0001'; END IF;
 RETURN value;
END $$;

-- On transport failure, fence first and release only when no execution lock
-- remains. No external/legacy grant is released through this path.
CREATE OR REPLACE FUNCTION cluster_db_plugin.release_permit(
  p_instance uuid, p_permit_id uuid, p_owner uuid, p_token bigint, p_outcome text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  g cluster_db_plugin.permit_grants%ROWTYPE;
  pool cluster_db_plugin.permit_pools%ROWTYPE;
  t timestamptz;
  q_until timestamptz;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_permit_id IS NULL OR p_owner IS NULL OR p_token IS NULL OR p_token <= 0
    OR p_outcome IS NULL OR p_outcome NOT IN ('ok','committed','failed','cancelled_before_dispatch','unknown')
  THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
  SELECT * INTO g FROM cluster_db_plugin.permit_grants WHERE permit_id = p_permit_id FOR UPDATE;
  IF NOT FOUND OR g.owner_id IS DISTINCT FROM p_owner OR g.token IS DISTINCT FROM p_token THEN
    RAISE EXCEPTION 'PERMIT_REJECTED' USING ERRCODE='P0001';
  END IF;
  IF g.fenced_execution THEN RAISE EXCEPTION 'SCHEDULER_UPGRADE_REQUIRED' USING ERRCODE='P0001'; END IF;
  t := clock_timestamp();
  IF g.status = 'RELEASED' THEN
    RETURN jsonb_build_object('permitId', p_permit_id, 'status', 'RELEASED', 'outcome', g.outcome);
  END IF;
  IF p_outcome = 'unknown' OR g.status = 'QUARANTINED' OR g.lease_until <= t THEN
    SELECT * INTO pool FROM cluster_db_plugin.permit_pools WHERE pool_id = g.pool_id;
    q_until := coalesce(g.quarantine_until, t + pool.quarantine_ms * interval '1 millisecond');
    UPDATE cluster_db_plugin.permit_grants
    SET status = 'QUARANTINED', quarantine_until = q_until, outcome = coalesce(g.outcome,'unknown')
    WHERE permit_id = p_permit_id;
    RETURN jsonb_build_object('permitId', p_permit_id, 'status', 'QUARANTINED', 'quarantineUntil', q_until, 'outcome', 'unknown', 'evidenceRequired', true);
  END IF;
  IF g.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'PERMIT_REJECTED' USING ERRCODE='P0001';
  END IF;
  UPDATE cluster_db_plugin.permit_grants
  SET status = 'RELEASED', released_at = t, outcome = p_outcome
  WHERE permit_id = p_permit_id;
  RETURN jsonb_build_object('permitId', p_permit_id, 'status', 'RELEASED', 'outcome', p_outcome);
END $$;

CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_state_permit(p_instance uuid,p_tenant uuid,p_permit uuid,p_permit_owner uuid,p_permit_token bigint,p_name text,p_operation uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF EXISTS(SELECT 1 FROM cluster_db_plugin.permit_grants WHERE permit_id=p_permit AND fenced_execution) THEN
   IF NOT pg_try_advisory_xact_lock(cluster_db_plugin.permit_fence_key(p_permit)) THEN RAISE EXCEPTION 'STATE_PERMIT_REJECTED' USING ERRCODE='P0001'; END IF;
   IF NOT EXISTS(SELECT 1 FROM cluster_db_plugin.permit_grants g WHERE g.permit_id=p_permit AND g.pool_id='db02.state'
     AND g.tenant_id=p_tenant AND g.owner_id=p_permit_owner AND g.token=p_permit_token AND g.status='ACTIVE'
     AND g.lease_until>clock_timestamp() AND g.units=1 AND g.operation_name=p_name AND g.operation_id IS NOT DISTINCT FROM p_operation)
   THEN RAISE EXCEPTION 'STATE_PERMIT_REJECTED' USING ERRCODE='P0001'; END IF;
   RETURN;
 END IF;
 IF p_tenant IS NULL OR NOT EXISTS (
   SELECT 1 FROM cluster_db_plugin.permit_grants g JOIN cluster_db_plugin.permit_pools pool ON pool.pool_id=g.pool_id
   WHERE g.pool_id='db02.state' AND pool.target_cluster='DB02' AND g.tenant_id=p_tenant
   AND g.permit_id=p_permit AND g.owner_id=p_permit_owner AND g.token=p_permit_token
   AND g.status='ACTIVE' AND g.lease_until>clock_timestamp() AND g.units=1
   AND g.operation_name=p_name AND g.operation_id IS NOT DISTINCT FROM p_operation FOR SHARE OF g
 ) THEN RAISE EXCEPTION 'STATE_PERMIT_REJECTED' USING ERRCODE='P0001'; END IF;
END $$;

CREATE FUNCTION cluster_db_plugin.release_three_pool(p_instance uuid,p_id uuid,p_owner uuid,p_token bigint,p_outcome text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g cluster_db_plugin.permit_grants%ROWTYPE;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 SELECT * INTO g FROM cluster_db_plugin.permit_grants WHERE permit_id=p_id;
 IF NOT FOUND OR g.owner_id IS DISTINCT FROM p_owner OR g.token IS DISTINCT FROM p_token THEN RAISE EXCEPTION 'PERMIT_REJECTED' USING ERRCODE='P0001'; END IF;
 IF NOT g.fenced_execution THEN RETURN cluster_db_plugin.release_permit(p_instance,p_id,p_owner,p_token,p_outcome); END IF;
 IF g.status='RELEASED' THEN RETURN jsonb_build_object('permitId',p_id,'status','RELEASED','outcome',g.outcome); END IF;
 -- Nonblocking row acquisition: state RPC may currently hold a grant share lock.
 SELECT * INTO g FROM cluster_db_plugin.permit_grants WHERE permit_id=p_id FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN jsonb_build_object('permitId',p_id,'status','QUARANTINED','outcome','unknown'); END IF;
 IF g.status='RELEASED' THEN RETURN jsonb_build_object('permitId',p_id,'status','RELEASED','outcome',g.outcome); END IF;
 UPDATE cluster_db_plugin.permit_grants SET status='QUARANTINED',quarantine_until=coalesce(quarantine_until,clock_timestamp()),outcome=coalesce(outcome,'unknown')
 WHERE permit_id=p_id;
 IF pg_try_advisory_xact_lock(cluster_db_plugin.permit_fence_key(p_id)) THEN
  UPDATE cluster_db_plugin.permit_grants SET status='RELEASED',released_at=clock_timestamp(),outcome='confirmed_aborted' WHERE permit_id=p_id;
  RETURN jsonb_build_object('permitId',p_id,'status','RELEASED','outcome','confirmed_aborted');
 END IF;
 RETURN jsonb_build_object('permitId',p_id,'status','QUARANTINED','outcome','unknown');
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
    'enabled', pool.enabled,
    'staticCapacity', CASE WHEN p_pool='db02.state' THEN 3 ELSE NULL END,
    'dynamicCapacity', CASE WHEN p_pool='db02.state' THEN 3 ELSE NULL END,
    'staticUnits', CASE WHEN p_pool='db02.state' THEN (SELECT coalesce(sum(units),0) FROM cluster_db_plugin.permit_grants WHERE pool_id=p_pool AND lane='static' AND status='ACTIVE' AND lease_until>t) ELSE NULL END,
    'dynamicUnits', CASE WHEN p_pool='db02.state' THEN (SELECT coalesce(sum(units),0) FROM cluster_db_plugin.permit_grants WHERE pool_id=p_pool AND lane='dynamic' AND status='ACTIVE' AND lease_until>t) ELSE NULL END,
    'pendingReleaseUnits', CASE WHEN p_pool='db02.state' THEN quarantined_units ELSE NULL END
  );
END $$;

REVOKE ALL ON FUNCTION cluster_db_plugin.permit_fence_key(uuid),
 cluster_db_plugin.sweep_three_pool_locked(integer),cluster_db_plugin.sweep_three_pool(uuid),
 cluster_db_plugin.three_pool_realtime(text),
 cluster_db_plugin.acquire_permit_v17(uuid,text,uuid,uuid,uuid,text,integer,integer,integer,boolean),
 cluster_db_plugin.transfer_three_pool(uuid,uuid,uuid,bigint,text),
 cluster_db_plugin.execute_permit_v17(uuid,uuid,uuid,bigint,text,jsonb),
 cluster_db_plugin.release_three_pool(uuid,uuid,uuid,bigint,text) FROM PUBLIC;
