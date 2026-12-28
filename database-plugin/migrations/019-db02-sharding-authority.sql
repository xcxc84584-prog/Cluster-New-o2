-- DB02 v19: Vitess-style virtual shards, node/shard registries, transaction-level
-- authority epoch fencing, transactional shard outbox, migration tracking,
-- shard-level admin batch jobs, and co-located immutable usage bills.
-- Historical migrations 001-018 remain byte-identical.

CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_scheduler_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(
  SELECT 1 FROM cluster_db_plugin.identity() n
  WHERE n.cluster_id='DB02' AND n.node_id ~ '^DB02-[0-9]{2}$'
    AND n.instance_id=p_instance AND n.schema_version IN (19, 20)
 ) THEN RAISE EXCEPTION 'SCHEDULER_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;

CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_sync_source(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
EXCEPTION WHEN raise_exception THEN
 RAISE EXCEPTION 'SYNC_SOURCE_MISMATCH' USING ERRCODE='P0001';
END $$;

-- 1. Node Registry Extension (PR09)
CREATE TABLE cluster_db_plugin.db02_nodes (
 node_id text PRIMARY KEY CHECK(node_id ~ '^DB02-[0-9]{2}$'),
 instance_id uuid NOT NULL UNIQUE,
 binding text NOT NULL UNIQUE,
 role text NOT NULL DEFAULT 'shard' CHECK(role IN ('control-shard','shard','draining','removed')),
 lifecycle text NOT NULL DEFAULT 'ACTIVE' CHECK(lifecycle IN ('JOINING','ACTIVE','DRAINING','REMOVED')),
 schema_version integer NOT NULL DEFAULT 19 CHECK(schema_version >= 1),
 health_status text NOT NULL DEFAULT 'unknown' CHECK(health_status IN ('healthy','degraded','unhealthy','unknown')),
 capacity_weight integer NOT NULL DEFAULT 100 CHECK(capacity_weight BETWEEN 1 AND 10000),
 max_shards integer NOT NULL DEFAULT 256 CHECK(max_shards BETWEEN 1 AND 4096),
 storage_bytes bigint CHECK(storage_bytes IS NULL OR storage_bytes >= 0),
 p95_latency_ms integer CHECK(p95_latency_ms IS NULL OR p95_latency_ms >= 0),
 qps_observed numeric(12,2) CHECK(qps_observed IS NULL OR qps_observed >= 0),
 tx_load_score numeric(12,4) CHECK(tx_load_score IS NULL OR tx_load_score >= 0),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- 2. Shard Registry (PR06, PR08, PR10, PR16)
CREATE TABLE cluster_db_plugin.db02_shard_topology_revision (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 route_version bigint NOT NULL DEFAULT 1 CHECK(route_version >= 1),
 shard_count integer NOT NULL DEFAULT 64 CHECK(shard_count BETWEEN 1 AND 4096),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO cluster_db_plugin.db02_shard_topology_revision(singleton, route_version, shard_count)
VALUES(true, 1, 64) ON CONFLICT DO NOTHING;

CREATE TABLE cluster_db_plugin.db02_virtual_shards (
 shard_id integer PRIMARY KEY CHECK(shard_id >= 0 AND shard_id < 4096),
 hash_lower integer NOT NULL CHECK(hash_lower >= 0),
 hash_upper integer NOT NULL CHECK(hash_upper <= 65536 AND hash_upper > hash_lower),
 owner_node text NOT NULL REFERENCES cluster_db_plugin.db02_nodes(node_id),
 authority_epoch bigint NOT NULL DEFAULT 1 CHECK(authority_epoch >= 1),
 migration_state text NOT NULL DEFAULT 'STEADY' CHECK(migration_state IN ('STEADY','PREPARE','COPY','SYNC','VERIFY','FENCE','SWITCH','CLEANUP')),
 target_node text REFERENCES cluster_db_plugin.db02_nodes(node_id),
 migration_id uuid,
 write_fenced boolean NOT NULL DEFAULT false,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- 3. Shard-Local Write Authority & Epoch Fencing (PR16, PR17, PR28)
CREATE TABLE cluster_db_plugin.db02_shard_local_authority (
 shard_id integer PRIMARY KEY CHECK(shard_id >= 0 AND shard_id < 4096),
 authority_epoch bigint NOT NULL CHECK(authority_epoch >= 1),
 is_writable boolean NOT NULL DEFAULT true,
 capturing_outbox boolean NOT NULL DEFAULT false,
 fenced_reason text CHECK(fenced_reason IS NULL OR char_length(fenced_reason) <= 128),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Auto-register the local node (and default 64 virtual shards on DB02-01 only).
DO $$
DECLARE me record; s integer;
BEGIN
 SELECT * INTO me FROM cluster_db_plugin.identity();
 IF me.cluster_id = 'DB02' AND me.node_id ~ '^DB02-[0-9]{2}$' THEN
  INSERT INTO cluster_db_plugin.db02_nodes(node_id, instance_id, binding, role, lifecycle, schema_version, health_status)
  VALUES(
   me.node_id,
   me.instance_id,
   CASE WHEN me.node_id='DB02-01' THEN 'DATABASE_URL_3' ELSE 'DATABASE_URL_3_NODE_'||substring(me.node_id from 6) END,
   CASE WHEN me.node_id='DB02-01' THEN 'control-shard' ELSE 'shard' END,
   'ACTIVE',
   19,
   'healthy'
  ) ON CONFLICT (node_id) DO NOTHING;
  IF me.node_id = 'DB02-01' THEN
   FOR s IN 0..63 LOOP
    INSERT INTO cluster_db_plugin.db02_virtual_shards(shard_id, hash_lower, hash_upper, owner_node, authority_epoch, migration_state, write_fenced)
    VALUES(s, s*1024, (s+1)*1024, 'DB02-01', 1, 'STEADY', false)
    ON CONFLICT (shard_id) DO NOTHING;
    INSERT INTO cluster_db_plugin.db02_shard_local_authority(shard_id, authority_epoch, is_writable, capturing_outbox)
    VALUES(s, 1, true, false)
    ON CONFLICT (shard_id) DO NOTHING;
   END LOOP;
  END IF;
 END IF;
END $$;

-- 4. Unified Deterministic Shard Key Algorithm (PR07)
-- Matches pure-JS computeShardForActor(actorId, shardCount) bit-for-bit.
CREATE FUNCTION cluster_db_plugin.db02_shard_for_actor(p_actor uuid, p_shard_count integer DEFAULT 64)
RETURNS integer LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE digest bytea; bucket integer; cnt integer;
BEGIN
 IF p_actor IS NULL THEN RAISE EXCEPTION 'SHARD_KEY_INVALID' USING ERRCODE='P0001'; END IF;
 cnt := coalesce(p_shard_count, 64);
 IF cnt NOT BETWEEN 1 AND 4096 THEN RAISE EXCEPTION 'SHARD_KEY_INVALID' USING ERRCODE='P0001'; END IF;
 digest := sha256(convert_to('db02.account:' || lower(p_actor::text), 'UTF8'));
 bucket := get_byte(digest, 0) * 256 + get_byte(digest, 1);
 RETURN (bucket * cnt) / 65536;
END $$;

-- 5. Transaction-Level Authority Epoch Fencing Guard (PR17)
CREATE FUNCTION cluster_db_plugin.assert_shard_write_authority(p_actor uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_shard integer;
 v_auth cluster_db_plugin.db02_shard_local_authority%ROWTYPE;
 v_expected_text text;
 v_expected bigint;
BEGIN
 v_shard := cluster_db_plugin.db02_shard_for_actor(p_actor, 64);
 SELECT * INTO v_auth FROM cluster_db_plugin.db02_shard_local_authority
  WHERE shard_id = v_shard FOR SHARE;
 IF NOT FOUND THEN
  RAISE EXCEPTION 'SHARD_NOT_OWNED' USING ERRCODE='P0001';
 END IF;
 IF NOT v_auth.is_writable THEN
  RAISE EXCEPTION 'SHARD_WRITE_FENCED' USING ERRCODE='P0001';
 END IF;
 v_expected_text := nullif(current_setting('cluster_db02.expected_epoch', true), '');
 IF v_expected_text IS NOT NULL THEN
  IF v_expected_text !~ '^[1-9][0-9]{0,18}$' THEN
   RAISE EXCEPTION 'SHARD_AUTHORITY_STALE' USING ERRCODE='P0001';
  END IF;
  v_expected := v_expected_text::bigint;
  IF v_auth.authority_epoch IS DISTINCT FROM v_expected THEN
   RAISE EXCEPTION 'SHARD_AUTHORITY_STALE' USING ERRCODE='P0001';
  END IF;
 END IF;
 RETURN v_shard;
END $$;

-- 6. Co-located Immutable Usage Bills (PR18, PR39)
CREATE TABLE cluster_db_plugin.chat_usage_bills (
 actor_id uuid NOT NULL,
 shard_id integer NOT NULL CHECK(shard_id >= 0 AND shard_id < 4096),
 operation_id uuid NOT NULL,
 task_id uuid,
 room_id text CHECK(room_id IS NULL OR char_length(room_id) <= 128),
 provider text NOT NULL CHECK(char_length(provider) BETWEEN 1 AND 64),
 model_id text NOT NULL CHECK(char_length(model_id) BETWEEN 1 AND 192),
 rate_revision bigint,
 rate_effective_at timestamptz,
 pricing_status text NOT NULL CHECK(pricing_status IN ('PRICED','PARTIAL','UNPRICED')),
 input_tokens bigint CHECK(input_tokens IS NULL OR input_tokens >= 0),
 output_tokens bigint CHECK(output_tokens IS NULL OR output_tokens >= 0),
 cached_tokens bigint CHECK(cached_tokens IS NULL OR cached_tokens >= 0),
 cache_write_tokens bigint CHECK(cache_write_tokens IS NULL OR cache_write_tokens >= 0),
 reasoning_tokens bigint CHECK(reasoning_tokens IS NULL OR reasoning_tokens >= 0),
 total_tokens bigint CHECK(total_tokens IS NULL OR total_tokens >= 0),
 unpriced_tokens bigint NOT NULL DEFAULT 0 CHECK(unpriced_tokens >= 0),
 input_cost_usd numeric(30,12),
 output_cost_usd numeric(30,12),
 cached_cost_usd numeric(30,12),
 cache_write_cost_usd numeric(30,12),
 special_cost_usd numeric(30,12),
 total_cost_usd numeric(30,12),
 pricing_breakdown jsonb NOT NULL DEFAULT '{}'::jsonb,
 requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (actor_id, operation_id)
);
CREATE INDEX chat_usage_bills_shard_idx ON cluster_db_plugin.chat_usage_bills(shard_id, requested_at DESC);
CREATE INDEX chat_usage_bills_actor_time_idx ON cluster_db_plugin.chat_usage_bills(actor_id, requested_at DESC);

-- 7. Transactional Shard Outbox (PR22)
CREATE TABLE cluster_db_plugin.db02_shard_outbox (
 seq bigserial PRIMARY KEY,
 event_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
 shard_id integer NOT NULL CHECK(shard_id >= 0 AND shard_id < 4096),
 actor_id uuid NOT NULL,
 entity_type text NOT NULL CHECK(entity_type IN ('chat_account_policy','chat_ai_tasks','chat_ai_rounds','chat_ai_events','chat_ai_quota_ledger','chat_usage_bills')),
 entity_key text NOT NULL,
 op text NOT NULL CHECK(op IN ('UPSERT','DELETE')),
 authority_epoch bigint NOT NULL CHECK(authority_epoch >= 1),
 payload jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX db02_shard_outbox_shard_seq_idx ON cluster_db_plugin.db02_shard_outbox(shard_id, seq);

CREATE FUNCTION cluster_db_plugin.db02_capture_shard_outbox()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_row jsonb;
 v_actor uuid;
 v_shard integer;
 v_auth cluster_db_plugin.db02_shard_local_authority%ROWTYPE;
 v_key text;
 v_op text;
BEGIN
 IF current_setting('cluster_db02.suppress_outbox', true) = '1' THEN
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
 END IF;
 v_op := CASE WHEN TG_OP = 'DELETE' THEN 'DELETE' ELSE 'UPSERT' END;
 v_row := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
 v_actor := (v_row->>'actor_id')::uuid;
 IF v_actor IS NULL THEN
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
 END IF;
 v_shard := cluster_db_plugin.db02_shard_for_actor(v_actor, 64);
 SELECT * INTO v_auth FROM cluster_db_plugin.db02_shard_local_authority WHERE shard_id = v_shard;
 IF NOT FOUND OR NOT v_auth.capturing_outbox THEN
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
 END IF;
 v_key := CASE TG_TABLE_NAME
  WHEN 'chat_account_policy' THEN v_row->>'actor_id'
  WHEN 'chat_ai_tasks' THEN (v_row->>'actor_id')||':'||(v_row->>'task_id')
  WHEN 'chat_ai_rounds' THEN (v_row->>'actor_id')||':'||(v_row->>'task_id')||':'||(v_row->>'round')
  WHEN 'chat_ai_events' THEN (v_row->>'actor_id')||':'||(v_row->>'task_id')||':'||(v_row->>'seq')
  WHEN 'chat_ai_quota_ledger' THEN (v_row->>'actor_id')||':'||(v_row->>'operation_id')
  WHEN 'chat_usage_bills' THEN (v_row->>'actor_id')||':'||(v_row->>'operation_id')
  ELSE v_row->>'actor_id'
 END;
 INSERT INTO cluster_db_plugin.db02_shard_outbox(shard_id, actor_id, entity_type, entity_key, op, authority_epoch, payload)
 VALUES(v_shard, v_actor, TG_TABLE_NAME, v_key, v_op, v_auth.authority_epoch, v_row);
 RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;

CREATE TRIGGER db02_outbox_chat_account_policy AFTER INSERT OR UPDATE OR DELETE ON cluster_db_plugin.chat_account_policy
 FOR EACH ROW EXECUTE FUNCTION cluster_db_plugin.db02_capture_shard_outbox();
CREATE TRIGGER db02_outbox_chat_ai_tasks AFTER INSERT OR UPDATE OR DELETE ON cluster_db_plugin.chat_ai_tasks
 FOR EACH ROW EXECUTE FUNCTION cluster_db_plugin.db02_capture_shard_outbox();
CREATE TRIGGER db02_outbox_chat_ai_rounds AFTER INSERT OR UPDATE OR DELETE ON cluster_db_plugin.chat_ai_rounds
 FOR EACH ROW EXECUTE FUNCTION cluster_db_plugin.db02_capture_shard_outbox();
CREATE TRIGGER db02_outbox_chat_ai_events AFTER INSERT OR UPDATE OR DELETE ON cluster_db_plugin.chat_ai_events
 FOR EACH ROW EXECUTE FUNCTION cluster_db_plugin.db02_capture_shard_outbox();
CREATE TRIGGER db02_outbox_chat_ai_quota_ledger AFTER INSERT OR UPDATE OR DELETE ON cluster_db_plugin.chat_ai_quota_ledger
 FOR EACH ROW EXECUTE FUNCTION cluster_db_plugin.db02_capture_shard_outbox();
CREATE TRIGGER db02_outbox_chat_usage_bills AFTER INSERT OR UPDATE OR DELETE ON cluster_db_plugin.chat_usage_bills
 FOR EACH ROW EXECUTE FUNCTION cluster_db_plugin.db02_capture_shard_outbox();

-- Prevent bonus double-refund during replica snapshot/outbox apply.
CREATE OR REPLACE FUNCTION cluster_db_plugin.chat_bonus_settlement()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE actual bigint; refund bigint;
BEGIN
 IF current_setting('cluster_db02.replica_apply', true) = '1' THEN
  RETURN NEW;
 END IF;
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

-- 8. Migration Tracking & Cross-Shard Admin Batch Jobs (PR19, PR23, PR24, PR27)
CREATE TABLE cluster_db_plugin.db02_shard_migrations (
 migration_id uuid PRIMARY KEY,
 shard_id integer NOT NULL CHECK(shard_id >= 0 AND shard_id < 4096),
 source_node text NOT NULL,
 target_node text NOT NULL,
 source_epoch bigint NOT NULL CHECK(source_epoch >= 1),
 target_epoch bigint NOT NULL CHECK(target_epoch > source_epoch),
 phase text NOT NULL CHECK(phase IN ('PREPARE','COPY','SYNC','VERIFY','FENCE','SWITCH','CLEANUP','COMPLETED','ABORTED','FAILED')),
 copied_rows bigint NOT NULL DEFAULT 0 CHECK(copied_rows >= 0),
 synced_events bigint NOT NULL DEFAULT 0 CHECK(synced_events >= 0),
 last_outbox_seq bigint NOT NULL DEFAULT 0 CHECK(last_outbox_seq >= 0),
 lag_events bigint NOT NULL DEFAULT 0 CHECK(lag_events >= 0),
 source_digest text,
 target_digest text,
 fence_ms integer CHECK(fence_ms IS NULL OR fence_ms >= 0),
 error_code text CHECK(error_code IS NULL OR error_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 completed_at timestamptz
);
CREATE INDEX db02_shard_migrations_shard_idx ON cluster_db_plugin.db02_shard_migrations(shard_id, updated_at DESC);

CREATE TABLE cluster_db_plugin.db02_admin_batch_jobs (
 action_id uuid PRIMARY KEY,
 operation text NOT NULL CHECK(operation IN ('reset','adjust','role')),
 status text NOT NULL CHECK(status IN ('PENDING','RUNNING','COMPLETED','PARTIAL_FAILED','FAILED')),
 total_shards integer NOT NULL DEFAULT 0 CHECK(total_shards >= 0),
 completed_shards integer NOT NULL DEFAULT 0 CHECK(completed_shards >= 0),
 failed_shards integer NOT NULL DEFAULT 0 CHECK(failed_shards >= 0),
 affected_total integer NOT NULL DEFAULT 0 CHECK(affected_total >= 0),
 payload jsonb NOT NULL DEFAULT '{}'::jsonb,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE cluster_db_plugin.db02_admin_batch_job_shards (
 action_id uuid NOT NULL REFERENCES cluster_db_plugin.db02_admin_batch_jobs(action_id) ON DELETE CASCADE,
 shard_id integer NOT NULL CHECK(shard_id >= 0 AND shard_id < 4096),
 target_node text NOT NULL,
 authority_epoch bigint NOT NULL CHECK(authority_epoch >= 1),
 status text NOT NULL CHECK(status IN ('PENDING','RUNNING','COMPLETED','FAILED')),
 affected integer NOT NULL DEFAULT 0 CHECK(affected >= 0),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts >= 0),
 error_code text CHECK(error_code IS NULL OR error_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
 actor_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (action_id, shard_id)
);

-- 9. Wire Shard Write Fencing into Existing Chat/AI and Admin Mutation RPCs (PR17)
CREATE OR REPLACE FUNCTION cluster_db_plugin.chat_task_submit(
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
  PERFORM cluster_db_plugin.assert_shard_write_authority(p_actor);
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
  PERFORM cluster_db_plugin.assert_shard_write_authority(p_actor);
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
  PERFORM cluster_db_plugin.assert_shard_write_authority(p_actor);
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

CREATE OR REPLACE FUNCTION cluster_db_plugin.chat_task_cancel(
 p_instance uuid,p_actor uuid,p_task uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r cluster_db_plugin.chat_ai_tasks%ROWTYPE; t timestamptz:=clock_timestamp();
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 PERFORM cluster_db_plugin.assert_shard_write_authority(p_actor);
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
 PERFORM cluster_db_plugin.assert_shard_write_authority(p_actor);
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

CREATE OR REPLACE FUNCTION cluster_db_plugin.chat_admin_system(p_instance uuid,p_op text,p_body jsonb)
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
   PERFORM cluster_db_plugin.assert_shard_write_authority(a);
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

-- 10. Topology, Node, Shard Authority, Migration, Outbox, Batch Job, and Bill RPCs
CREATE FUNCTION cluster_db_plugin.db02_topology_snapshot(p_instance uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 RETURN jsonb_build_object(
  'routeVersion', (SELECT route_version::text FROM cluster_db_plugin.db02_shard_topology_revision WHERE singleton),
  'shardCount', (SELECT shard_count FROM cluster_db_plugin.db02_shard_topology_revision WHERE singleton),
  'nodes', coalesce((
   SELECT jsonb_agg(jsonb_build_object(
    'nodeId', n.node_id, 'instanceId', n.instance_id, 'binding', n.binding,
    'role', n.role, 'lifecycle', n.lifecycle, 'schemaVersion', n.schema_version,
    'healthStatus', n.health_status, 'capacityWeight', n.capacity_weight,
    'maxShards', n.max_shards, 'storageBytes', n.storage_bytes::text,
    'p95LatencyMs', n.p95_latency_ms, 'qpsObserved', n.qps_observed,
    'txLoadScore', n.tx_load_score, 'updatedAt', n.updated_at
   ) ORDER BY n.node_id)
   FROM cluster_db_plugin.db02_nodes n
  ), '[]'::jsonb),
  'shards', coalesce((
   SELECT jsonb_agg(jsonb_build_object(
    'shardId', s.shard_id, 'hashLower', s.hash_lower, 'hashUpper', s.hash_upper,
    'ownerNode', s.owner_node, 'authorityEpoch', s.authority_epoch::text,
    'migrationState', s.migration_state, 'targetNode', s.target_node,
    'migrationId', s.migration_id, 'writeFenced', s.write_fenced, 'updatedAt', s.updated_at
   ) ORDER BY s.shard_id)
   FROM cluster_db_plugin.db02_virtual_shards s
  ), '[]'::jsonb),
  'migrations', coalesce((
   SELECT jsonb_agg(jsonb_build_object(
    'migrationId', m.migration_id, 'shardId', m.shard_id,
    'sourceNode', m.source_node, 'targetNode', m.target_node,
    'sourceEpoch', m.source_epoch::text, 'targetEpoch', m.target_epoch::text,
    'phase', m.phase, 'copiedRows', m.copied_rows::text,
    'syncedEvents', m.synced_events::text, 'lastOutboxSeq', m.last_outbox_seq::text,
    'lagEvents', m.lag_events::text, 'sourceDigest', m.source_digest,
    'targetDigest', m.target_digest, 'fenceMs', m.fence_ms,
    'errorCode', m.error_code, 'startedAt', m.started_at,
    'updatedAt', m.updated_at, 'completedAt', m.completed_at
   ) ORDER BY m.updated_at DESC)
   FROM (SELECT * FROM cluster_db_plugin.db02_shard_migrations ORDER BY updated_at DESC LIMIT 64) m
  ), '[]'::jsonb),
  'localAuthority', coalesce((
   SELECT jsonb_agg(jsonb_build_object(
    'shardId', a.shard_id, 'authorityEpoch', a.authority_epoch::text,
    'isWritable', a.is_writable, 'capturingOutbox', a.capturing_outbox,
    'fencedReason', a.fenced_reason
   ) ORDER BY a.shard_id)
   FROM cluster_db_plugin.db02_shard_local_authority a
  ), '[]'::jsonb)
 );
END $$;

CREATE FUNCTION cluster_db_plugin.db02_node_upsert(p_instance uuid, p_body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_node_id text := p_body->>'nodeId';
 v_inst uuid := (p_body->>'instanceId')::uuid;
 v_binding text := p_body->>'binding';
 v_role text := coalesce(p_body->>'role', 'shard');
 v_lifecycle text := coalesce(p_body->>'lifecycle', 'ACTIVE');
 v_owned integer;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF v_node_id IS NULL OR v_node_id !~ '^DB02-[0-9]{2}$' OR v_inst IS NULL OR v_binding IS NULL THEN
  RAISE EXCEPTION 'NODE_INPUT_INVALID' USING ERRCODE='P0001';
 END IF;
 IF v_lifecycle = 'REMOVED' THEN
  SELECT count(*) INTO v_owned FROM cluster_db_plugin.db02_virtual_shards WHERE owner_node = v_node_id;
  IF v_owned > 0 THEN
   RAISE EXCEPTION 'NODE_OWNS_SHARDS' USING ERRCODE='P0001';
  END IF;
 END IF;
 INSERT INTO cluster_db_plugin.db02_nodes(
  node_id, instance_id, binding, role, lifecycle, schema_version, health_status,
  capacity_weight, max_shards, storage_bytes, p95_latency_ms, qps_observed, tx_load_score, updated_at
 ) VALUES (
  v_node_id, v_inst, v_binding, v_role, v_lifecycle,
  coalesce((p_body->>'schemaVersion')::integer, 20),
  coalesce(p_body->>'healthStatus', 'unknown'),
  coalesce((p_body->>'capacityWeight')::integer, 100),
  coalesce((p_body->>'maxShards')::integer, 256),
  (p_body->>'storageBytes')::bigint,
  (p_body->>'p95LatencyMs')::integer,
  (p_body->>'qpsObserved')::numeric,
  (p_body->>'txLoadScore')::numeric,
  clock_timestamp()
 ) ON CONFLICT (node_id) DO UPDATE SET
  instance_id = EXCLUDED.instance_id,
  binding = EXCLUDED.binding,
  role = EXCLUDED.role,
  lifecycle = EXCLUDED.lifecycle,
  schema_version = EXCLUDED.schema_version,
  health_status = EXCLUDED.health_status,
  capacity_weight = EXCLUDED.capacity_weight,
  max_shards = EXCLUDED.max_shards,
  storage_bytes = coalesce(EXCLUDED.storage_bytes, cluster_db_plugin.db02_nodes.storage_bytes),
  p95_latency_ms = coalesce(EXCLUDED.p95_latency_ms, cluster_db_plugin.db02_nodes.p95_latency_ms),
  qps_observed = coalesce(EXCLUDED.qps_observed, cluster_db_plugin.db02_nodes.qps_observed),
  tx_load_score = coalesce(EXCLUDED.tx_load_score, cluster_db_plugin.db02_nodes.tx_load_score),
  updated_at = clock_timestamp();
 RETURN jsonb_build_object('ok', true, 'nodeId', v_node_id, 'lifecycle', v_lifecycle);
END $$;

CREATE FUNCTION cluster_db_plugin.db02_shard_set_local_authority(
 p_instance uuid, p_shard_id integer, p_epoch bigint, p_writable boolean, p_capturing boolean, p_reason text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior cluster_db_plugin.db02_shard_local_authority%ROWTYPE;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF p_shard_id NOT BETWEEN 0 AND 4095 OR p_epoch IS NULL OR p_epoch < 1 THEN
  RAISE EXCEPTION 'SHARD_INPUT_INVALID' USING ERRCODE='P0001';
 END IF;
 SELECT * INTO prior FROM cluster_db_plugin.db02_shard_local_authority WHERE shard_id = p_shard_id FOR UPDATE;
 IF FOUND AND p_epoch < prior.authority_epoch THEN
  RAISE EXCEPTION 'SHARD_AUTHORITY_STALE' USING ERRCODE='P0001';
 END IF;
 INSERT INTO cluster_db_plugin.db02_shard_local_authority(shard_id, authority_epoch, is_writable, capturing_outbox, fenced_reason, updated_at)
 VALUES(p_shard_id, p_epoch, coalesce(p_writable, false), coalesce(p_capturing, false), p_reason, clock_timestamp())
 ON CONFLICT (shard_id) DO UPDATE SET
  authority_epoch = EXCLUDED.authority_epoch,
  is_writable = EXCLUDED.is_writable,
  capturing_outbox = EXCLUDED.capturing_outbox,
  fenced_reason = EXCLUDED.fenced_reason,
  updated_at = clock_timestamp();
 RETURN jsonb_build_object('shardId', p_shard_id, 'authorityEpoch', p_epoch::text, 'isWritable', coalesce(p_writable, false), 'capturingOutbox', coalesce(p_capturing, false));
END $$;

CREATE FUNCTION cluster_db_plugin.db02_shard_export_snapshot(
 p_instance uuid, p_shard_id integer, p_after_actor uuid, p_limit integer
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_lim integer := greatest(1, least(coalesce(p_limit, 100), 500));
 v_actors uuid[];
 v_max_seq bigint;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 SELECT coalesce(max(seq), 0) INTO v_max_seq FROM cluster_db_plugin.db02_shard_outbox WHERE shard_id = p_shard_id;
 SELECT array_agg(aid ORDER BY aid) INTO v_actors FROM (
  SELECT DISTINCT aid FROM (
   SELECT actor_id AS aid FROM cluster_db_plugin.chat_account_policy WHERE cluster_db_plugin.db02_shard_for_actor(actor_id, 64) = p_shard_id
   UNION SELECT actor_id FROM cluster_db_plugin.chat_ai_tasks WHERE cluster_db_plugin.db02_shard_for_actor(actor_id, 64) = p_shard_id
   UNION SELECT actor_id FROM cluster_db_plugin.chat_ai_quota_ledger WHERE cluster_db_plugin.db02_shard_for_actor(actor_id, 64) = p_shard_id
   UNION SELECT actor_id FROM cluster_db_plugin.chat_usage_bills WHERE shard_id = p_shard_id
  ) u WHERE p_after_actor IS NULL OR aid > p_after_actor ORDER BY aid LIMIT v_lim
 ) page;
 IF v_actors IS NULL THEN
  RETURN jsonb_build_object('actors', '[]'::jsonb, 'nextActor', NULL, 'hasMore', false, 'outboxSeq', v_max_seq::text,
   'policies', '[]'::jsonb, 'tasks', '[]'::jsonb, 'rounds', '[]'::jsonb, 'events', '[]'::jsonb, 'ledger', '[]'::jsonb, 'bills', '[]'::jsonb);
 END IF;
 RETURN jsonb_build_object(
  'actors', to_jsonb(v_actors),
  'nextActor', v_actors[cardinality(v_actors)],
  'hasMore', cardinality(v_actors) = v_lim,
  'outboxSeq', v_max_seq::text,
  'policies', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.actor_id) FROM cluster_db_plugin.chat_account_policy t WHERE t.actor_id = ANY(v_actors)), '[]'::jsonb),
  'tasks', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.actor_id, t.task_id) FROM cluster_db_plugin.chat_ai_tasks t WHERE t.actor_id = ANY(v_actors)), '[]'::jsonb),
  'rounds', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.actor_id, t.task_id, t.round) FROM cluster_db_plugin.chat_ai_rounds t WHERE t.actor_id = ANY(v_actors)), '[]'::jsonb),
  'events', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.actor_id, t.task_id, t.seq) FROM cluster_db_plugin.chat_ai_events t WHERE t.actor_id = ANY(v_actors)), '[]'::jsonb),
  'ledger', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.actor_id, t.operation_id) FROM cluster_db_plugin.chat_ai_quota_ledger t WHERE t.actor_id = ANY(v_actors)), '[]'::jsonb),
  'bills', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.actor_id, t.operation_id) FROM cluster_db_plugin.chat_usage_bills t WHERE t.actor_id = ANY(v_actors)), '[]'::jsonb)
 );
END $$;

CREATE FUNCTION cluster_db_plugin.db02_apply_entity_row(p_entity text, p_op text, p_payload jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r_policy cluster_db_plugin.chat_account_policy%ROWTYPE;
 r_task cluster_db_plugin.chat_ai_tasks%ROWTYPE;
 r_round cluster_db_plugin.chat_ai_rounds%ROWTYPE;
 r_event cluster_db_plugin.chat_ai_events%ROWTYPE;
 r_ledger cluster_db_plugin.chat_ai_quota_ledger%ROWTYPE;
 r_bill cluster_db_plugin.chat_usage_bills%ROWTYPE;
BEGIN
 IF p_entity = 'chat_account_policy' THEN
  r_policy := jsonb_populate_record(NULL::cluster_db_plugin.chat_account_policy, p_payload);
  IF p_op = 'DELETE' THEN DELETE FROM cluster_db_plugin.chat_account_policy WHERE actor_id = r_policy.actor_id;
  ELSE INSERT INTO cluster_db_plugin.chat_account_policy VALUES(r_policy.*) ON CONFLICT (actor_id) DO UPDATE SET role=EXCLUDED.role, bonus=EXCLUDED.bonus, reset_at=EXCLUDED.reset_at;
  END IF;
 ELSIF p_entity = 'chat_ai_tasks' THEN
  r_task := jsonb_populate_record(NULL::cluster_db_plugin.chat_ai_tasks, p_payload);
  IF p_op = 'DELETE' THEN DELETE FROM cluster_db_plugin.chat_ai_tasks WHERE actor_id = r_task.actor_id AND task_id = r_task.task_id;
  ELSE INSERT INTO cluster_db_plugin.chat_ai_tasks VALUES(r_task.*) ON CONFLICT (actor_id, task_id) DO UPDATE SET
   room_id=EXCLUDED.room_id, idempotency_key=EXCLUDED.idempotency_key, request_hash=EXCLUDED.request_hash,
   state=EXCLUDED.state, runtime_id=EXCLUDED.runtime_id, lease_owner=EXCLUDED.lease_owner, lease_epoch=EXCLUDED.lease_epoch,
   lease_until=EXCLUDED.lease_until, snapshot=EXCLUDED.snapshot, continuation_digest=EXCLUDED.continuation_digest,
   rounds=EXCLUDED.rounds, tools=EXCLUDED.tools, last_event_seq=EXCLUDED.last_event_seq, checkpoint=EXCLUDED.checkpoint,
   checkpoint_version=EXCLUDED.checkpoint_version, credential_ref=EXCLUDED.credential_ref, submission_state=EXCLUDED.submission_state,
   error_code=EXCLUDED.error_code, expires_at=EXCLUDED.expires_at, created_at=EXCLUDED.created_at, updated_at=EXCLUDED.updated_at, terminal_at=EXCLUDED.terminal_at;
  END IF;
 ELSIF p_entity = 'chat_ai_rounds' THEN
  r_round := jsonb_populate_record(NULL::cluster_db_plugin.chat_ai_rounds, p_payload);
  IF p_op = 'DELETE' THEN DELETE FROM cluster_db_plugin.chat_ai_rounds WHERE actor_id = r_round.actor_id AND task_id = r_round.task_id AND round = r_round.round;
  ELSE INSERT INTO cluster_db_plugin.chat_ai_rounds VALUES(r_round.*) ON CONFLICT (actor_id, task_id, round) DO UPDATE SET
   request_id=EXCLUDED.request_id, operation_id=EXCLUDED.operation_id, attempt_id=EXCLUDED.attempt_id,
   provider_id=EXCLUDED.provider_id, runtime_id=EXCLUDED.runtime_id, submission_state=EXCLUDED.submission_state,
   provider_request_id=EXCLUDED.provider_request_id, state=EXCLUDED.state, request_bytes=EXCLUDED.request_bytes,
   usage=EXCLUDED.usage, reserved_tokens=EXCLUDED.reserved_tokens, actual_tokens=EXCLUDED.actual_tokens,
   started_at=EXCLUDED.started_at, finished_at=EXCLUDED.finished_at;
  END IF;
 ELSIF p_entity = 'chat_ai_events' THEN
  r_event := jsonb_populate_record(NULL::cluster_db_plugin.chat_ai_events, p_payload);
  IF p_op = 'DELETE' THEN DELETE FROM cluster_db_plugin.chat_ai_events WHERE actor_id = r_event.actor_id AND task_id = r_event.task_id AND seq = r_event.seq;
  ELSE INSERT INTO cluster_db_plugin.chat_ai_events VALUES(r_event.*) ON CONFLICT (actor_id, task_id, seq) DO UPDATE SET
   event_type=EXCLUDED.event_type, payload=EXCLUDED.payload, created_at=EXCLUDED.created_at;
  END IF;
 ELSIF p_entity = 'chat_ai_quota_ledger' THEN
  r_ledger := jsonb_populate_record(NULL::cluster_db_plugin.chat_ai_quota_ledger, p_payload);
  IF p_op = 'DELETE' THEN DELETE FROM cluster_db_plugin.chat_ai_quota_ledger WHERE actor_id = r_ledger.actor_id AND operation_id = r_ledger.operation_id;
  ELSE INSERT INTO cluster_db_plugin.chat_ai_quota_ledger VALUES(r_ledger.*) ON CONFLICT (actor_id, operation_id) DO UPDATE SET
   day_utc=EXCLUDED.day_utc, reserved_tokens=EXCLUDED.reserved_tokens, actual_tokens=EXCLUDED.actual_tokens,
   status=EXCLUDED.status, created_at=EXCLUDED.created_at, settled_at=EXCLUDED.settled_at, bonus_tokens=EXCLUDED.bonus_tokens;
  END IF;
 ELSIF p_entity = 'chat_usage_bills' THEN
  r_bill := jsonb_populate_record(NULL::cluster_db_plugin.chat_usage_bills, p_payload);
  IF p_op = 'DELETE' THEN DELETE FROM cluster_db_plugin.chat_usage_bills WHERE actor_id = r_bill.actor_id AND operation_id = r_bill.operation_id;
  ELSE INSERT INTO cluster_db_plugin.chat_usage_bills VALUES(r_bill.*) ON CONFLICT (actor_id, operation_id) DO NOTHING;
  END IF;
 END IF;
END $$;

CREATE FUNCTION cluster_db_plugin.db02_shard_apply_snapshot(
 p_instance uuid, p_shard_id integer, p_epoch bigint, p_rows jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE item jsonb; applied integer := 0;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 PERFORM set_config('cluster_db02.suppress_outbox', '1', true);
 PERFORM set_config('cluster_db02.replica_apply', '1', true);
 -- Target stays non-writable during copy; authority is only switched in SWITCH phase.
 INSERT INTO cluster_db_plugin.db02_shard_local_authority(shard_id, authority_epoch, is_writable, capturing_outbox, fenced_reason, updated_at)
 VALUES(p_shard_id, p_epoch, false, false, 'MIGRATION_COPY', clock_timestamp())
 ON CONFLICT (shard_id) DO UPDATE SET
  authority_epoch = greatest(cluster_db_plugin.db02_shard_local_authority.authority_epoch, EXCLUDED.authority_epoch),
  updated_at = clock_timestamp();
 FOR item IN SELECT * FROM jsonb_array_elements(coalesce(p_rows->'policies', '[]'::jsonb)) LOOP
  PERFORM cluster_db_plugin.db02_apply_entity_row('chat_account_policy', 'UPSERT', item); applied := applied + 1;
 END LOOP;
 FOR item IN SELECT * FROM jsonb_array_elements(coalesce(p_rows->'tasks', '[]'::jsonb)) LOOP
  PERFORM cluster_db_plugin.db02_apply_entity_row('chat_ai_tasks', 'UPSERT', item); applied := applied + 1;
 END LOOP;
 FOR item IN SELECT * FROM jsonb_array_elements(coalesce(p_rows->'rounds', '[]'::jsonb)) LOOP
  PERFORM cluster_db_plugin.db02_apply_entity_row('chat_ai_rounds', 'UPSERT', item); applied := applied + 1;
 END LOOP;
 FOR item IN SELECT * FROM jsonb_array_elements(coalesce(p_rows->'events', '[]'::jsonb)) LOOP
  PERFORM cluster_db_plugin.db02_apply_entity_row('chat_ai_events', 'UPSERT', item); applied := applied + 1;
 END LOOP;
 FOR item IN SELECT * FROM jsonb_array_elements(coalesce(p_rows->'ledger', '[]'::jsonb)) LOOP
  PERFORM cluster_db_plugin.db02_apply_entity_row('chat_ai_quota_ledger', 'UPSERT', item); applied := applied + 1;
 END LOOP;
 FOR item IN SELECT * FROM jsonb_array_elements(coalesce(p_rows->'bills', '[]'::jsonb)) LOOP
  PERFORM cluster_db_plugin.db02_apply_entity_row('chat_usage_bills', 'UPSERT', item); applied := applied + 1;
 END LOOP;
 RETURN jsonb_build_object('applied', applied, 'shardId', p_shard_id);
END $$;

CREATE FUNCTION cluster_db_plugin.db02_shard_read_outbox(
 p_instance uuid, p_shard_id integer, p_after_seq bigint, p_limit integer
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_lim integer := greatest(1, least(coalesce(p_limit, 100), 500));
 v_after bigint := coalesce(p_after_seq, 0);
 v_max_seq bigint;
 v_lag bigint;
 v_events jsonb;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 SELECT coalesce(max(seq), 0) INTO v_max_seq FROM cluster_db_plugin.db02_shard_outbox WHERE shard_id = p_shard_id;
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'seq', e.seq::text, 'eventId', e.event_id, 'shardId', e.shard_id,
  'actorId', e.actor_id, 'entityType', e.entity_type, 'entityKey', e.entity_key,
  'op', e.op, 'authorityEpoch', e.authority_epoch::text, 'payload', e.payload
 ) ORDER BY e.seq), '[]'::jsonb)
 INTO v_events
 FROM (
  SELECT * FROM cluster_db_plugin.db02_shard_outbox
  WHERE shard_id = p_shard_id AND seq > v_after
  ORDER BY seq LIMIT v_lim
 ) e;
 SELECT count(*) INTO v_lag FROM cluster_db_plugin.db02_shard_outbox WHERE shard_id = p_shard_id AND seq > v_after;
 RETURN jsonb_build_object('events', v_events, 'maxSeq', v_max_seq::text, 'lagEvents', v_lag::text);
END $$;

CREATE FUNCTION cluster_db_plugin.db02_shard_apply_outbox(
 p_instance uuid, p_shard_id integer, p_epoch bigint, p_events jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ev jsonb; applied integer := 0; last_seq bigint := 0;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 PERFORM set_config('cluster_db02.suppress_outbox', '1', true);
 PERFORM set_config('cluster_db02.replica_apply', '1', true);
 FOR ev IN SELECT * FROM jsonb_array_elements(coalesce(p_events, '[]'::jsonb)) LOOP
  IF (ev->>'shardId')::integer IS DISTINCT FROM p_shard_id THEN
   RAISE EXCEPTION 'SHARD_KEY_INVALID' USING ERRCODE='P0001';
  END IF;
  PERFORM cluster_db_plugin.db02_apply_entity_row(ev->>'entityType', ev->>'op', ev->'payload');
  last_seq := greatest(last_seq, (ev->>'seq')::bigint);
  applied := applied + 1;
 END LOOP;
 RETURN jsonb_build_object('applied', applied, 'lastSeq', last_seq::text, 'shardId', p_shard_id);
END $$;

CREATE FUNCTION cluster_db_plugin.db02_shard_verify_digest(p_instance uuid, p_shard_id integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_policies text; v_tasks text; v_rounds text; v_events text; v_ledger text; v_bills text;
 c_policies bigint; c_tasks bigint; c_rounds bigint; c_events bigint; c_ledger bigint; c_bills bigint;
 v_combined text;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 SELECT count(*), coalesce(encode(sha256(convert_to(string_agg(to_jsonb(t)::text, '|' ORDER BY t.actor_id), 'UTF8')), 'hex'), '')
  INTO c_policies, v_policies FROM cluster_db_plugin.chat_account_policy t WHERE cluster_db_plugin.db02_shard_for_actor(t.actor_id, 64) = p_shard_id;
 SELECT count(*), coalesce(encode(sha256(convert_to(string_agg(to_jsonb(t)::text, '|' ORDER BY t.actor_id, t.task_id), 'UTF8')), 'hex'), '')
  INTO c_tasks, v_tasks FROM cluster_db_plugin.chat_ai_tasks t WHERE cluster_db_plugin.db02_shard_for_actor(t.actor_id, 64) = p_shard_id;
 SELECT count(*), coalesce(encode(sha256(convert_to(string_agg(to_jsonb(t)::text, '|' ORDER BY t.actor_id, t.task_id, t.round), 'UTF8')), 'hex'), '')
  INTO c_rounds, v_rounds FROM cluster_db_plugin.chat_ai_rounds t WHERE cluster_db_plugin.db02_shard_for_actor(t.actor_id, 64) = p_shard_id;
 SELECT count(*), coalesce(encode(sha256(convert_to(string_agg(to_jsonb(t)::text, '|' ORDER BY t.actor_id, t.task_id, t.seq), 'UTF8')), 'hex'), '')
  INTO c_events, v_events FROM cluster_db_plugin.chat_ai_events t WHERE cluster_db_plugin.db02_shard_for_actor(t.actor_id, 64) = p_shard_id;
 SELECT count(*), coalesce(encode(sha256(convert_to(string_agg(to_jsonb(t)::text, '|' ORDER BY t.actor_id, t.operation_id), 'UTF8')), 'hex'), '')
  INTO c_ledger, v_ledger FROM cluster_db_plugin.chat_ai_quota_ledger t WHERE cluster_db_plugin.db02_shard_for_actor(t.actor_id, 64) = p_shard_id;
 SELECT count(*), coalesce(encode(sha256(convert_to(string_agg(to_jsonb(t)::text, '|' ORDER BY t.actor_id, t.operation_id), 'UTF8')), 'hex'), '')
  INTO c_bills, v_bills FROM cluster_db_plugin.chat_usage_bills t WHERE t.shard_id = p_shard_id;
 v_combined := encode(sha256(convert_to(concat_ws(':', v_policies, v_tasks, v_rounds, v_events, v_ledger, v_bills), 'UTF8')), 'hex');
 RETURN jsonb_build_object(
  'shardId', p_shard_id,
  'digest', v_combined,
  'totalRows', (c_policies + c_tasks + c_rounds + c_events + c_ledger + c_bills)::text,
  'counts', jsonb_build_object('policies', c_policies, 'tasks', c_tasks, 'rounds', c_rounds, 'events', c_events, 'ledger', c_ledger, 'bills', c_bills)
 );
END $$;

CREATE FUNCTION cluster_db_plugin.db02_shard_cleanup(p_instance uuid, p_shard_id integer, p_old_epoch bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_auth cluster_db_plugin.db02_shard_local_authority%ROWTYPE; deleted_rows bigint := 0; d bigint;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 SELECT * INTO v_auth FROM cluster_db_plugin.db02_shard_local_authority WHERE shard_id = p_shard_id FOR UPDATE;
 IF FOUND AND v_auth.is_writable THEN
  RAISE EXCEPTION 'SHARD_STILL_WRITABLE' USING ERRCODE='P0001';
 END IF;
 IF FOUND AND v_auth.authority_epoch > p_old_epoch THEN
  RAISE EXCEPTION 'SHARD_AUTHORITY_STALE' USING ERRCODE='P0001';
 END IF;
 PERFORM set_config('cluster_db02.suppress_outbox', '1', true);
 DELETE FROM cluster_db_plugin.chat_usage_bills WHERE shard_id = p_shard_id; GET DIAGNOSTICS d = ROW_COUNT; deleted_rows := deleted_rows + d;
 DELETE FROM cluster_db_plugin.chat_ai_quota_ledger WHERE cluster_db_plugin.db02_shard_for_actor(actor_id, 64) = p_shard_id; GET DIAGNOSTICS d = ROW_COUNT; deleted_rows := deleted_rows + d;
 DELETE FROM cluster_db_plugin.chat_ai_events WHERE cluster_db_plugin.db02_shard_for_actor(actor_id, 64) = p_shard_id; GET DIAGNOSTICS d = ROW_COUNT; deleted_rows := deleted_rows + d;
 DELETE FROM cluster_db_plugin.chat_ai_rounds WHERE cluster_db_plugin.db02_shard_for_actor(actor_id, 64) = p_shard_id; GET DIAGNOSTICS d = ROW_COUNT; deleted_rows := deleted_rows + d;
 DELETE FROM cluster_db_plugin.chat_ai_tasks WHERE cluster_db_plugin.db02_shard_for_actor(actor_id, 64) = p_shard_id; GET DIAGNOSTICS d = ROW_COUNT; deleted_rows := deleted_rows + d;
 DELETE FROM cluster_db_plugin.chat_account_policy WHERE cluster_db_plugin.db02_shard_for_actor(actor_id, 64) = p_shard_id; GET DIAGNOSTICS d = ROW_COUNT; deleted_rows := deleted_rows + d;
 DELETE FROM cluster_db_plugin.db02_shard_outbox WHERE shard_id = p_shard_id;
 DELETE FROM cluster_db_plugin.db02_shard_local_authority WHERE shard_id = p_shard_id;
 RETURN jsonb_build_object('shardId', p_shard_id, 'deletedRows', deleted_rows::text);
END $$;

CREATE FUNCTION cluster_db_plugin.db02_migration_upsert(p_instance uuid, p_body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_mid uuid := (p_body->>'migrationId')::uuid;
 v_shard integer := (p_body->>'shardId')::integer;
 v_src text := p_body->>'sourceNode';
 v_dst text := p_body->>'targetNode';
 v_src_epoch bigint := (p_body->>'sourceEpoch')::bigint;
 v_dst_epoch bigint := (p_body->>'targetEpoch')::bigint;
 v_phase text := p_body->>'phase';
 v_route_ver bigint;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF v_mid IS NULL OR v_shard NOT BETWEEN 0 AND 4095 OR v_phase IS NULL THEN
  RAISE EXCEPTION 'MIGRATION_INPUT_INVALID' USING ERRCODE='P0001';
 END IF;
 INSERT INTO cluster_db_plugin.db02_shard_migrations(
  migration_id, shard_id, source_node, target_node, source_epoch, target_epoch, phase,
  copied_rows, synced_events, last_outbox_seq, lag_events, source_digest, target_digest,
  fence_ms, error_code, updated_at, completed_at
 ) VALUES (
  v_mid, v_shard, v_src, v_dst, v_src_epoch, v_dst_epoch, v_phase,
  coalesce((p_body->>'copiedRows')::bigint, 0),
  coalesce((p_body->>'syncedEvents')::bigint, 0),
  coalesce((p_body->>'lastOutboxSeq')::bigint, 0),
  coalesce((p_body->>'lagEvents')::bigint, 0),
  p_body->>'sourceDigest', p_body->>'targetDigest',
  (p_body->>'fenceMs')::integer, p_body->>'errorCode', clock_timestamp(),
  CASE WHEN v_phase IN ('COMPLETED','ABORTED','FAILED') THEN clock_timestamp() ELSE NULL END
 ) ON CONFLICT (migration_id) DO UPDATE SET
  phase = EXCLUDED.phase,
  copied_rows = coalesce((p_body->>'copiedRows')::bigint, cluster_db_plugin.db02_shard_migrations.copied_rows),
  synced_events = coalesce((p_body->>'syncedEvents')::bigint, cluster_db_plugin.db02_shard_migrations.synced_events),
  last_outbox_seq = coalesce((p_body->>'lastOutboxSeq')::bigint, cluster_db_plugin.db02_shard_migrations.last_outbox_seq),
  lag_events = coalesce((p_body->>'lagEvents')::bigint, cluster_db_plugin.db02_shard_migrations.lag_events),
  source_digest = coalesce(EXCLUDED.source_digest, cluster_db_plugin.db02_shard_migrations.source_digest),
  target_digest = coalesce(EXCLUDED.target_digest, cluster_db_plugin.db02_shard_migrations.target_digest),
  fence_ms = coalesce(EXCLUDED.fence_ms, cluster_db_plugin.db02_shard_migrations.fence_ms),
  error_code = EXCLUDED.error_code,
  updated_at = clock_timestamp(),
  completed_at = CASE WHEN EXCLUDED.phase IN ('COMPLETED','ABORTED','FAILED') THEN clock_timestamp() ELSE NULL END;

 IF v_phase = 'SWITCH' THEN
  UPDATE cluster_db_plugin.db02_virtual_shards
  SET owner_node = v_dst, authority_epoch = v_dst_epoch, migration_state = 'SWITCH',
      target_node = NULL, migration_id = v_mid, write_fenced = false, updated_at = clock_timestamp()
  WHERE shard_id = v_shard;
  UPDATE cluster_db_plugin.db02_shard_topology_revision
  SET route_version = route_version + 1, updated_at = clock_timestamp()
  WHERE singleton RETURNING route_version INTO v_route_ver;
 ELSIF v_phase IN ('COMPLETED','ABORTED','FAILED') THEN
  UPDATE cluster_db_plugin.db02_virtual_shards
  SET migration_state = 'STEADY', target_node = NULL, write_fenced = false, updated_at = clock_timestamp()
  WHERE shard_id = v_shard;
  SELECT route_version INTO v_route_ver FROM cluster_db_plugin.db02_shard_topology_revision WHERE singleton;
 ELSE
  UPDATE cluster_db_plugin.db02_virtual_shards
  SET migration_state = v_phase, target_node = v_dst, migration_id = v_mid,
      write_fenced = (v_phase = 'FENCE'), updated_at = clock_timestamp()
  WHERE shard_id = v_shard;
  SELECT route_version INTO v_route_ver FROM cluster_db_plugin.db02_shard_topology_revision WHERE singleton;
 END IF;
 RETURN jsonb_build_object('ok', true, 'migrationId', v_mid, 'phase', v_phase, 'routeVersion', v_route_ver::text);
END $$;

CREATE FUNCTION cluster_db_plugin.db02_batch_job_record(p_instance uuid, p_body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_aid uuid := (p_body->>'actionId')::uuid;
 v_op text := p_body->>'operation';
 v_shard jsonb;
 v_total integer; v_done integer; v_fail integer; v_aff integer; v_status text;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF v_aid IS NULL OR v_op NOT IN ('reset','adjust','role') THEN
  RAISE EXCEPTION 'ADMIN_INVALID' USING ERRCODE='P0001';
 END IF;
 INSERT INTO cluster_db_plugin.db02_admin_batch_jobs(action_id, operation, status, payload, updated_at)
 VALUES(v_aid, v_op, 'RUNNING', coalesce(p_body->'payload', '{}'::jsonb), clock_timestamp())
 ON CONFLICT (action_id) DO UPDATE SET updated_at = clock_timestamp();
 FOR v_shard IN SELECT * FROM jsonb_array_elements(coalesce(p_body->'shards', '[]'::jsonb)) LOOP
  INSERT INTO cluster_db_plugin.db02_admin_batch_job_shards(
   action_id, shard_id, target_node, authority_epoch, status, affected, attempts, error_code, actor_ids, updated_at
  ) VALUES (
   v_aid, (v_shard->>'shardId')::integer, v_shard->>'targetNode', (v_shard->>'authorityEpoch')::bigint,
   v_shard->>'status', coalesce((v_shard->>'affected')::integer, 0),
   coalesce((v_shard->>'attempts')::integer, 1), v_shard->>'errorCode',
   coalesce(v_shard->'actorIds', '[]'::jsonb), clock_timestamp()
  ) ON CONFLICT (action_id, shard_id) DO UPDATE SET
   target_node = EXCLUDED.target_node,
   authority_epoch = EXCLUDED.authority_epoch,
   status = EXCLUDED.status,
   affected = EXCLUDED.affected,
   attempts = cluster_db_plugin.db02_admin_batch_job_shards.attempts + 1,
   error_code = EXCLUDED.error_code,
   updated_at = clock_timestamp();
 END LOOP;
 SELECT count(*),
        count(*) FILTER (WHERE status = 'COMPLETED'),
        count(*) FILTER (WHERE status = 'FAILED'),
        coalesce(sum(affected), 0)
 INTO v_total, v_done, v_fail, v_aff
 FROM cluster_db_plugin.db02_admin_batch_job_shards WHERE action_id = v_aid;
 v_status := CASE
  WHEN v_total = 0 THEN 'COMPLETED'
  WHEN v_fail = 0 AND v_done = v_total THEN 'COMPLETED'
  WHEN v_done > 0 AND v_fail > 0 THEN 'PARTIAL_FAILED'
  WHEN v_fail = v_total THEN 'FAILED'
  ELSE 'RUNNING'
 END;
 UPDATE cluster_db_plugin.db02_admin_batch_jobs
 SET status = v_status, total_shards = v_total, completed_shards = v_done,
     failed_shards = v_fail, affected_total = v_aff, updated_at = clock_timestamp()
 WHERE action_id = v_aid;
 RETURN jsonb_build_object('actionId', v_aid, 'status', v_status, 'totalShards', v_total, 'completedShards', v_done, 'failedShards', v_fail, 'affected', v_aff);
END $$;

CREATE FUNCTION cluster_db_plugin.db02_batch_job_list(p_instance uuid, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_lim integer := greatest(1, least(coalesce(p_limit, 50), 200));
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 RETURN coalesce((
  SELECT jsonb_agg(jsonb_build_object(
   'actionId', j.action_id, 'operation', j.operation, 'status', j.status,
   'totalShards', j.total_shards, 'completedShards', j.completed_shards,
   'failedShards', j.failed_shards, 'affected', j.affected_total,
   'payload', j.payload, 'createdAt', j.created_at, 'updatedAt', j.updated_at,
   'shards', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
     'shardId', s.shard_id, 'targetNode', s.target_node, 'authorityEpoch', s.authority_epoch::text,
     'status', s.status, 'affected', s.affected, 'attempts', s.attempts,
     'errorCode', s.error_code, 'actorIds', s.actor_ids
    ) ORDER BY s.shard_id)
    FROM cluster_db_plugin.db02_admin_batch_job_shards s WHERE s.action_id = j.action_id
   ), '[]'::jsonb)
  ) ORDER BY j.updated_at DESC)
  FROM (SELECT * FROM cluster_db_plugin.db02_admin_batch_jobs ORDER BY updated_at DESC LIMIT v_lim) j
 ), '[]'::jsonb);
END $$;

CREATE FUNCTION cluster_db_plugin.chat_usage_bill_record(p_instance uuid, p_actor uuid, p_body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_shard integer; v_op uuid := (p_body->>'operationId')::uuid;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 v_shard := cluster_db_plugin.assert_shard_write_authority(p_actor);
 IF v_op IS NULL OR p_body->>'pricingStatus' NOT IN ('PRICED','PARTIAL','UNPRICED') THEN
  RAISE EXCEPTION 'BILL_INPUT_INVALID' USING ERRCODE='P0001';
 END IF;
 INSERT INTO cluster_db_plugin.chat_usage_bills(
  actor_id, shard_id, operation_id, task_id, room_id, provider, model_id,
  rate_revision, rate_effective_at, pricing_status,
  input_tokens, output_tokens, cached_tokens, cache_write_tokens, reasoning_tokens, total_tokens,
  unpriced_tokens, input_cost_usd, output_cost_usd, cached_cost_usd, cache_write_cost_usd,
  special_cost_usd, total_cost_usd, pricing_breakdown, requested_at
 ) VALUES (
  p_actor, v_shard, v_op, (p_body->>'taskId')::uuid, p_body->>'roomId',
  coalesce(p_body->>'provider', 'unknown'), coalesce(p_body->>'modelId', 'unknown'),
  (p_body->>'rateRevision')::bigint, (p_body->>'rateEffectiveAt')::timestamptz, p_body->>'pricingStatus',
  (p_body->>'inputTokens')::bigint, (p_body->>'outputTokens')::bigint,
  (p_body->>'cachedTokens')::bigint, (p_body->>'cacheWriteTokens')::bigint,
  (p_body->>'reasoningTokens')::bigint, (p_body->>'totalTokens')::bigint,
  coalesce((p_body->>'unpricedTokens')::bigint, 0),
  (p_body->>'inputCostUsd')::numeric, (p_body->>'outputCostUsd')::numeric,
  (p_body->>'cachedCostUsd')::numeric, (p_body->>'cacheWriteCostUsd')::numeric,
  (p_body->>'specialCostUsd')::numeric, (p_body->>'totalCostUsd')::numeric,
  coalesce(p_body->'pricingBreakdown', '{}'::jsonb),
  coalesce((p_body->>'requestedAt')::timestamptz, clock_timestamp())
 ) ON CONFLICT (actor_id, operation_id) DO NOTHING;
 RETURN jsonb_build_object('ok', true, 'shardId', v_shard, 'operationId', v_op);
END $$;

CREATE FUNCTION cluster_db_plugin.chat_usage_bill_list(
 p_instance uuid, p_actor uuid, p_from timestamptz, p_to timestamptz, p_limit integer DEFAULT 200
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_lim integer := greatest(1, least(coalesce(p_limit, 200), 1000));
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 RETURN coalesce((
  SELECT jsonb_agg(jsonb_build_object(
   'operationId', b.operation_id, 'taskId', b.task_id, 'roomId', b.room_id,
   'shardId', b.shard_id, 'provider', b.provider, 'modelId', b.model_id,
   'rateRevision', b.rate_revision::text, 'rateEffectiveAt', b.rate_effective_at,
   'pricingStatus', b.pricing_status,
   'inputTokens', b.input_tokens, 'outputTokens', b.output_tokens,
   'cachedTokens', b.cached_tokens, 'cacheWriteTokens', b.cache_write_tokens,
   'reasoningTokens', b.reasoning_tokens, 'totalTokens', b.total_tokens,
   'unpricedTokens', b.unpriced_tokens,
   'inputCostUsd', b.input_cost_usd::text, 'outputCostUsd', b.output_cost_usd::text,
   'cachedCostUsd', b.cached_cost_usd::text, 'cacheWriteCostUsd', b.cache_write_cost_usd::text,
   'specialCostUsd', b.special_cost_usd::text, 'totalCostUsd', b.total_cost_usd::text,
   'pricingBreakdown', b.pricing_breakdown, 'requestedAt', b.requested_at
  ) ORDER BY b.requested_at DESC)
  FROM (
   SELECT * FROM cluster_db_plugin.chat_usage_bills
   WHERE actor_id = p_actor
     AND (p_from IS NULL OR requested_at >= p_from)
     AND (p_to IS NULL OR requested_at <= p_to)
   ORDER BY requested_at DESC LIMIT v_lim
  ) b
 ), '[]'::jsonb);
END $$;

REVOKE ALL ON TABLE
 cluster_db_plugin.db02_nodes,
 cluster_db_plugin.db02_shard_topology_revision,
 cluster_db_plugin.db02_virtual_shards,
 cluster_db_plugin.db02_shard_local_authority,
 cluster_db_plugin.chat_usage_bills,
 cluster_db_plugin.db02_shard_outbox,
 cluster_db_plugin.db02_shard_migrations,
 cluster_db_plugin.db02_admin_batch_jobs,
 cluster_db_plugin.db02_admin_batch_job_shards
 FROM PUBLIC;

REVOKE ALL ON FUNCTION
 cluster_db_plugin.db02_shard_for_actor(uuid, integer),
 cluster_db_plugin.assert_shard_write_authority(uuid),
 cluster_db_plugin.db02_capture_shard_outbox(),
 cluster_db_plugin.db02_topology_snapshot(uuid),
 cluster_db_plugin.db02_node_upsert(uuid, jsonb),
 cluster_db_plugin.db02_shard_set_local_authority(uuid, integer, bigint, boolean, boolean, text),
 cluster_db_plugin.db02_shard_export_snapshot(uuid, integer, uuid, integer),
 cluster_db_plugin.db02_apply_entity_row(text, text, jsonb),
 cluster_db_plugin.db02_shard_apply_snapshot(uuid, integer, bigint, jsonb),
 cluster_db_plugin.db02_shard_read_outbox(uuid, integer, bigint, integer),
 cluster_db_plugin.db02_shard_apply_outbox(uuid, integer, bigint, jsonb),
 cluster_db_plugin.db02_shard_verify_digest(uuid, integer),
 cluster_db_plugin.db02_shard_cleanup(uuid, integer, bigint),
 cluster_db_plugin.db02_migration_upsert(uuid, jsonb),
 cluster_db_plugin.db02_batch_job_record(uuid, jsonb),
 cluster_db_plugin.db02_batch_job_list(uuid, integer),
 cluster_db_plugin.chat_usage_bill_record(uuid, uuid, jsonb),
 cluster_db_plugin.chat_usage_bill_list(uuid, uuid, timestamptz, timestamptz, integer)
 FROM PUBLIC;

-- 11. Extend db02.state permit allowlist for DB02 topology, migration, billing, and admin jobs.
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
  OR p_operation_name IS NULL OR p_operation_name NOT IN ('admin.system','admin.job','db02.topology','db02.migration','db02.bill','parameter.read','parameter.write','chat.submit','chat.claim','chat.renew','chat.checkpoint','chat.events.append','chat.round.begin','chat.round.submit','chat.round.finish','chat.round.finish.events','chat.transition','chat.cancel','chat.read','chat.events.read','chat.usage','chat.dispatch.take','chat.sweep','chat.metrics.record','chat.metrics.list','cache.claim','cache.publish','cache.invalidate','index.mapping','index.page','index.apply','sync.claim','sync.finish','sync.status','sync.apply','state.read','state.mutate','state.lookup','state.outbox')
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
 IF lane_name='dynamic' AND lane_units>=3 THEN
  lane_name:='static';
  SELECT coalesce(sum(units),0) INTO lane_units FROM cluster_db_plugin.permit_grants WHERE pool_id=p_pool AND status='ACTIVE' AND lane='static';
 END IF;
 IF lane_name='static' AND lane_units>=3 THEN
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
  WHEN 'admin.job' THEN
   IF jsonb_array_length(p_args)=2 THEN
    IF jsonb_typeof(p_args->1)='object' THEN
     SELECT cluster_db_plugin.db02_batch_job_record((p_args->>0)::uuid,p_args->1) INTO value;
    ELSE
     SELECT cluster_db_plugin.db02_batch_job_list((p_args->>0)::uuid,(p_args->>1)::integer) INTO value;
    END IF;
   ELSE RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
  WHEN 'db02.topology' THEN
   IF jsonb_array_length(p_args)=1 THEN
    SELECT cluster_db_plugin.db02_topology_snapshot((p_args->>0)::uuid) INTO value;
   ELSIF jsonb_array_length(p_args)=2 THEN
    SELECT cluster_db_plugin.db02_node_upsert((p_args->>0)::uuid,p_args->1) INTO value;
   ELSE RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
  WHEN 'db02.migration' THEN
   IF jsonb_array_length(p_args)<>2 THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
   SELECT cluster_db_plugin.db02_migration_upsert((p_args->>0)::uuid,p_args->1) INTO value;
  WHEN 'db02.bill' THEN
   IF jsonb_array_length(p_args)=3 THEN
    SELECT cluster_db_plugin.chat_usage_bill_record((p_args->>0)::uuid,(p_args->>1)::uuid,p_args->2) INTO value;
   ELSIF jsonb_array_length(p_args)=5 THEN
    SELECT cluster_db_plugin.chat_usage_bill_list((p_args->>0)::uuid,(p_args->>1)::uuid,(p_args->>2)::timestamptz,(p_args->>3)::timestamptz,(p_args->>4)::integer) INTO value;
   ELSE RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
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
