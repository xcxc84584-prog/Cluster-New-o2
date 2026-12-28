-- DB02 v18: account quota and price authority. Existing ledger evidence is preserved.
CREATE TABLE cluster_db_plugin.chat_account_policy (
 actor_id uuid PRIMARY KEY,
 role text CHECK(role IN ('member','user','blacklist','visitor')),
 bonus bigint NOT NULL DEFAULT 0 CHECK(bonus BETWEEN 0 AND 9007199254740991),
 reset_at timestamptz
);
ALTER TABLE cluster_db_plugin.chat_ai_quota_ledger ADD COLUMN bonus_tokens bigint NOT NULL DEFAULT 0 CHECK(bonus_tokens>=0);
CREATE TABLE cluster_db_plugin.chat_rate_versions (
 revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 effective_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 rates jsonb NOT NULL CHECK(jsonb_typeof(rates)='array' AND octet_length(rates::text)<=262144)
);
CREATE TABLE cluster_db_plugin.chat_admin_actions (
 action_id uuid PRIMARY KEY, operation text NOT NULL, payload jsonb NOT NULL,
 at timestamptz NOT NULL DEFAULT clock_timestamp(), result jsonb NOT NULL
);
CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_scheduler_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.identity() n
  WHERE n.cluster_id='DB02' AND n.node_id='DB02-01' AND n.instance_id=p_instance AND n.schema_version=18)
 THEN RAISE EXCEPTION 'SCHEDULER_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;

-- In-flight reservations survive reset. Closed reservations before reset do not
-- contribute to the new daily window; no historical usage records are erased.
CREATE FUNCTION cluster_db_plugin.chat_account_usage(a uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('dayUtc', (now() AT TIME ZONE 'UTC')::date::text,
 'usedTokens', coalesce((SELECT sum(greatest(0,(CASE q.status WHEN 'SETTLED' THEN coalesce(q.actual_tokens,0) WHEN 'RELEASED' THEN 0 ELSE q.reserved_tokens END)-q.bonus_tokens))
 FROM cluster_db_plugin.chat_ai_quota_ledger q WHERE q.actor_id=a AND q.day_utc=(now() AT TIME ZONE 'UTC')::date
 AND (p.reset_at IS NULL OR q.status='RESERVED' OR coalesce(q.settled_at,q.created_at)>p.reset_at)),0)::text,
 'bonusTokens',coalesce(p.bonus,0)::text,'role',p.role,'unknownReservations',(SELECT count(*)::text FROM cluster_db_plugin.chat_ai_quota_ledger q WHERE q.actor_id=a AND q.day_utc=(now() AT TIME ZONE 'UTC')::date AND q.status='UNKNOWN'))
 FROM (VALUES(a)) AS actor(id) LEFT JOIN cluster_db_plugin.chat_account_policy p ON p.actor_id=actor.id
$$;
CREATE OR REPLACE FUNCTION cluster_db_plugin.chat_task_usage(p_instance uuid,p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 RETURN cluster_db_plugin.chat_account_usage(p_actor);
END $$;

-- Admission locks the policy row after the task lock. Settlement uses the
-- same order. Only the unused reserved bonus is refunded, including next day.
CREATE FUNCTION cluster_db_plugin.chat_bonus_settlement()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE actual bigint; refund bigint;
BEGIN
 IF OLD.status='RESERVED' AND NEW.status IN ('SETTLED','RELEASED') THEN
  actual:=CASE WHEN NEW.status='RELEASED' THEN 0 ELSE coalesce(NEW.actual_tokens,0) END;
  refund:=greatest(0,OLD.bonus_tokens-actual);
  IF refund>0 THEN
   UPDATE cluster_db_plugin.chat_account_policy SET bonus=bonus+refund WHERE actor_id=NEW.actor_id;
   NEW.bonus_tokens:=OLD.bonus_tokens-refund;
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER chat_bonus_settlement BEFORE UPDATE OF status ON cluster_db_plugin.chat_ai_quota_ledger
 FOR EACH ROW EXECUTE FUNCTION cluster_db_plugin.chat_bonus_settlement();
CREATE OR REPLACE FUNCTION cluster_db_plugin.chat_task_begin_round(
  p_instance uuid, p_actor uuid, p_task uuid, p_owner uuid, p_epoch bigint,
  p_round integer, p_request_id uuid, p_operation_id uuid, p_attempt_id uuid,
  p_provider_id text, p_runtime_id text, p_request_bytes bigint,
  p_reserved_tokens bigint, p_daily_quota bigint, p_max_active integer
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  row cluster_db_plugin.chat_ai_tasks%ROWTYPE;
  today_utc date := (clock_timestamp() AT TIME ZONE 'UTC')::date;
  used_tokens bigint;
  bonus_part bigint;
  policy cluster_db_plugin.chat_account_policy%ROWTYPE;
  active_count bigint;
  t timestamptz := clock_timestamp();
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor::text, 14));
  SELECT * INTO row FROM cluster_db_plugin.chat_ai_tasks
  WHERE actor_id = p_actor AND task_id = p_task FOR UPDATE;
  IF NOT FOUND OR row.lease_owner IS DISTINCT FROM p_owner OR row.lease_epoch IS DISTINCT FROM p_epoch
    OR row.state <> 'RUNNING' OR row.lease_until IS NULL OR row.lease_until<=t OR row.expires_at<=t
  THEN RAISE EXCEPTION 'RUNTIME_FENCE_REJECTED' USING ERRCODE='P0001'; END IF;
  IF EXISTS(SELECT 1 FROM cluster_db_plugin.chat_ai_rounds WHERE actor_id = p_actor AND operation_id = p_operation_id) THEN
    RETURN jsonb_build_object('decision', 'DUPLICATE_REQUEST');
  END IF;
  IF p_round<=row.rounds THEN RETURN jsonb_build_object('decision','DUPLICATE_REQUEST'); END IF;
  IF p_round<>row.rounds+1 OR row.submission_state<>'NOT_SUBMITTED'
    OR (p_round>1 AND NOT EXISTS(SELECT 1 FROM cluster_db_plugin.chat_ai_rounds r
      WHERE r.actor_id=p_actor AND r.task_id=p_task AND r.round=p_round-1 AND r.state='READY'))
  THEN RETURN jsonb_build_object('decision','INVALID_CONTEXT'); END IF;
  SELECT count(*) INTO active_count FROM cluster_db_plugin.chat_ai_tasks
  WHERE actor_id = p_actor AND task_id <> p_task AND state IN ('RUNNING','CANCELLING') AND expires_at > t
    AND EXISTS(SELECT 1 FROM cluster_db_plugin.chat_ai_rounds r
      WHERE r.actor_id=chat_ai_tasks.actor_id AND r.task_id=chat_ai_tasks.task_id AND r.state='IN_FLIGHT');
  IF active_count >= LEAST(4,GREATEST(1, p_max_active)) THEN
    RETURN jsonb_build_object('decision', 'AI_TASK_BUSY');
  END IF;
  INSERT INTO cluster_db_plugin.chat_account_policy(actor_id) VALUES(p_actor) ON CONFLICT DO NOTHING;
  SELECT * INTO policy FROM cluster_db_plugin.chat_account_policy WHERE actor_id=p_actor FOR UPDATE;
  IF policy.role='blacklist' THEN RETURN jsonb_build_object('decision','ACCESS_DENIED'); END IF;
  -- Account demotion can race with a previously read quota; enforce the current
  -- visitor ceiling inside the same transaction as admission.
  IF policy.role='visitor' THEN
   p_daily_quota:=least(p_daily_quota,10000,coalesce((SELECT (values_json->'chat.ai.guest_daily_token_limit'->>'value')::bigint FROM cluster_db_plugin.admin_parameter_snapshot WHERE singleton),10000));
  END IF;
  IF p_reserved_tokens > 0 THEN
    used_tokens:=(cluster_db_plugin.chat_account_usage(p_actor)->>'usedTokens')::bigint;
    bonus_part:=least(policy.bonus,p_reserved_tokens);
    IF p_reserved_tokens - bonus_part > greatest(0,p_daily_quota-used_tokens) THEN
      RETURN jsonb_build_object('decision','DAILY_QUOTA_EXCEEDED','used',used_tokens::text,'quota',p_daily_quota::text);
    END IF;
    UPDATE cluster_db_plugin.chat_account_policy SET bonus=bonus-bonus_part WHERE actor_id=p_actor;
    INSERT INTO cluster_db_plugin.chat_ai_quota_ledger(actor_id,day_utc,operation_id,reserved_tokens,bonus_tokens,status,created_at)
    VALUES(p_actor,today_utc,p_operation_id,p_reserved_tokens,bonus_part,'RESERVED',t);
  END IF;
  INSERT INTO cluster_db_plugin.chat_ai_rounds(
    actor_id, task_id, round, request_id, operation_id, attempt_id,
    provider_id, runtime_id, submission_state, state, request_bytes, reserved_tokens, started_at
  ) VALUES (
    p_actor, p_task, p_round, p_request_id, p_operation_id, p_attempt_id,
    p_provider_id, p_runtime_id, 'NOT_SUBMITTED', 'IN_FLIGHT', p_request_bytes, p_reserved_tokens, t
  );
  UPDATE cluster_db_plugin.chat_ai_tasks
  SET rounds = GREATEST(rounds, p_round), submission_state = 'NOT_SUBMITTED', updated_at = t
  WHERE actor_id = p_actor AND task_id = p_task;
  RETURN jsonb_build_object('decision', 'OK', 'operationId', p_operation_id, 'round', p_round);
END $$;

-- All mutations carry a unique request ID; retries have the original receipt.
-- A batch is atomic and locks actor rows in UUID order.
CREATE FUNCTION cluster_db_plugin.chat_admin_system(p_instance uuid,p_op text,p_body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ids uuid[]; a uuid; action uuid; prior cluster_db_plugin.chat_admin_actions%ROWTYPE;
 result jsonb; delta bigint; next_role text; revision bigint; current_revision bigint;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF p_op='rates' THEN
  RETURN coalesce((SELECT jsonb_build_object('revision',r.revision::text,'effectiveAt',r.effective_at,'rates',r.rates)
   FROM cluster_db_plugin.chat_rate_versions r ORDER BY r.revision DESC LIMIT 1),'{"revision":"0","rates":[]}'::jsonb);
 END IF;
 IF p_op='accounts' THEN
  SELECT array_agg(x::uuid) INTO ids FROM jsonb_array_elements_text(p_body->'actors') x;
  IF cardinality(ids)>2000 THEN RAISE EXCEPTION 'ADMIN_LIMIT'; END IF;
  RETURN coalesce((SELECT jsonb_object_agg(aid,cluster_db_plugin.chat_account_usage(aid)) FROM unnest(ids) aid),'{}'::jsonb);
 END IF;
 action:=(p_body->>'actionId')::uuid;
 IF action IS NULL THEN RAISE EXCEPTION 'ADMIN_INVALID'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(action::text,18));
 SELECT * INTO prior FROM cluster_db_plugin.chat_admin_actions WHERE action_id=action;
 IF FOUND THEN
  IF prior.operation<>p_op OR prior.payload<>p_body THEN RAISE EXCEPTION 'ADMIN_CONFLICT'; END IF;
  RETURN prior.result;
 END IF;
 IF p_op='rates-write' THEN
  -- Serialize revisions; retain old prices for future historical billing.
  PERFORM pg_advisory_xact_lock(180018);
  SELECT coalesce(max(r.revision),0) INTO current_revision FROM cluster_db_plugin.chat_rate_versions r;
  IF current_revision IS DISTINCT FROM (p_body->>'revision')::bigint THEN RAISE EXCEPTION 'ADMIN_CONFLICT'; END IF;
  INSERT INTO cluster_db_plugin.chat_rate_versions(rates) VALUES(p_body->'rates') RETURNING chat_rate_versions.revision INTO revision;
  result:=jsonb_build_object('revision',revision::text);
 ELSIF p_op IN ('reset','adjust','role') THEN
  SELECT array_agg(DISTINCT x::uuid ORDER BY x::uuid) INTO ids FROM jsonb_array_elements_text(p_body->'actors') x;
  IF coalesce(cardinality(ids),0) NOT BETWEEN 1 AND 2000 THEN RAISE EXCEPTION 'ADMIN_LIMIT'; END IF;
  delta:=(p_body->>'delta')::bigint; next_role:=p_body->>'role';
  IF p_op='adjust' AND (delta IS NULL OR delta=0) OR p_op='role' AND (cardinality(ids)<>1 OR next_role IS NULL OR next_role NOT IN ('member','user','blacklist','visitor'))
   THEN RAISE EXCEPTION 'ADMIN_INVALID'; END IF;
  FOREACH a IN ARRAY ids LOOP
   INSERT INTO cluster_db_plugin.chat_account_policy(actor_id) VALUES(a) ON CONFLICT DO NOTHING;
   PERFORM 1 FROM cluster_db_plugin.chat_account_policy WHERE actor_id=a FOR UPDATE;
   IF p_op='reset' THEN UPDATE cluster_db_plugin.chat_account_policy SET reset_at=clock_timestamp() WHERE actor_id=a;
   ELSIF p_op='role' THEN UPDATE cluster_db_plugin.chat_account_policy SET role=next_role WHERE actor_id=a;
   ELSE
    UPDATE cluster_db_plugin.chat_account_policy SET bonus=bonus+delta WHERE actor_id=a AND bonus::numeric+delta BETWEEN 0 AND 9007199254740991 - coalesce((SELECT sum(q.bonus_tokens) FROM cluster_db_plugin.chat_ai_quota_ledger q WHERE q.actor_id=a AND q.status='RESERVED'),0);
    IF NOT FOUND THEN RAISE EXCEPTION 'ADMIN_QUOTA_RANGE'; END IF;
   END IF;
  END LOOP;
  result:=jsonb_build_object('affected',cardinality(ids));
 ELSE RAISE EXCEPTION 'ADMIN_INVALID';
 END IF;
 INSERT INTO cluster_db_plugin.chat_admin_actions(action_id,operation,payload,result) VALUES(action,p_op,p_body,result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION cluster_db_plugin.chat_account_usage(uuid),cluster_db_plugin.chat_bonus_settlement(),cluster_db_plugin.chat_admin_system(uuid,text,jsonb) FROM PUBLIC;
CREATE OR REPLACE FUNCTION cluster_db_plugin.acquire_permit_v17(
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
  OR p_operation_name IS NULL OR p_operation_name NOT IN ('admin.system','parameter.read','parameter.write','chat.submit','chat.claim','chat.renew','chat.checkpoint','chat.events.append','chat.round.begin','chat.round.submit','chat.round.finish','chat.round.finish.events','chat.transition','chat.cancel','chat.read','chat.events.read','chat.usage','chat.dispatch.take','chat.sweep','chat.metrics.record','chat.metrics.list','cache.claim','cache.publish','cache.invalidate','index.mapping','index.page','index.apply','sync.claim','sync.finish','sync.status','sync.apply','state.read','state.mutate','state.lookup','state.outbox')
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
CREATE OR REPLACE FUNCTION cluster_db_plugin.execute_permit_v17(p_instance uuid,p_id uuid,p_owner uuid,p_token bigint,p_name text,p_args jsonb)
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
  WHEN 'admin.system' THEN
   IF jsonb_array_length(p_args)<>3 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT cluster_db_plugin.chat_admin_system((p_args->>0)::uuid,p_args->>1,(p_args->>2)::jsonb) INTO value;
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
