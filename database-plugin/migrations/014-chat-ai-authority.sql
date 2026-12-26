-- DB02 control node only (v14). Authoritative Chat/AI task, round, event buffer,
-- quota ledger, and cross-isolate provider metrics rollup.
-- Prior migrations 001..013 remain byte-identical. DB01 (v5) and DB03 (v5) do not install this.

CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_scheduler_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF p_instance IS NULL OR NOT EXISTS(
    SELECT 1 FROM cluster_db_plugin.identity() n
    WHERE n.cluster_id='DB02' AND n.node_id='DB02-01' AND n.instance_id=p_instance AND n.schema_version=14
  ) THEN RAISE EXCEPTION 'SCHEDULER_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;

CREATE TABLE cluster_db_plugin.chat_ai_tasks (
  actor_id uuid NOT NULL,
  task_id uuid NOT NULL,
  room_id text NOT NULL CHECK (char_length(room_id) BETWEEN 1 AND 128),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 128),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  state text NOT NULL CHECK (state IN ('QUEUED','RUNNING','WAITING_FOREGROUND','PAUSING','PAUSED','CANCELLING','COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME')),
  runtime_id text,
  lease_owner uuid,
  lease_epoch bigint NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),
  lease_until timestamptz,
  snapshot jsonb NOT NULL CHECK (octet_length(snapshot::text) <= 65536),
  continuation_digest text,
  rounds integer NOT NULL DEFAULT 0 CHECK (rounds >= 0),
  tools integer NOT NULL DEFAULT 0 CHECK (tools >= 0),
  last_event_seq bigint NOT NULL DEFAULT 0 CHECK (last_event_seq >= 0),
  checkpoint jsonb CHECK (checkpoint IS NULL OR octet_length(checkpoint::text) <= 131072),
  checkpoint_version bigint NOT NULL DEFAULT 0 CHECK (checkpoint_version >= 0),
  credential_ref text,
  submission_state text NOT NULL DEFAULT 'NOT_SUBMITTED' CHECK (submission_state IN ('NOT_SUBMITTED','SUBMITTED','UNKNOWN')),
  error_code text CHECK (error_code IS NULL OR error_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  terminal_at timestamptz,
  PRIMARY KEY (actor_id, task_id),
  UNIQUE (actor_id, idempotency_key)
);
CREATE INDEX chat_ai_tasks_claim_idx ON cluster_db_plugin.chat_ai_tasks(state, lease_until, created_at)
  WHERE state IN ('QUEUED','RUNNING');
CREATE INDEX chat_ai_tasks_actor_state_idx ON cluster_db_plugin.chat_ai_tasks(actor_id, state, expires_at);

CREATE TABLE cluster_db_plugin.chat_ai_rounds (
  actor_id uuid NOT NULL,
  task_id uuid NOT NULL,
  round integer NOT NULL CHECK (round >= 1),
  request_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  provider_id text NOT NULL,
  runtime_id text,
  submission_state text NOT NULL DEFAULT 'NOT_SUBMITTED' CHECK (submission_state IN ('NOT_SUBMITTED','SUBMITTED','UNKNOWN')),
  provider_request_id text,
  state text NOT NULL CHECK (state IN ('PENDING','IN_FLIGHT','READY','COMPLETE','FAILED','CANCELLED','UNKNOWN_OUTCOME')),
  request_bytes bigint NOT NULL DEFAULT 0 CHECK (request_bytes >= 0),
  usage jsonb,
  reserved_tokens bigint NOT NULL DEFAULT 0 CHECK (reserved_tokens >= 0),
  actual_tokens bigint CHECK (actual_tokens IS NULL OR actual_tokens >= 0),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  PRIMARY KEY (actor_id, task_id, round),
  UNIQUE (actor_id, operation_id),
  FOREIGN KEY (actor_id, task_id) REFERENCES cluster_db_plugin.chat_ai_tasks(actor_id, task_id) ON DELETE CASCADE
);

CREATE TABLE cluster_db_plugin.chat_ai_events (
  actor_id uuid NOT NULL,
  task_id uuid NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  event_type text NOT NULL CHECK (event_type IN ('delta','tool','usage','snapshot','progress','error','terminal','heartbeat')),
  payload jsonb NOT NULL CHECK (octet_length(payload::text) <= 65536),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (actor_id, task_id, seq),
  FOREIGN KEY (actor_id, task_id) REFERENCES cluster_db_plugin.chat_ai_tasks(actor_id, task_id) ON DELETE CASCADE
);

CREATE TABLE cluster_db_plugin.chat_ai_quota_ledger (
  actor_id uuid NOT NULL,
  day_utc date NOT NULL,
  operation_id uuid NOT NULL,
  reserved_tokens bigint NOT NULL DEFAULT 0 CHECK (reserved_tokens >= 0),
  actual_tokens bigint CHECK (actual_tokens IS NULL OR actual_tokens >= 0),
  status text NOT NULL CHECK (status IN ('RESERVED','SETTLED','UNKNOWN','RELEASED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  settled_at timestamptz,
  PRIMARY KEY (actor_id, operation_id)
);
CREATE INDEX chat_ai_quota_ledger_day_idx ON cluster_db_plugin.chat_ai_quota_ledger(actor_id, day_utc, status);

CREATE TABLE cluster_db_plugin.chat_ai_provider_metrics (
  service_id text PRIMARY KEY CHECK (service_id ~ '^[a-z][a-z0-9._-]{0,95}$'),
  window_started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  requests bigint NOT NULL DEFAULT 0 CHECK (requests >= 0),
  errors bigint NOT NULL DEFAULT 0 CHECK (errors >= 0),
  latency_sum_ms bigint NOT NULL DEFAULT 0 CHECK (latency_sum_ms >= 0),
  latency_samples jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'UNKNOWN' CHECK (status IN ('HEALTHY','DEGRADED','UNAVAILABLE','DISABLED','UNCONFIGURED','UNKNOWN')),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION cluster_db_plugin.chat_task_json(t cluster_db_plugin.chat_ai_tasks)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object(
    'actorId', t.actor_id,
    'taskId', t.task_id,
    'roomId', t.room_id,
    'idempotencyKey', t.idempotency_key,
    'state', t.state,
    'runtimeId', t.runtime_id,
    'leaseOwner', t.lease_owner,
    'leaseEpoch', t.lease_epoch::text,
    'leaseUntil', t.lease_until,
    'snapshot', t.snapshot,
    'continuationDigest', t.continuation_digest,
    'rounds', t.rounds,
    'tools', t.tools,
    'lastEventSeq', t.last_event_seq::text,
    'checkpoint', t.checkpoint,
    'checkpointVersion', t.checkpoint_version::text,
    'hasCredentialRef', (t.credential_ref IS NOT NULL),
    'submissionState', t.submission_state,
    'errorCode', t.error_code,
    'expiresAt', t.expires_at,
    'createdAt', t.created_at,
    'updatedAt', t.updated_at,
    'terminalAt', t.terminal_at
  )
$$;

-- 1. Idempotent task submit (returns existing task on matching idempotency_key+request_hash).
CREATE FUNCTION cluster_db_plugin.chat_task_submit(
  p_instance uuid, p_actor uuid, p_task uuid, p_room text, p_idempotency_key text,
  p_request_hash text, p_snapshot jsonb, p_credential_ref text, p_ttl_ms bigint
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  row cluster_db_plugin.chat_ai_tasks%ROWTYPE;
  t timestamptz := clock_timestamp();
  eff_ttl bigint;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_actor IS NULL OR p_task IS NULL OR p_room IS NULL OR char_length(p_room) NOT BETWEEN 1 AND 128
    OR p_idempotency_key IS NULL OR char_length(p_idempotency_key) NOT BETWEEN 1 AND 128
    OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
    OR p_snapshot IS NULL OR octet_length(p_snapshot::text) > 65536
    OR p_ttl_ms IS NULL OR p_ttl_ms <= 0
  THEN RAISE EXCEPTION 'CHAT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
  eff_ttl := LEAST(p_ttl_ms, 86400000);
  INSERT INTO cluster_db_plugin.chat_ai_tasks(
    actor_id, task_id, room_id, idempotency_key, request_hash, state,
    snapshot, credential_ref, expires_at, created_at, updated_at
  ) VALUES (
    p_actor, p_task, p_room, p_idempotency_key, p_request_hash, 'QUEUED',
    p_snapshot, p_credential_ref, t + eff_ttl * interval '1 millisecond', t, t
  )
  ON CONFLICT (actor_id, idempotency_key) DO NOTHING
  RETURNING * INTO row;
  IF FOUND THEN
    RETURN cluster_db_plugin.chat_task_json(row) || jsonb_build_object('duplicate', false);
  END IF;
  SELECT * INTO row FROM cluster_db_plugin.chat_ai_tasks
  WHERE actor_id = p_actor AND idempotency_key = p_idempotency_key;
  IF row.request_hash IS DISTINCT FROM p_request_hash THEN
    RAISE EXCEPTION 'CHAT_IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001';
  END IF;
  RETURN cluster_db_plugin.chat_task_json(row) || jsonb_build_object('duplicate', true);
END $$;

-- 2. Fenced lease claim for a task (at most one active owner).
CREATE FUNCTION cluster_db_plugin.chat_task_claim(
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
  IF row.expires_at <= t THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'EXPIRED', 'state', row.state);
  END IF;
  IF row.state = 'RUNNING' AND row.lease_until IS NOT NULL AND row.lease_until > t AND row.lease_owner IS DISTINCT FROM p_owner THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'LEASE_HELD', 'leaseEpoch', row.lease_epoch::text);
  END IF;
  IF row.state = 'RUNNING' AND row.lease_until IS NOT NULL AND row.lease_until <= t AND row.submission_state IN ('SUBMITTED','UNKNOWN') THEN
    -- Never hand out a lease for replay after an expired round whose external submission outcome is unknown.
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

-- 3. Renew lease with strict owner + epoch fencing.
CREATE FUNCTION cluster_db_plugin.chat_task_renew_lease(
  p_instance uuid, p_actor uuid, p_task uuid, p_owner uuid, p_epoch bigint, p_lease_ms integer
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  row cluster_db_plugin.chat_ai_tasks%ROWTYPE;
  t timestamptz := clock_timestamp();
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_lease_ms IS NULL OR p_lease_ms <= 0 THEN RAISE EXCEPTION 'CHAT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
  SELECT * INTO row FROM cluster_db_plugin.chat_ai_tasks
  WHERE actor_id = p_actor AND task_id = p_task FOR UPDATE;
  IF NOT FOUND OR row.lease_owner IS DISTINCT FROM p_owner OR row.lease_epoch IS DISTINCT FROM p_epoch
    OR row.state IN ('COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME')
    OR row.lease_until IS NULL OR row.lease_until <= t
  THEN RAISE EXCEPTION 'RUNTIME_FENCE_REJECTED' USING ERRCODE='P0001'; END IF;
  UPDATE cluster_db_plugin.chat_ai_tasks
  SET lease_until = t + LEAST(p_lease_ms, 900000) * interval '1 millisecond', updated_at = t
  WHERE actor_id = p_actor AND task_id = p_task
  RETURNING * INTO row;
  RETURN cluster_db_plugin.chat_task_json(row);
END $$;

-- 4. Fenced checkpoint CAS update.
CREATE FUNCTION cluster_db_plugin.chat_task_checkpoint(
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
    OR row.state IN ('COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME')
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

-- 5. Batched event append with strictly monotonic per-task seq.
CREATE FUNCTION cluster_db_plugin.chat_task_append_events(
  p_instance uuid, p_actor uuid, p_task uuid, p_owner uuid, p_epoch bigint, p_events jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  row cluster_db_plugin.chat_ai_tasks%ROWTYPE;
  item jsonb;
  next_seq bigint;
  appended integer := 0;
  t timestamptz := clock_timestamp();
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_events IS NULL OR jsonb_typeof(p_events) <> 'array' OR jsonb_array_length(p_events) > 256 THEN
    RAISE EXCEPTION 'CHAT_INPUT_INVALID' USING ERRCODE='P0001';
  END IF;
  SELECT * INTO row FROM cluster_db_plugin.chat_ai_tasks
  WHERE actor_id = p_actor AND task_id = p_task FOR UPDATE;
  IF NOT FOUND OR row.lease_owner IS DISTINCT FROM p_owner OR row.lease_epoch IS DISTINCT FROM p_epoch THEN
    RAISE EXCEPTION 'RUNTIME_FENCE_REJECTED' USING ERRCODE='P0001';
  END IF;
  next_seq := row.last_event_seq;
  FOR item IN SELECT * FROM jsonb_array_elements(p_events) LOOP
    next_seq := next_seq + 1;
    INSERT INTO cluster_db_plugin.chat_ai_events(actor_id, task_id, seq, event_type, payload, created_at)
    VALUES (
      p_actor, p_task, next_seq,
      CASE WHEN item->>'type' IN ('delta','tool','usage','snapshot','progress','error','terminal','heartbeat')
           THEN item->>'type' ELSE 'progress' END,
      coalesce(item->'payload', '{}'::jsonb),
      t
    );
    appended := appended + 1;
  END LOOP;
  UPDATE cluster_db_plugin.chat_ai_tasks
  SET last_event_seq = next_seq, updated_at = t
  WHERE actor_id = p_actor AND task_id = p_task;
  RETURN jsonb_build_object('appended', appended, 'lastEventSeq', next_seq::text);
END $$;

-- 6. Atomic round admission + quota reservation (single authoritative writer).
CREATE FUNCTION cluster_db_plugin.chat_task_begin_round(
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
    OR row.state IN ('COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME','CANCELLING')
  THEN RAISE EXCEPTION 'RUNTIME_FENCE_REJECTED' USING ERRCODE='P0001'; END IF;
  IF EXISTS(SELECT 1 FROM cluster_db_plugin.chat_ai_rounds WHERE actor_id = p_actor AND operation_id = p_operation_id) THEN
    RETURN jsonb_build_object('decision', 'DUPLICATE_REQUEST');
  END IF;
  SELECT count(*) INTO active_count FROM cluster_db_plugin.chat_ai_tasks
  WHERE actor_id = p_actor AND task_id <> p_task AND state = 'RUNNING' AND expires_at > t;
  IF active_count >= GREATEST(1, p_max_active) THEN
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

-- 7. Record irreversible SUBMITTED intent right before external paid inference fetch.
CREATE FUNCTION cluster_db_plugin.chat_task_mark_submitted(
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
  IF NOT FOUND OR row.lease_owner IS DISTINCT FROM p_owner OR row.lease_epoch IS DISTINCT FROM p_epoch THEN
    RAISE EXCEPTION 'RUNTIME_FENCE_REJECTED' USING ERRCODE='P0001';
  END IF;
  UPDATE cluster_db_plugin.chat_ai_rounds
  SET submission_state = 'SUBMITTED', provider_request_id = coalesce(p_provider_request_id, provider_request_id)
  WHERE actor_id = p_actor AND task_id = p_task AND round = p_round;
  UPDATE cluster_db_plugin.chat_ai_tasks
  SET submission_state = 'SUBMITTED', updated_at = t
  WHERE actor_id = p_actor AND task_id = p_task;
  RETURN jsonb_build_object('ok', true, 'submissionState', 'SUBMITTED');
END $$;

-- 8. Single-settlement round completion (never double-settles, never falsely refunds UNKNOWN).
CREATE FUNCTION cluster_db_plugin.chat_task_finish_round(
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
      error_code = CASE WHEN next_task_state IN ('FAILED','UNKNOWN_OUTCOME') THEN p_error_code ELSE error_code END,
      submission_state = CASE WHEN p_outcome = 'UNKNOWN_OUTCOME' THEN 'UNKNOWN' ELSE 'NOT_SUBMITTED' END,
      credential_ref = CASE WHEN next_task_state IN ('COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME') THEN NULL ELSE credential_ref END,
      terminal_at = CASE WHEN next_task_state IN ('COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME') THEN t ELSE terminal_at END,
      updated_at = t
  WHERE actor_id = p_actor AND task_id = p_task;
  RETURN jsonb_build_object('settled', true, 'idempotent', false, 'state', next_task_state, 'ledgerStatus', ledger_status);
END $$;

-- 9. Controlled state transition with fence & terminal immutability.
CREATE FUNCTION cluster_db_plugin.chat_task_transition(
  p_instance uuid, p_actor uuid, p_task uuid, p_owner uuid, p_epoch bigint,
  p_to_state text, p_error_code text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  row cluster_db_plugin.chat_ai_tasks%ROWTYPE;
  t timestamptz := clock_timestamp();
  terminal boolean;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_to_state NOT IN ('QUEUED','RUNNING','WAITING_FOREGROUND','PAUSING','PAUSED','CANCELLING','COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME') THEN
    RAISE EXCEPTION 'CHAT_INPUT_INVALID' USING ERRCODE='P0001';
  END IF;
  SELECT * INTO row FROM cluster_db_plugin.chat_ai_tasks
  WHERE actor_id = p_actor AND task_id = p_task FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CHAT_TASK_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF row.state IN ('COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME') THEN
    RETURN cluster_db_plugin.chat_task_json(row);
  END IF;
  IF p_owner IS NOT NULL AND (row.lease_owner IS DISTINCT FROM p_owner OR row.lease_epoch IS DISTINCT FROM p_epoch) THEN
    RAISE EXCEPTION 'RUNTIME_FENCE_REJECTED' USING ERRCODE='P0001';
  END IF;
  terminal := p_to_state IN ('COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME');
  UPDATE cluster_db_plugin.chat_ai_tasks
  SET state = p_to_state,
      error_code = coalesce(p_error_code, error_code),
      credential_ref = CASE WHEN terminal THEN NULL ELSE credential_ref END,
      lease_owner = CASE WHEN terminal OR p_to_state IN ('PAUSED','WAITING_FOREGROUND','QUEUED') THEN NULL ELSE lease_owner END,
      lease_until = CASE WHEN terminal OR p_to_state IN ('PAUSED','WAITING_FOREGROUND','QUEUED') THEN NULL ELSE lease_until END,
      terminal_at = CASE WHEN terminal THEN t ELSE terminal_at END,
      updated_at = t
  WHERE actor_id = p_actor AND task_id = p_task
  RETURNING * INTO row;
  RETURN cluster_db_plugin.chat_task_json(row);
END $$;

-- 10. Actor-scoped cancel (wipes temporary BYOK credential ref immediately).
CREATE FUNCTION cluster_db_plugin.chat_task_cancel(
  p_instance uuid, p_actor uuid, p_task uuid
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  row cluster_db_plugin.chat_ai_tasks%ROWTYPE;
  t timestamptz := clock_timestamp();
  next_state text;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  SELECT * INTO row FROM cluster_db_plugin.chat_ai_tasks
  WHERE actor_id = p_actor AND task_id = p_task FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('cancelled', false, 'reason', 'NOT_FOUND'); END IF;
  IF row.state IN ('COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME') THEN
    RETURN jsonb_build_object('cancelled', row.state = 'CANCELLED', 'state', row.state, 'idempotent', true);
  END IF;
  next_state := CASE WHEN row.submission_state = 'SUBMITTED' THEN 'CANCELLING' ELSE 'CANCELLED' END;
  UPDATE cluster_db_plugin.chat_ai_tasks
  SET state = next_state,
      credential_ref = NULL,
      error_code = 'CANCELLED',
      terminal_at = CASE WHEN next_state = 'CANCELLED' THEN t ELSE terminal_at END,
      updated_at = t
  WHERE actor_id = p_actor AND task_id = p_task
  RETURNING * INTO row;
  RETURN jsonb_build_object('cancelled', true, 'state', row.state, 'task', cluster_db_plugin.chat_task_json(row));
END $$;

-- 11. Read authoritative task (actor-scoped).
CREATE FUNCTION cluster_db_plugin.chat_task_read(
  p_instance uuid, p_actor uuid, p_task uuid
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE row cluster_db_plugin.chat_ai_tasks%ROWTYPE;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  SELECT * INTO row FROM cluster_db_plugin.chat_ai_tasks WHERE actor_id = p_actor AND task_id = p_task;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN cluster_db_plugin.chat_task_json(row);
END $$;

-- 12. Cursor-paginated event replay (actor-scoped).
CREATE FUNCTION cluster_db_plugin.chat_task_events(
  p_instance uuid, p_actor uuid, p_task uuid, p_after_seq bigint, p_limit integer
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  row cluster_db_plugin.chat_ai_tasks%ROWTYPE;
  cap integer := GREATEST(1, LEAST(coalesce(p_limit, 100), 500));
  min_seq bigint;
  ev jsonb;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  SELECT * INTO row FROM cluster_db_plugin.chat_ai_tasks WHERE actor_id = p_actor AND task_id = p_task;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT min(seq) INTO min_seq FROM cluster_db_plugin.chat_ai_events WHERE actor_id = p_actor AND task_id = p_task;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'schemaVersion', 1, 'taskId', e.task_id, 'seq', e.seq, 'type', e.event_type,
    'time', (extract(epoch from e.created_at) * 1000)::bigint, 'payload', e.payload
  ) ORDER BY e.seq), '[]'::jsonb)
  INTO ev
  FROM (
    SELECT task_id, seq, event_type, created_at, payload
    FROM cluster_db_plugin.chat_ai_events
    WHERE actor_id = p_actor AND task_id = p_task AND seq > coalesce(p_after_seq, 0)
    ORDER BY seq ASC
    LIMIT cap + 1
  ) e;
  RETURN jsonb_build_object(
    'taskId', p_task,
    'status', row.state,
    'terminal', row.state IN ('COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME'),
    'firstSeq', coalesce(min_seq, 0),
    'lastEventSeq', row.last_event_seq::text,
    'events', CASE WHEN jsonb_array_length(ev) > cap THEN (SELECT jsonb_agg(x) FROM (SELECT x FROM jsonb_array_elements(ev) WITH ORDINALITY t(x, ord) WHERE ord <= cap) s) ELSE ev END,
    'hasMore', jsonb_array_length(ev) > cap,
    'requiresSnapshot', coalesce(p_after_seq, 0) > 0 AND min_seq IS NOT NULL AND min_seq > coalesce(p_after_seq, 0) + 1
  );
END $$;

-- 13. Daily authoritative usage total for an actor (includes UNKNOWN reservations).
CREATE FUNCTION cluster_db_plugin.chat_task_usage(
  p_instance uuid, p_actor uuid
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  today_utc date := (clock_timestamp() AT TIME ZONE 'UTC')::date;
  used_tokens bigint;
  unknown_count bigint;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  SELECT coalesce(sum(CASE WHEN status = 'SETTLED' THEN coalesce(actual_tokens, 0) WHEN status IN ('RESERVED','UNKNOWN') THEN reserved_tokens ELSE 0 END), 0)::bigint,
         count(*) FILTER (WHERE status = 'UNKNOWN')::bigint
  INTO used_tokens, unknown_count
  FROM cluster_db_plugin.chat_ai_quota_ledger
  WHERE actor_id = p_actor AND day_utc = today_utc;
  RETURN jsonb_build_object('dayUtc', today_utc::text, 'usedTokens', used_tokens::text, 'unknownReservations', unknown_count::text);
END $$;

-- 14. Bounded sweep: quarantine expired RUNNING unknown tasks & purge expired terminal rows.
CREATE FUNCTION cluster_db_plugin.chat_task_sweep(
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
  WITH stalled AS (
    UPDATE cluster_db_plugin.chat_ai_tasks
    SET state = 'UNKNOWN_OUTCOME', error_code = 'UNKNOWN_OUTCOME', credential_ref = NULL,
        lease_owner = NULL, lease_until = NULL, terminal_at = t, updated_at = t
    WHERE state = 'RUNNING' AND (expires_at <= t OR (lease_until IS NOT NULL AND lease_until <= t AND submission_state IN ('SUBMITTED','UNKNOWN')))
    RETURNING 1
  ) SELECT count(*) INTO quarantined FROM stalled;
  WITH old_rows AS (
    DELETE FROM cluster_db_plugin.chat_ai_tasks
    WHERE state IN ('COMPLETED','FAILED','CANCELLED','UNKNOWN_OUTCOME')
      AND terminal_at IS NOT NULL AND terminal_at < t - eff_ret * interval '1 millisecond'
    RETURNING 1
  ) SELECT count(*) INTO purged FROM old_rows;
  RETURN jsonb_build_object('quarantined', quarantined, 'purged', purged);
END $$;

-- 15. Cross-isolate provider metrics rollup record (bounded window).
CREATE FUNCTION cluster_db_plugin.chat_provider_metrics_record(
  p_instance uuid, p_service_id text, p_ok boolean, p_latency_ms integer, p_status text
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  t timestamptz := clock_timestamp();
  lat integer := GREATEST(0, LEAST(coalesce(p_latency_ms, 0), 600000));
  st text := CASE WHEN p_status IN ('HEALTHY','DEGRADED','UNAVAILABLE','DISABLED','UNCONFIGURED','UNKNOWN') THEN p_status ELSE 'UNKNOWN' END;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_service_id IS NULL OR p_service_id !~ '^[a-z][a-z0-9._-]{0,95}$' THEN
    RAISE EXCEPTION 'CHAT_INPUT_INVALID' USING ERRCODE='P0001';
  END IF;
  INSERT INTO cluster_db_plugin.chat_ai_provider_metrics(service_id, window_started_at, requests, errors, latency_sum_ms, latency_samples, status, updated_at)
  VALUES (p_service_id, t, 1, CASE WHEN p_ok THEN 0 ELSE 1 END, lat, jsonb_build_array(lat), st, t)
  ON CONFLICT (service_id) DO UPDATE SET
    requests = cluster_db_plugin.chat_ai_provider_metrics.requests + 1,
    errors = cluster_db_plugin.chat_ai_provider_metrics.errors + CASE WHEN p_ok THEN 0 ELSE 1 END,
    latency_sum_ms = cluster_db_plugin.chat_ai_provider_metrics.latency_sum_ms + lat,
    latency_samples = (
      SELECT coalesce(jsonb_agg(v), '[]'::jsonb)
      FROM (
        SELECT v FROM jsonb_array_elements(cluster_db_plugin.chat_ai_provider_metrics.latency_samples || jsonb_build_array(lat)) WITH ORDINALITY a(v, ord)
        ORDER BY ord DESC LIMIT 64
      ) trimmed
    ),
    status = st,
    updated_at = t;
END $$;

-- 16. Cross-isolate provider metrics read.
CREATE FUNCTION cluster_db_plugin.chat_provider_metrics_list(
  p_instance uuid
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'serviceId', service_id,
      'windowStartedAt', (extract(epoch from window_started_at) * 1000)::bigint,
      'requests', requests::text,
      'errors', errors::text,
      'latencySumMs', latency_sum_ms::text,
      'latencySamples', latency_samples,
      'status', status,
      'updatedAt', (extract(epoch from updated_at) * 1000)::bigint
    ) ORDER BY service_id)
    FROM cluster_db_plugin.chat_ai_provider_metrics
  ), '[]'::jsonb);
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA cluster_db_plugin FROM PUBLIC;
