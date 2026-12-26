-- DB02 v15: harden Chat authority and atomically publish terminal event tails.
-- Existing migrations and RPC signatures remain unchanged; new function is
-- owner-provisioned via existing migration role allowlist. No table data rewrite.
CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_scheduler_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.identity() n
  WHERE n.cluster_id='DB02' AND n.node_id='DB02-01' AND n.instance_id=p_instance AND n.schema_version=15)
 THEN RAISE EXCEPTION 'SCHEDULER_TARGET_MISMATCH' USING ERRCODE='P0001';END IF;
END $$;


CREATE OR REPLACE FUNCTION cluster_db_plugin.chat_task_claim(
  p_instance uuid, p_actor uuid, p_task uuid, p_owner uuid, p_runtime_id text, p_lease_ms integer
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  row cluster_db_plugin.chat_ai_tasks%ROWTYPE;
  t timestamptz := clock_timestamp();
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_actor IS NULL OR p_task IS NULL OR p_owner IS NULL OR p_lease_ms IS NULL OR p_lease_ms <= 0 THEN
    RAISE EXCEPTION 'CHAT_INPUT_INVALID' USING ERRCODE='P0001';
  END IF;
  SELECT * INTO row FROM cluster_db_plugin.chat_ai_tasks
  WHERE actor_id = p_actor AND task_id = p_task FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('claimed', false, 'reason', 'NOT_FOUND'); END IF;
  IF row.state IN ('COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME') THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'TERMINAL', 'state', row.state);
  END IF;
  IF row.state='CANCELLING' OR row.state='PAUSING' THEN RETURN jsonb_build_object('claimed',false,'reason','LEASE_HELD'); END IF;
  IF row.expires_at <= t THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'EXPIRED', 'state', row.state);
  END IF;
  IF row.state = 'RUNNING' AND row.lease_until IS NOT NULL AND row.lease_until > t AND (row.lease_owner IS DISTINCT FROM p_owner OR row.submission_state IN ('SUBMITTED','UNKNOWN')) THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'LEASE_HELD', 'leaseEpoch', row.lease_epoch::text);
  END IF;
  IF row.state = 'RUNNING' AND row.lease_until IS NOT NULL AND row.lease_until <= t AND (row.submission_state IN ('SUBMITTED','UNKNOWN') OR EXISTS(SELECT 1 FROM cluster_db_plugin.chat_ai_rounds r WHERE r.actor_id=p_actor AND r.task_id=p_task AND r.state='IN_FLIGHT')) THEN
    -- Never hand out a lease for replay after an expired round whose external submission outcome is unknown.
    UPDATE cluster_db_plugin.chat_ai_quota_ledger q SET status='UNKNOWN',settled_at=t
    FROM cluster_db_plugin.chat_ai_rounds r WHERE r.actor_id=p_actor AND r.task_id=p_task AND r.state='IN_FLIGHT' AND q.actor_id=r.actor_id AND q.operation_id=r.operation_id AND q.status='RESERVED';
    UPDATE cluster_db_plugin.chat_ai_rounds SET state='UNKNOWN_OUTCOME',submission_state='UNKNOWN',finished_at=t WHERE actor_id=p_actor AND task_id=p_task AND state='IN_FLIGHT';
    UPDATE cluster_db_plugin.chat_ai_tasks
    SET state = 'UNKNOWN_OUTCOME', error_code = 'UNKNOWN_OUTCOME', lease_owner = NULL, lease_until = NULL,
        credential_ref = NULL, terminal_at = t, updated_at = t
    WHERE actor_id = p_actor AND task_id = p_task
    RETURNING * INTO row;
    RETURN jsonb_build_object('claimed', false, 'reason', 'UNKNOWN_OUTCOME', 'task', cluster_db_plugin.chat_task_json(row));
  END IF;
  UPDATE cluster_db_plugin.chat_ai_tasks
  SET state = CASE WHEN state IN ('QUEUED','PAUSED','WAITING_FOREGROUND') THEN 'RUNNING' ELSE state END,
      runtime_id = coalesce(p_runtime_id, runtime_id),
      lease_owner = p_owner,
      lease_epoch = lease_epoch + 1,
      lease_until = t + LEAST(p_lease_ms, 900000) * interval '1 millisecond',
      updated_at = t
  WHERE actor_id = p_actor AND task_id = p_task
  RETURNING * INTO row;
  RETURN jsonb_build_object('claimed', true, 'leaseEpoch', row.lease_epoch::text, 'credentialRef', row.credential_ref, 'task', cluster_db_plugin.chat_task_json(row));
END $$;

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
  IF p_reserved_tokens > 0 THEN
    SELECT coalesce(sum(CASE WHEN status = 'SETTLED' THEN coalesce(actual_tokens, 0) WHEN status IN ('RESERVED','UNKNOWN') THEN reserved_tokens ELSE 0 END), 0)::bigint
    INTO used_tokens
    FROM cluster_db_plugin.chat_ai_quota_ledger
    WHERE actor_id = p_actor AND day_utc = today_utc;
    IF used_tokens + p_reserved_tokens > p_daily_quota THEN
      RETURN jsonb_build_object('decision', 'DAILY_QUOTA_EXCEEDED', 'used', used_tokens::text, 'quota', p_daily_quota::text);
    END IF;
    INSERT INTO cluster_db_plugin.chat_ai_quota_ledger(actor_id, day_utc, operation_id, reserved_tokens, status, created_at)
    VALUES (p_actor, today_utc, p_operation_id, p_reserved_tokens, 'RESERVED', t);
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

CREATE OR REPLACE FUNCTION cluster_db_plugin.chat_task_mark_submitted(
  p_instance uuid, p_actor uuid, p_task uuid, p_owner uuid, p_epoch bigint,
  p_round integer, p_provider_request_id text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  row cluster_db_plugin.chat_ai_tasks%ROWTYPE;
  t timestamptz := clock_timestamp();
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  SELECT * INTO row FROM cluster_db_plugin.chat_ai_tasks
  WHERE actor_id = p_actor AND task_id = p_task FOR UPDATE;
  IF NOT FOUND OR row.lease_owner IS DISTINCT FROM p_owner OR row.lease_epoch IS DISTINCT FROM p_epoch OR row.state<>'RUNNING' OR row.lease_until IS NULL OR row.lease_until<=t OR row.expires_at<=t THEN
    RAISE EXCEPTION 'RUNTIME_FENCE_REJECTED' USING ERRCODE='P0001';
  END IF;
  IF row.submission_state<>'NOT_SUBMITTED' OR row.rounds<>p_round THEN RAISE EXCEPTION 'CHAT_ALREADY_SUBMITTED' USING ERRCODE='P0001'; END IF;
  UPDATE cluster_db_plugin.chat_ai_rounds
  SET submission_state = 'SUBMITTED', provider_request_id = coalesce(p_provider_request_id, provider_request_id)
  WHERE actor_id = p_actor AND task_id = p_task AND round = p_round AND state='IN_FLIGHT' AND submission_state='NOT_SUBMITTED';
  IF NOT FOUND THEN RAISE EXCEPTION 'CHAT_ALREADY_SUBMITTED' USING ERRCODE='P0001'; END IF;
  UPDATE cluster_db_plugin.chat_ai_tasks
  SET submission_state = 'SUBMITTED', updated_at = t
  WHERE actor_id = p_actor AND task_id = p_task;
  RETURN jsonb_build_object('ok', true, 'submissionState', 'SUBMITTED');
END $$;

CREATE OR REPLACE FUNCTION cluster_db_plugin.chat_task_finish_round(
  p_instance uuid, p_actor uuid, p_task uuid, p_owner uuid, p_epoch bigint,
  p_round integer, p_outcome text, p_usage jsonb, p_actual_tokens bigint, p_error_code text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  row cluster_db_plugin.chat_ai_tasks%ROWTYPE;
  rd cluster_db_plugin.chat_ai_rounds%ROWTYPE;
  ledger_status text;
  t timestamptz := clock_timestamp();
  next_task_state text;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_outcome NOT IN ('READY','COMPLETE','FAILED','CANCELLED','UNKNOWN_OUTCOME') THEN
    RAISE EXCEPTION 'CHAT_INPUT_INVALID' USING ERRCODE='P0001';
  END IF;
  SELECT * INTO row FROM cluster_db_plugin.chat_ai_tasks
  WHERE actor_id = p_actor AND task_id = p_task FOR UPDATE;
  IF NOT FOUND OR row.lease_owner IS DISTINCT FROM p_owner OR row.lease_epoch IS DISTINCT FROM p_epoch THEN
    RAISE EXCEPTION 'RUNTIME_FENCE_REJECTED' USING ERRCODE='P0001';
  END IF;
  SELECT * INTO rd FROM cluster_db_plugin.chat_ai_rounds
  WHERE actor_id = p_actor AND task_id = p_task AND round = p_round FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('settled', false, 'reason', 'ROUND_NOT_FOUND'); END IF;
  IF rd.state <> 'IN_FLIGHT' THEN
    RETURN jsonb_build_object('settled', true, 'idempotent', true, 'state', rd.state);
  END IF;
  -- A cancellation must not become a late success. Preserve known usage,
  -- and treat cancelled-but-unconfirmed provider execution as unknown.
  IF row.state='CANCELLING' OR row.state='CANCELLED' THEN
    IF rd.submission_state='SUBMITTED' AND p_actual_tokens IS NULL THEN p_outcome:='UNKNOWN_OUTCOME';
    ELSE p_outcome:='CANCELLED'; END IF;
  ELSIF row.state IN ('COMPLETED','FAILED','UNKNOWN_OUTCOME') THEN
    RETURN jsonb_build_object('settled',false,'reason','TASK_TERMINAL');
  END IF;
  UPDATE cluster_db_plugin.chat_ai_rounds
  SET state = p_outcome,
      usage = coalesce(p_usage, usage),
      actual_tokens = CASE WHEN p_actual_tokens IS NOT NULL AND p_actual_tokens >= 0 THEN p_actual_tokens ELSE actual_tokens END,
      submission_state = CASE WHEN p_outcome = 'UNKNOWN_OUTCOME' THEN 'UNKNOWN' ELSE submission_state END,
      finished_at = t
  WHERE actor_id = p_actor AND task_id = p_task AND round = p_round;

  ledger_status := CASE
    WHEN p_outcome = 'UNKNOWN_OUTCOME' THEN 'UNKNOWN'
    WHEN p_actual_tokens IS NOT NULL AND p_actual_tokens >= 0 THEN 'SETTLED'
    WHEN rd.submission_state = 'NOT_SUBMITTED' THEN 'RELEASED'
    ELSE 'UNKNOWN'
  END;
  UPDATE cluster_db_plugin.chat_ai_quota_ledger
  SET status = ledger_status,
      actual_tokens = CASE WHEN ledger_status = 'SETTLED' THEN p_actual_tokens ELSE actual_tokens END,
      settled_at = t
  WHERE actor_id = p_actor AND operation_id = rd.operation_id AND status = 'RESERVED';

  next_task_state := CASE
    WHEN p_outcome = 'COMPLETE' THEN 'COMPLETED'
    WHEN p_outcome = 'FAILED' THEN 'FAILED'
    WHEN p_outcome = 'CANCELLED' THEN 'CANCELLED'
    WHEN p_outcome = 'UNKNOWN_OUTCOME' THEN 'UNKNOWN_OUTCOME'
    ELSE row.state
  END;
  UPDATE cluster_db_plugin.chat_ai_tasks
  SET state = next_task_state,
      error_code = CASE WHEN next_task_state='UNKNOWN_OUTCOME' THEN coalesce(p_error_code,'UNKNOWN_OUTCOME') WHEN next_task_state='FAILED' THEN p_error_code WHEN next_task_state='CANCELLED' THEN 'CANCELLED' ELSE error_code END,
      submission_state = CASE WHEN p_outcome = 'UNKNOWN_OUTCOME' THEN 'UNKNOWN' ELSE 'NOT_SUBMITTED' END,
      credential_ref = CASE WHEN next_task_state IN ('COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME') THEN NULL ELSE credential_ref END,
      terminal_at = CASE WHEN next_task_state IN ('COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME') THEN t ELSE terminal_at END,
      updated_at = t
  WHERE actor_id = p_actor AND task_id = p_task;
  RETURN jsonb_build_object('settled', true, 'idempotent', false, 'state', next_task_state, 'ledgerStatus', ledger_status);
END $$;

CREATE FUNCTION cluster_db_plugin.chat_task_finish_round_events(
 p_instance uuid,p_actor uuid,p_task uuid,p_owner uuid,p_epoch bigint,
 p_round integer,p_outcome text,p_usage jsonb,p_actual_tokens bigint,p_error_code text,p_events jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb; final_events jsonb; final_state text;
BEGIN
 result:=cluster_db_plugin.chat_task_finish_round(p_instance,p_actor,p_task,p_owner,p_epoch,p_round,p_outcome,p_usage,p_actual_tokens,p_error_code);
 IF result->>'settled'='true' AND NOT coalesce((result->>'idempotent')::boolean,false) THEN
   final_state:=result->>'state';
   -- Runtime proposes delta/usage/error payloads. Only the DB's committed
   -- state determines the terminal event; never publish a stale success.
   final_events:=coalesce(p_events,'[]'::jsonb);
   IF jsonb_typeof(final_events)<>'array' OR jsonb_array_length(final_events)>255 OR EXISTS(SELECT 1 FROM jsonb_array_elements(final_events)e WHERE e->>'type'='terminal') THEN
      RAISE EXCEPTION 'CHAT_INPUT_INVALID' USING ERRCODE='P0001';
   END IF;
   IF final_state IN ('COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME') THEN
     final_events:=final_events||jsonb_build_array(jsonb_build_object('type','terminal','payload',jsonb_build_object('status',final_state,'round',p_round,'errorCode',CASE WHEN final_state='UNKNOWN_OUTCOME' THEN coalesce(p_error_code,'UNKNOWN_OUTCOME') WHEN final_state='CANCELLED' THEN 'CANCELLED' ELSE p_error_code END)));
   END IF;
   PERFORM cluster_db_plugin.chat_task_append_events(p_instance,p_actor,p_task,p_owner,p_epoch,final_events);
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION cluster_db_plugin.chat_task_finish_round_events(uuid,uuid,uuid,uuid,bigint,integer,text,jsonb,bigint,text,jsonb) FROM PUBLIC;


CREATE OR REPLACE FUNCTION cluster_db_plugin.chat_task_sweep(
  p_instance uuid, p_retention_ms bigint
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  t timestamptz := clock_timestamp();
  quarantined integer := 0;
  purged integer := 0;
  eff_ret bigint := GREATEST(60000, LEAST(coalesce(p_retention_ms, 86400000), 2592000000));
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  -- Stale paid or legacy unmarked in-flight rounds are never replayed/refunded.
  WITH stalled AS (
    UPDATE cluster_db_plugin.chat_ai_tasks tsk SET state='UNKNOWN_OUTCOME',error_code='UNKNOWN_OUTCOME',credential_ref=NULL,lease_owner=NULL,lease_until=NULL,terminal_at=t,updated_at=t
    WHERE tsk.state IN ('RUNNING','CANCELLING','PAUSING') AND (tsk.expires_at<=t OR (tsk.lease_until IS NOT NULL AND tsk.lease_until<=t AND
      (tsk.submission_state IN ('SUBMITTED','UNKNOWN') OR EXISTS(SELECT 1 FROM cluster_db_plugin.chat_ai_rounds r WHERE r.actor_id=tsk.actor_id AND r.task_id=tsk.task_id AND r.state='IN_FLIGHT'))))
    RETURNING actor_id,task_id
  ), affected_rounds AS (
    UPDATE cluster_db_plugin.chat_ai_rounds r SET state='UNKNOWN_OUTCOME',submission_state='UNKNOWN',finished_at=t
    FROM stalled s WHERE r.actor_id=s.actor_id AND r.task_id=s.task_id AND r.state='IN_FLIGHT' RETURNING r.actor_id,r.operation_id
  ), affected_ledger AS (
    UPDATE cluster_db_plugin.chat_ai_quota_ledger q SET status='UNKNOWN',settled_at=t
    FROM affected_rounds r WHERE q.actor_id=r.actor_id AND q.operation_id=r.operation_id AND q.status='RESERVED' RETURNING 1
  ) SELECT count(*) INTO quarantined FROM stalled;
  UPDATE cluster_db_plugin.chat_ai_tasks SET state='FAILED',error_code='AI_TASK_EXPIRED',credential_ref=NULL,lease_owner=NULL,lease_until=NULL,terminal_at=t,updated_at=t
  WHERE state IN ('QUEUED','PAUSED','WAITING_FOREGROUND') AND expires_at<=t;
  WITH old_rows AS (
    DELETE FROM cluster_db_plugin.chat_ai_tasks
    WHERE state IN ('COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME')
      AND terminal_at IS NOT NULL AND terminal_at < t - eff_ret * interval '1 millisecond'
    RETURNING 1
  ) SELECT count(*) INTO purged FROM old_rows;
  RETURN jsonb_build_object('quarantined', quarantined, 'purged', purged);
END $$;


-- Reject stale checkpoint writers.
CREATE OR REPLACE FUNCTION cluster_db_plugin.chat_task_checkpoint(
  p_instance uuid, p_actor uuid, p_task uuid, p_owner uuid, p_epoch bigint,
  p_expected_version bigint, p_checkpoint jsonb, p_continuation_digest text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  row cluster_db_plugin.chat_ai_tasks%ROWTYPE;
  t timestamptz := clock_timestamp();
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_checkpoint IS NOT NULL AND octet_length(p_checkpoint::text) > 131072 THEN
    RAISE EXCEPTION 'CHAT_INPUT_INVALID' USING ERRCODE='P0001';
  END IF;
  SELECT * INTO row FROM cluster_db_plugin.chat_ai_tasks
  WHERE actor_id = p_actor AND task_id = p_task FOR UPDATE;
  IF NOT FOUND OR row.lease_owner IS DISTINCT FROM p_owner OR row.lease_epoch IS DISTINCT FROM p_epoch
    OR row.state <> 'RUNNING' OR row.lease_until IS NULL OR row.lease_until<=t OR row.expires_at<=t
  THEN RAISE EXCEPTION 'RUNTIME_FENCE_REJECTED' USING ERRCODE='P0001'; END IF;
  IF row.checkpoint_version IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'CHAT_CHECKPOINT_CONFLICT' USING ERRCODE='P0001';
  END IF;
  UPDATE cluster_db_plugin.chat_ai_tasks
  SET checkpoint = p_checkpoint,
      checkpoint_version = checkpoint_version + 1,
      continuation_digest = coalesce(p_continuation_digest, continuation_digest),
      updated_at = t
  WHERE actor_id = p_actor AND task_id = p_task
  RETURNING * INTO row;
  RETURN cluster_db_plugin.chat_task_json(row);
END $$;

-- An unsubmitted cancellation releases only the proven unsubmitted reservation
-- atomically, including the terminal notification. Submitted/unknown work stays fenced.
CREATE OR REPLACE FUNCTION cluster_db_plugin.chat_task_cancel(
 p_instance uuid,p_actor uuid,p_task uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r cluster_db_plugin.chat_ai_tasks%ROWTYPE; t timestamptz:=clock_timestamp();
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 SELECT * INTO r FROM cluster_db_plugin.chat_ai_tasks WHERE actor_id=p_actor AND task_id=p_task FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('cancelled',false,'reason','NOT_FOUND');END IF;
 IF r.state IN ('COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME') THEN
   RETURN jsonb_build_object('cancelled',r.state='CANCELLED','state',r.state,'idempotent',true);
 END IF;
 IF r.submission_state IN ('SUBMITTED','UNKNOWN') OR EXISTS(SELECT 1 FROM cluster_db_plugin.chat_ai_rounds x WHERE x.actor_id=p_actor AND x.task_id=p_task AND x.state='IN_FLIGHT' AND x.submission_state<>'NOT_SUBMITTED') THEN
  UPDATE cluster_db_plugin.chat_ai_tasks SET state='CANCELLING',credential_ref=NULL,error_code='CANCELLED',updated_at=t WHERE actor_id=p_actor AND task_id=p_task RETURNING * INTO r;
 ELSE
  UPDATE cluster_db_plugin.chat_ai_quota_ledger q SET status='RELEASED',settled_at=t
  FROM cluster_db_plugin.chat_ai_rounds x WHERE x.actor_id=p_actor AND x.task_id=p_task AND x.state='IN_FLIGHT' AND x.submission_state='NOT_SUBMITTED' AND q.actor_id=x.actor_id AND q.operation_id=x.operation_id AND q.status='RESERVED';
  UPDATE cluster_db_plugin.chat_ai_rounds SET state='CANCELLED',finished_at=t WHERE actor_id=p_actor AND task_id=p_task AND state='IN_FLIGHT' AND submission_state='NOT_SUBMITTED';
  INSERT INTO cluster_db_plugin.chat_ai_events(actor_id,task_id,seq,event_type,payload,created_at)
  VALUES(p_actor,p_task,r.last_event_seq+1,'terminal',jsonb_build_object('status','CANCELLED','errorCode','CANCELLED'),t);
  UPDATE cluster_db_plugin.chat_ai_tasks SET state='CANCELLED',credential_ref=NULL,error_code='CANCELLED',terminal_at=t,updated_at=t,last_event_seq=last_event_seq+1 WHERE actor_id=p_actor AND task_id=p_task RETURNING * INTO r;
 END IF;
 RETURN jsonb_build_object('cancelled',true,'state',r.state,'task',cluster_db_plugin.chat_task_json(r));
END $$;

CREATE OR REPLACE FUNCTION cluster_db_plugin.chat_task_transition(
 p_instance uuid,p_actor uuid,p_task uuid,p_owner uuid,p_epoch bigint,p_to_state text,p_error_code text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r cluster_db_plugin.chat_ai_tasks%ROWTYPE; t timestamptz:=clock_timestamp();
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 SELECT * INTO r FROM cluster_db_plugin.chat_ai_tasks WHERE actor_id=p_actor AND task_id=p_task FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CHAT_TASK_NOT_FOUND' USING ERRCODE='P0001';END IF;
 IF r.state IN ('COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME') THEN RETURN cluster_db_plugin.chat_task_json(r);END IF;
 IF p_owner IS NULL OR r.lease_owner IS DISTINCT FROM p_owner OR r.lease_epoch IS DISTINCT FROM p_epoch OR r.lease_until IS NULL OR r.lease_until<=t OR r.state<>'RUNNING' THEN RAISE EXCEPTION 'RUNTIME_FENCE_REJECTED' USING ERRCODE='P0001';END IF;
 IF p_to_state NOT IN ('FAILED','CANCELLED','UNKNOWN_OUTCOME') OR EXISTS(SELECT 1 FROM cluster_db_plugin.chat_ai_rounds x WHERE x.actor_id=p_actor AND x.task_id=p_task AND x.state='IN_FLIGHT') THEN RAISE EXCEPTION 'CHAT_INPUT_INVALID' USING ERRCODE='P0001';END IF;
 INSERT INTO cluster_db_plugin.chat_ai_events(actor_id,task_id,seq,event_type,payload,created_at)
 VALUES(p_actor,p_task,r.last_event_seq+1,'terminal',jsonb_build_object('status',p_to_state,'errorCode',p_error_code),t);
 UPDATE cluster_db_plugin.chat_ai_tasks SET state=p_to_state,error_code=p_error_code,credential_ref=NULL,terminal_at=t,updated_at=t,last_event_seq=last_event_seq+1 WHERE actor_id=p_actor AND task_id=p_task RETURNING * INTO r;
 RETURN cluster_db_plugin.chat_task_json(r);
END $$;
