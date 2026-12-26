-- DB02 only (v4). Authoritative global permit pools, retry budget windows,
-- tenant/operation policies, durable jobs, attempts, and fenced leasing.
-- DB01 v3 and DB03 v1 do not install this migration. Prior DB02 v1..v3 remain byte-identical.

CREATE TABLE cluster_db_plugin.permit_pools (
  pool_id text PRIMARY KEY CHECK (pool_id ~ '^[a-z][a-z0-9._-]{0,63}$'),
  target_cluster text NOT NULL CHECK (target_cluster IN ('DB01','DB02','DB03')),
  hard_cap integer NOT NULL CHECK (hard_cap > 0),
  soft_limit integer NOT NULL CHECK (soft_limit > 0 AND soft_limit <= hard_cap),
  max_lease_ms integer NOT NULL CHECK (max_lease_ms > 0),
  quarantine_ms integer NOT NULL CHECK (quarantine_ms > 0),
  max_batch_units integer NOT NULL CHECK (max_batch_units >= 1 AND max_batch_units <= hard_cap),
  retry_budget_max integer NOT NULL CHECK (retry_budget_max >= 0),
  retry_window_ms integer NOT NULL CHECK (retry_window_ms > 0),
  next_token bigint NOT NULL DEFAULT 0 CHECK (next_token >= 0),
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE cluster_db_plugin.permit_grants (
  permit_id uuid PRIMARY KEY,
  pool_id text NOT NULL REFERENCES cluster_db_plugin.permit_pools(pool_id),
  tenant_id uuid,
  operation_id uuid,
  owner_id uuid NOT NULL,
  units integer NOT NULL CHECK (units > 0),
  token bigint NOT NULL CHECK (token > 0),
  status text NOT NULL CHECK (status IN ('ACTIVE','QUARANTINED','RELEASED')),
  acquired_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_until timestamptz NOT NULL,
  quarantine_until timestamptz,
  released_at timestamptz,
  outcome text,
  UNIQUE (pool_id, token),
  CHECK (
    (status = 'ACTIVE' AND quarantine_until IS NULL AND released_at IS NULL)
    OR (status = 'QUARANTINED' AND quarantine_until IS NOT NULL AND released_at IS NULL)
    OR (status = 'RELEASED' AND released_at IS NOT NULL)
  )
);
CREATE INDEX permit_grants_pool_live ON cluster_db_plugin.permit_grants(pool_id, status, lease_until)
  WHERE status IN ('ACTIVE','QUARANTINED');
CREATE UNIQUE INDEX permit_grants_pool_op_live ON cluster_db_plugin.permit_grants(pool_id, operation_id)
  WHERE operation_id IS NOT NULL AND status IN ('ACTIVE','QUARANTINED');

CREATE TABLE cluster_db_plugin.permit_retry_windows (
  pool_id text NOT NULL REFERENCES cluster_db_plugin.permit_pools(pool_id),
  bucket_id bigint NOT NULL CHECK (bucket_id >= 0),
  used integer NOT NULL DEFAULT 0 CHECK (used >= 0),
  PRIMARY KEY (pool_id, bucket_id)
);

CREATE TABLE cluster_db_plugin.tenant_operation_policies (
  tenant_id uuid NOT NULL,
  operation_name text NOT NULL CHECK (operation_name ~ '^[a-z][a-z0-9._-]{0,63}$'),
  priority_class text NOT NULL CHECK (priority_class IN ('interactive','normal','maintenance')),
  max_concurrency integer CHECK (max_concurrency IS NULL OR max_concurrency > 0),
  max_batch_size integer CHECK (max_batch_size IS NULL OR max_batch_size > 0),
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, operation_name)
);

CREATE TABLE cluster_db_plugin.scheduler_jobs (
  job_id uuid PRIMARY KEY,
  job_type text NOT NULL CHECK (job_type ~ '^[a-z][a-z0-9._-]{0,63}$'),
  tenant_id uuid,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 128),
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  payload jsonb NOT NULL CHECK (octet_length(payload::text) <= 16384),
  priority integer NOT NULL DEFAULT 0 CHECK (priority BETWEEN -100 AND 100),
  status text NOT NULL CHECK (status IN ('PENDING','RUNNING','COMPLETED','FAILED','CANCELLED','DEAD_LETTER')),
  run_after timestamptz NOT NULL DEFAULT clock_timestamp(),
  max_attempts integer NOT NULL CHECK (max_attempts BETWEEN 1 AND 100),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_lease_ms integer NOT NULL CHECK (max_lease_ms > 0),
  lease_owner uuid,
  lease_token bigint NOT NULL DEFAULT 0 CHECK (lease_token >= 0),
  lease_until timestamptz,
  checkpoint jsonb CHECK (checkpoint IS NULL OR octet_length(checkpoint::text) <= 16384),
  checkpoint_version bigint NOT NULL DEFAULT 0 CHECK (checkpoint_version >= 0),
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  UNIQUE (job_type, idempotency_key),
  CHECK ((status = 'RUNNING') = (lease_owner IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE INDEX scheduler_jobs_claimable ON cluster_db_plugin.scheduler_jobs(priority DESC, run_after ASC, created_at ASC, job_id ASC)
  WHERE status IN ('PENDING','RUNNING');

CREATE TABLE cluster_db_plugin.scheduler_job_attempts (
  attempt_id uuid PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES cluster_db_plugin.scheduler_jobs(job_id),
  attempt_no integer NOT NULL CHECK (attempt_no > 0),
  lease_owner uuid NOT NULL,
  lease_token bigint NOT NULL CHECK (lease_token > 0),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  outcome text,
  error_code text,
  checkpoint_version bigint NOT NULL DEFAULT 0 CHECK (checkpoint_version >= 0),
  UNIQUE (job_id, lease_token)
);

-- Owner-only helper: validates exact DB02 v4 target identity inside every runtime call.
CREATE FUNCTION cluster_db_plugin.assert_scheduler_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF p_instance IS NULL OR NOT EXISTS(
    SELECT 1 FROM cluster_db_plugin.identity() n
    WHERE n.cluster_id='DB02' AND n.node_id='DB02-01' AND n.instance_id=p_instance AND n.schema_version=4
  ) THEN RAISE EXCEPTION 'SCHEDULER_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;

-- Owner-only provisioning helpers (never granted to runtime role).
CREATE FUNCTION cluster_db_plugin.register_permit_pool(
  p_pool_id text, p_target_cluster text, p_hard_cap integer, p_soft_limit integer,
  p_max_lease_ms integer, p_quarantine_ms integer, p_max_batch_units integer,
  p_retry_budget_max integer, p_retry_window_ms integer
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE row cluster_db_plugin.permit_pools%ROWTYPE;
BEGIN
  IF p_pool_id IS NULL OR p_pool_id !~ '^[a-z][a-z0-9._-]{0,63}$'
    OR p_target_cluster NOT IN ('DB01','DB02','DB03')
    OR p_hard_cap IS NULL OR p_hard_cap <= 0
    OR p_soft_limit IS NULL OR p_soft_limit <= 0 OR p_soft_limit > p_hard_cap
    OR p_max_lease_ms IS NULL OR p_max_lease_ms <= 0
    OR p_quarantine_ms IS NULL OR p_quarantine_ms <= 0
    OR p_max_batch_units IS NULL OR p_max_batch_units < 1 OR p_max_batch_units > p_hard_cap
    OR p_retry_budget_max IS NULL OR p_retry_budget_max < 0
    OR p_retry_window_ms IS NULL OR p_retry_window_ms <= 0
  THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
  INSERT INTO cluster_db_plugin.permit_pools(
    pool_id, target_cluster, hard_cap, soft_limit, max_lease_ms, quarantine_ms,
    max_batch_units, retry_budget_max, retry_window_ms, updated_at
  ) VALUES (
    p_pool_id, p_target_cluster, p_hard_cap, p_soft_limit, p_max_lease_ms, p_quarantine_ms,
    p_max_batch_units, p_retry_budget_max, p_retry_window_ms, clock_timestamp()
  )
  ON CONFLICT (pool_id) DO UPDATE SET
    target_cluster = EXCLUDED.target_cluster,
    hard_cap = EXCLUDED.hard_cap,
    soft_limit = EXCLUDED.soft_limit,
    max_lease_ms = EXCLUDED.max_lease_ms,
    quarantine_ms = EXCLUDED.quarantine_ms,
    max_batch_units = EXCLUDED.max_batch_units,
    retry_budget_max = EXCLUDED.retry_budget_max,
    retry_window_ms = EXCLUDED.retry_window_ms,
    updated_at = clock_timestamp()
  RETURNING * INTO row;
  RETURN jsonb_build_object(
    'poolId', row.pool_id, 'targetCluster', row.target_cluster,
    'hardCap', row.hard_cap, 'softLimit', row.soft_limit,
    'maxLeaseMs', row.max_lease_ms, 'quarantineMs', row.quarantine_ms,
    'maxBatchUnits', row.max_batch_units, 'retryBudgetMax', row.retry_budget_max,
    'retryWindowMs', row.retry_window_ms, 'enabled', row.enabled
  );
END $$;

CREATE FUNCTION cluster_db_plugin.set_tenant_operation_policy(
  p_tenant uuid, p_operation text, p_priority_class text,
  p_max_concurrency integer, p_max_batch_size integer, p_enabled boolean
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE row cluster_db_plugin.tenant_operation_policies%ROWTYPE;
BEGIN
  IF p_tenant IS NULL OR p_operation IS NULL OR p_operation !~ '^[a-z][a-z0-9._-]{0,63}$'
    OR p_priority_class NOT IN ('interactive','normal','maintenance')
    OR (p_max_concurrency IS NOT NULL AND p_max_concurrency <= 0)
    OR (p_max_batch_size IS NOT NULL AND p_max_batch_size <= 0)
    OR p_enabled IS NULL
  THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
  INSERT INTO cluster_db_plugin.tenant_operation_policies(
    tenant_id, operation_name, priority_class, max_concurrency, max_batch_size, enabled, updated_at
  ) VALUES (
    p_tenant, p_operation, p_priority_class, p_max_concurrency, p_max_batch_size, p_enabled, clock_timestamp()
  )
  ON CONFLICT (tenant_id, operation_name) DO UPDATE SET
    priority_class = EXCLUDED.priority_class,
    max_concurrency = EXCLUDED.max_concurrency,
    max_batch_size = EXCLUDED.max_batch_size,
    enabled = EXCLUDED.enabled,
    updated_at = clock_timestamp()
  RETURNING * INTO row;
  RETURN jsonb_build_object(
    'tenantId', row.tenant_id, 'operationName', row.operation_name,
    'priorityClass', row.priority_class, 'maxConcurrency', row.max_concurrency,
    'maxBatchSize', row.max_batch_size, 'enabled', row.enabled
  );
END $$;

CREATE FUNCTION cluster_db_plugin.job_json(j cluster_db_plugin.scheduler_jobs)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object(
    'jobId', j.job_id,
    'jobType', j.job_type,
    'tenantId', j.tenant_id,
    'idempotencyKey', j.idempotency_key,
    'priority', j.priority,
    'status', j.status,
    'attempts', j.attempts,
    'maxAttempts', j.max_attempts,
    'maxLeaseMs', j.max_lease_ms,
    'leaseOwner', j.lease_owner,
    'leaseToken', j.lease_token::text,
    'leaseUntil', j.lease_until,
    'checkpoint', j.checkpoint,
    'checkpointVersion', j.checkpoint_version::text,
    'lastErrorCode', j.last_error_code,
    'runAfter', j.run_after,
    'createdAt', j.created_at,
    'updatedAt', j.updated_at,
    'completedAt', j.completed_at
  )
$$;

-- Runtime-granted permit & retry-budget APIs.
CREATE FUNCTION cluster_db_plugin.acquire_permit(
  p_instance uuid, p_pool text, p_owner uuid, p_tenant uuid, p_operation_id uuid,
  p_operation_name text, p_units integer, p_ttl_ms integer, p_effective_limit integer
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  pool cluster_db_plugin.permit_pools%ROWTYPE;
  pol cluster_db_plugin.tenant_operation_policies%ROWTYPE;
  t timestamptz;
  in_use integer;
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
  THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;

  SELECT * INTO pool FROM cluster_db_plugin.permit_pools WHERE pool_id = p_pool FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PERMIT_POOL_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF p_units > pool.max_batch_units OR p_ttl_ms > pool.max_lease_ms THEN
    RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001';
  END IF;

  t := clock_timestamp();
  -- Lease expiry alone never frees capacity: transition ACTIVE -> QUARANTINED first.
  UPDATE cluster_db_plugin.permit_grants
  SET status = 'QUARANTINED',
      quarantine_until = lease_until + pool.quarantine_ms * interval '1 millisecond',
      outcome = coalesce(outcome, 'lease_expired_quarantined')
  WHERE pool_id = p_pool AND status = 'ACTIVE' AND lease_until <= t;

  -- Only release quarantined grants after the server-side quarantine bound has elapsed.
  UPDATE cluster_db_plugin.permit_grants
  SET status = 'RELEASED',
      released_at = t,
      outcome = coalesce(outcome, 'quarantine_expired')
  WHERE pool_id = p_pool AND status = 'QUARANTINED' AND quarantine_until <= t;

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
        WHERE pool_id = p_pool AND tenant_id = p_tenant AND status IN ('ACTIVE','QUARANTINED');
        IF tenant_in_use + p_units > pol.max_concurrency THEN
          RAISE EXCEPTION 'TENANT_CONCURRENCY_EXCEEDED' USING ERRCODE='P0001';
        END IF;
      END IF;
    END IF;
  END IF;

  effective_cap := LEAST(pool.hard_cap, pool.soft_limit, COALESCE(p_effective_limit, pool.hard_cap));
  SELECT coalesce(sum(units), 0)::integer,
         min(CASE WHEN status = 'ACTIVE' THEN lease_until ELSE quarantine_until END)
  INTO in_use, nearest_ts
  FROM cluster_db_plugin.permit_grants
  WHERE pool_id = p_pool AND status IN ('ACTIVE','QUARANTINED');

  IF in_use + p_units > effective_cap THEN
    retry_after := CASE
      WHEN nearest_ts IS NULL THEN pool.quarantine_ms
      ELSE GREATEST(1, LEAST(pool.max_lease_ms + pool.quarantine_ms,
        ceil(extract(epoch from (nearest_ts - t)) * 1000)::integer))
    END;
    RETURN jsonb_build_object(
      'granted', false, 'reason', 'POOL_EXHAUSTED',
      'inUse', in_use, 'effectiveCap', effective_cap, 'hardCap', pool.hard_cap,
      'retryAfterMs', retry_after
    );
  END IF;

  new_token := pool.next_token + 1;
  new_id := gen_random_uuid();
  new_until := t + p_ttl_ms * interval '1 millisecond';
  UPDATE cluster_db_plugin.permit_pools SET next_token = new_token, updated_at = t WHERE pool_id = p_pool;
  INSERT INTO cluster_db_plugin.permit_grants(
    permit_id, pool_id, tenant_id, operation_id, owner_id, units, token,
    status, acquired_at, lease_until
  ) VALUES (
    new_id, p_pool, p_tenant, p_operation_id, p_owner, p_units, new_token,
    'ACTIVE', t, new_until
  );
  RETURN jsonb_build_object(
    'granted', true, 'permitId', new_id, 'poolId', p_pool,
    'token', new_token::text, 'units', p_units,
    'leaseUntil', new_until, 'inUse', in_use + p_units,
    'effectiveCap', effective_cap, 'hardCap', pool.hard_cap
  );
END $$;

CREATE FUNCTION cluster_db_plugin.renew_permit(
  p_instance uuid, p_permit_id uuid, p_owner uuid, p_token bigint, p_ttl_ms integer
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  g cluster_db_plugin.permit_grants%ROWTYPE;
  pool cluster_db_plugin.permit_pools%ROWTYPE;
  t timestamptz;
  next_until timestamptz;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_permit_id IS NULL OR p_owner IS NULL OR p_token IS NULL OR p_token <= 0
    OR p_ttl_ms IS NULL OR p_ttl_ms <= 0
  THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
  SELECT * INTO g FROM cluster_db_plugin.permit_grants WHERE permit_id = p_permit_id FOR UPDATE;
  t := clock_timestamp();
  IF NOT FOUND OR g.status <> 'ACTIVE' OR g.owner_id IS DISTINCT FROM p_owner
    OR g.token IS DISTINCT FROM p_token OR g.lease_until <= t
  THEN RAISE EXCEPTION 'PERMIT_REJECTED' USING ERRCODE='P0001'; END IF;
  SELECT * INTO pool FROM cluster_db_plugin.permit_pools WHERE pool_id = g.pool_id;
  IF p_ttl_ms > pool.max_lease_ms THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
  next_until := t + p_ttl_ms * interval '1 millisecond';
  UPDATE cluster_db_plugin.permit_grants SET lease_until = next_until WHERE permit_id = p_permit_id;
  RETURN jsonb_build_object('permitId', p_permit_id, 'status', 'ACTIVE', 'leaseUntil', next_until);
END $$;

CREATE FUNCTION cluster_db_plugin.release_permit(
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
  t := clock_timestamp();
  IF g.status = 'RELEASED' THEN
    RETURN jsonb_build_object('permitId', p_permit_id, 'status', 'RELEASED', 'outcome', g.outcome);
  END IF;
  IF p_outcome = 'unknown' THEN
    SELECT * INTO pool FROM cluster_db_plugin.permit_pools WHERE pool_id = g.pool_id;
    q_until := coalesce(g.quarantine_until, t + pool.quarantine_ms * interval '1 millisecond');
    UPDATE cluster_db_plugin.permit_grants
    SET status = 'QUARANTINED', quarantine_until = q_until, outcome = 'unknown'
    WHERE permit_id = p_permit_id;
    RETURN jsonb_build_object('permitId', p_permit_id, 'status', 'QUARANTINED', 'quarantineUntil', q_until, 'outcome', 'unknown');
  END IF;
  IF g.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'PERMIT_REJECTED' USING ERRCODE='P0001';
  END IF;
  UPDATE cluster_db_plugin.permit_grants
  SET status = 'RELEASED', released_at = t, outcome = p_outcome
  WHERE permit_id = p_permit_id;
  RETURN jsonb_build_object('permitId', p_permit_id, 'status', 'RELEASED', 'outcome', p_outcome);
END $$;

CREATE FUNCTION cluster_db_plugin.reconcile_permit(
  p_instance uuid, p_permit_id uuid, p_owner uuid, p_token bigint, p_reconciled_outcome text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  g cluster_db_plugin.permit_grants%ROWTYPE;
  t timestamptz;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_permit_id IS NULL OR p_owner IS NULL OR p_token IS NULL OR p_token <= 0
    OR p_reconciled_outcome IS NULL OR p_reconciled_outcome NOT IN ('committed','confirmed_aborted','failed')
  THEN RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
  SELECT * INTO g FROM cluster_db_plugin.permit_grants WHERE permit_id = p_permit_id FOR UPDATE;
  IF NOT FOUND OR g.owner_id IS DISTINCT FROM p_owner OR g.token IS DISTINCT FROM p_token THEN
    RAISE EXCEPTION 'PERMIT_REJECTED' USING ERRCODE='P0001';
  END IF;
  t := clock_timestamp();
  IF g.status = 'RELEASED' THEN
    RETURN jsonb_build_object('permitId', p_permit_id, 'status', 'RELEASED', 'outcome', g.outcome);
  END IF;
  IF g.status = 'ACTIVE' AND g.lease_until > t THEN
    RAISE EXCEPTION 'PERMIT_REJECTED' USING ERRCODE='P0001';
  END IF;
  UPDATE cluster_db_plugin.permit_grants
  SET status = 'RELEASED', released_at = t, outcome = p_reconciled_outcome
  WHERE permit_id = p_permit_id;
  RETURN jsonb_build_object('permitId', p_permit_id, 'status', 'RELEASED', 'outcome', p_reconciled_outcome);
END $$;

CREATE FUNCTION cluster_db_plugin.consume_retry_budget(
  p_instance uuid, p_pool text, p_units integer
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  pool cluster_db_plugin.permit_pools%ROWTYPE;
  t timestamptz;
  now_ms bigint;
  bucket bigint;
  cur_used integer;
  retry_after integer;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_pool IS NULL OR p_units IS NULL OR p_units <= 0 THEN
    RAISE EXCEPTION 'PERMIT_INPUT_INVALID' USING ERRCODE='P0001';
  END IF;
  SELECT * INTO pool FROM cluster_db_plugin.permit_pools WHERE pool_id = p_pool FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PERMIT_POOL_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  t := clock_timestamp();
  now_ms := floor(extract(epoch from t) * 1000)::bigint;
  bucket := now_ms / pool.retry_window_ms;
  DELETE FROM cluster_db_plugin.permit_retry_windows WHERE pool_id = p_pool AND bucket_id < bucket - 2;
  SELECT used INTO cur_used FROM cluster_db_plugin.permit_retry_windows WHERE pool_id = p_pool AND bucket_id = bucket;
  cur_used := coalesce(cur_used, 0);
  IF NOT pool.enabled OR cur_used + p_units > pool.retry_budget_max THEN
    retry_after := GREATEST(1, pool.retry_window_ms - (now_ms % pool.retry_window_ms)::integer);
    RETURN jsonb_build_object(
      'allowed', false, 'used', cur_used, 'limit', pool.retry_budget_max,
      'remaining', GREATEST(0, pool.retry_budget_max - cur_used),
      'retryAfterMs', retry_after
    );
  END IF;
  INSERT INTO cluster_db_plugin.permit_retry_windows(pool_id, bucket_id, used)
  VALUES (p_pool, bucket, p_units)
  ON CONFLICT (pool_id, bucket_id) DO UPDATE SET used = cluster_db_plugin.permit_retry_windows.used + p_units
  RETURNING used INTO cur_used;
  RETURN jsonb_build_object(
    'allowed', true, 'used', cur_used, 'limit', pool.retry_budget_max,
    'remaining', GREATEST(0, pool.retry_budget_max - cur_used),
    'retryAfterMs', 0
  );
END $$;

CREATE FUNCTION cluster_db_plugin.permit_pool_status(
  p_instance uuid, p_pool text
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  pool cluster_db_plugin.permit_pools%ROWTYPE;
  t timestamptz;
  bucket bigint;
  active_units integer;
  quarantined_units integer;
  retry_used integer;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  SELECT * INTO pool FROM cluster_db_plugin.permit_pools WHERE pool_id = p_pool;
  IF NOT FOUND THEN RAISE EXCEPTION 'PERMIT_POOL_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  t := clock_timestamp();
  bucket := floor(extract(epoch from t) * 1000)::bigint / pool.retry_window_ms;
  SELECT coalesce(sum(units) FILTER (WHERE status = 'ACTIVE' AND lease_until > t), 0)::integer,
         coalesce(sum(units) FILTER (WHERE (status = 'QUARANTINED' AND quarantine_until > t) OR (status = 'ACTIVE' AND lease_until <= t)), 0)::integer
  INTO active_units, quarantined_units
  FROM cluster_db_plugin.permit_grants
  WHERE pool_id = p_pool AND status IN ('ACTIVE','QUARANTINED');
  SELECT coalesce(used, 0)::integer INTO retry_used
  FROM cluster_db_plugin.permit_retry_windows WHERE pool_id = p_pool AND bucket_id = bucket;
  RETURN jsonb_build_object(
    'poolId', pool.pool_id, 'targetCluster', pool.target_cluster,
    'hardCap', pool.hard_cap, 'softLimit', pool.soft_limit,
    'activeUnits', active_units, 'quarantinedUnits', quarantined_units,
    'retryUsed', coalesce(retry_used, 0), 'retryLimit', pool.retry_budget_max,
    'enabled', pool.enabled
  );
END $$;

-- Runtime-granted durable job scheduler APIs.
CREATE FUNCTION cluster_db_plugin.enqueue_job(
  p_instance uuid, p_job_type text, p_tenant uuid, p_idempotency_key text,
  p_payload jsonb, p_priority integer, p_delay_ms integer,
  p_max_attempts integer, p_max_lease_ms integer
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  hash text;
  row cluster_db_plugin.scheduler_jobs%ROWTYPE;
  t timestamptz;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_job_type IS NULL OR p_job_type !~ '^[a-z][a-z0-9._-]{0,63}$'
    OR p_idempotency_key IS NULL OR char_length(p_idempotency_key) NOT BETWEEN 1 AND 128
    OR p_payload IS NULL OR octet_length(p_payload::text) > 16384
    OR p_priority IS NULL OR p_priority NOT BETWEEN -100 AND 100
    OR p_delay_ms IS NULL OR p_delay_ms < 0
    OR p_max_attempts IS NULL OR p_max_attempts NOT BETWEEN 1 AND 100
    OR p_max_lease_ms IS NULL OR p_max_lease_ms <= 0
  THEN RAISE EXCEPTION 'JOB_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
  hash := encode(sha256(convert_to(jsonb_build_array(p_job_type, p_tenant, p_idempotency_key, p_payload)::text, 'UTF8')), 'hex');
  t := clock_timestamp();
  INSERT INTO cluster_db_plugin.scheduler_jobs(
    job_id, job_type, tenant_id, idempotency_key, payload_hash, payload,
    priority, status, run_after, max_attempts, max_lease_ms, created_at, updated_at
  ) VALUES (
    gen_random_uuid(), p_job_type, p_tenant, p_idempotency_key, hash, p_payload,
    p_priority, 'PENDING', t + p_delay_ms * interval '1 millisecond', p_max_attempts, p_max_lease_ms, t, t
  )
  ON CONFLICT (job_type, idempotency_key) DO NOTHING
  RETURNING * INTO row;
  IF FOUND THEN
    RETURN cluster_db_plugin.job_json(row) || jsonb_build_object('duplicate', false);
  END IF;
  SELECT * INTO row FROM cluster_db_plugin.scheduler_jobs
  WHERE job_type = p_job_type AND idempotency_key = p_idempotency_key;
  IF row.payload_hash IS DISTINCT FROM hash THEN
    RAISE EXCEPTION 'JOB_PAYLOAD_CONFLICT' USING ERRCODE='P0001';
  END IF;
  RETURN cluster_db_plugin.job_json(row) || jsonb_build_object('duplicate', true);
END $$;

CREATE FUNCTION cluster_db_plugin.claim_job(
  p_instance uuid, p_job_types text[], p_owner uuid, p_ttl_ms integer
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  j cluster_db_plugin.scheduler_jobs%ROWTYPE;
  t timestamptz;
  eff_ttl integer;
  next_token bigint;
  next_until timestamptz;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_owner IS NULL OR p_ttl_ms IS NULL OR p_ttl_ms <= 0
    OR (p_job_types IS NOT NULL AND array_length(p_job_types, 1) IS NULL)
  THEN RAISE EXCEPTION 'JOB_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
  LOOP
    t := clock_timestamp();
    SELECT * INTO j
    FROM cluster_db_plugin.scheduler_jobs
    WHERE (p_job_types IS NULL OR job_type = ANY(p_job_types))
      AND ((status = 'PENDING' AND run_after <= t) OR (status = 'RUNNING' AND lease_until <= t))
    ORDER BY priority DESC, run_after ASC, created_at ASC, job_id ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN NULL; END IF;

    IF j.status = 'RUNNING' THEN
      UPDATE cluster_db_plugin.scheduler_job_attempts
      SET finished_at = t, outcome = 'EXPIRED', error_code = 'LEASE_EXPIRED'
      WHERE job_id = j.job_id AND lease_token = j.lease_token AND finished_at IS NULL;
      IF j.attempts >= j.max_attempts THEN
        UPDATE cluster_db_plugin.scheduler_jobs
        SET status = 'DEAD_LETTER', lease_owner = NULL, lease_until = NULL,
            last_error_code = 'LEASE_EXPIRED', updated_at = t
        WHERE job_id = j.job_id;
        CONTINUE;
      END IF;
    END IF;

    eff_ttl := LEAST(p_ttl_ms, j.max_lease_ms);
    next_token := j.lease_token + 1;
    next_until := t + eff_ttl * interval '1 millisecond';
    UPDATE cluster_db_plugin.scheduler_jobs
    SET status = 'RUNNING', attempts = attempts + 1,
        lease_owner = p_owner, lease_token = next_token, lease_until = next_until,
        updated_at = t
    WHERE job_id = j.job_id
    RETURNING * INTO j;

    INSERT INTO cluster_db_plugin.scheduler_job_attempts(
      attempt_id, job_id, attempt_no, lease_owner, lease_token, started_at, checkpoint_version
    ) VALUES (
      gen_random_uuid(), j.job_id, j.attempts, p_owner, next_token, t, j.checkpoint_version
    );
    RETURN cluster_db_plugin.job_json(j) || jsonb_build_object('payload', j.payload);
  END LOOP;
END $$;

CREATE FUNCTION cluster_db_plugin.checkpoint_job(
  p_instance uuid, p_job_id uuid, p_owner uuid, p_token bigint,
  p_expected_version bigint, p_checkpoint jsonb, p_renew_ms integer
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  j cluster_db_plugin.scheduler_jobs%ROWTYPE;
  t timestamptz;
  next_until timestamptz;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_job_id IS NULL OR p_owner IS NULL OR p_token IS NULL OR p_token <= 0
    OR p_expected_version IS NULL OR p_expected_version < 0
    OR (p_checkpoint IS NOT NULL AND octet_length(p_checkpoint::text) > 16384)
    OR (p_renew_ms IS NOT NULL AND p_renew_ms <= 0)
  THEN RAISE EXCEPTION 'JOB_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
  SELECT * INTO j FROM cluster_db_plugin.scheduler_jobs WHERE job_id = p_job_id FOR UPDATE;
  t := clock_timestamp();
  IF NOT FOUND OR j.status <> 'RUNNING' OR j.lease_owner IS DISTINCT FROM p_owner
    OR j.lease_token IS DISTINCT FROM p_token OR j.lease_until <= t
  THEN RAISE EXCEPTION 'JOB_LEASE_REJECTED' USING ERRCODE='P0001'; END IF;
  IF j.checkpoint_version IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'JOB_CHECKPOINT_CONFLICT' USING ERRCODE='P0001';
  END IF;
  next_until := CASE
    WHEN p_renew_ms IS NULL THEN j.lease_until
    ELSE t + LEAST(p_renew_ms, j.max_lease_ms) * interval '1 millisecond'
  END;
  UPDATE cluster_db_plugin.scheduler_jobs
  SET checkpoint = p_checkpoint, checkpoint_version = checkpoint_version + 1,
      lease_until = next_until, updated_at = t
  WHERE job_id = p_job_id
  RETURNING * INTO j;
  UPDATE cluster_db_plugin.scheduler_job_attempts
  SET checkpoint_version = j.checkpoint_version
  WHERE job_id = p_job_id AND lease_token = p_token;
  RETURN cluster_db_plugin.job_json(j);
END $$;

CREATE FUNCTION cluster_db_plugin.complete_job(
  p_instance uuid, p_job_id uuid, p_owner uuid, p_token bigint,
  p_expected_version bigint, p_checkpoint jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  j cluster_db_plugin.scheduler_jobs%ROWTYPE;
  t timestamptz;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_job_id IS NULL OR p_owner IS NULL OR p_token IS NULL OR p_token <= 0
    OR p_expected_version IS NULL OR p_expected_version < 0
    OR (p_checkpoint IS NOT NULL AND octet_length(p_checkpoint::text) > 16384)
  THEN RAISE EXCEPTION 'JOB_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
  SELECT * INTO j FROM cluster_db_plugin.scheduler_jobs WHERE job_id = p_job_id FOR UPDATE;
  t := clock_timestamp();
  IF NOT FOUND OR j.status <> 'RUNNING' OR j.lease_owner IS DISTINCT FROM p_owner
    OR j.lease_token IS DISTINCT FROM p_token OR j.lease_until <= t
  THEN RAISE EXCEPTION 'JOB_LEASE_REJECTED' USING ERRCODE='P0001'; END IF;
  IF j.checkpoint_version IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'JOB_CHECKPOINT_CONFLICT' USING ERRCODE='P0001';
  END IF;
  UPDATE cluster_db_plugin.scheduler_jobs
  SET status = 'COMPLETED', checkpoint = coalesce(p_checkpoint, checkpoint),
      checkpoint_version = checkpoint_version + CASE WHEN p_checkpoint IS NULL THEN 0 ELSE 1 END,
      lease_owner = NULL, lease_until = NULL, last_error_code = NULL,
      updated_at = t, completed_at = t
  WHERE job_id = p_job_id
  RETURNING * INTO j;
  UPDATE cluster_db_plugin.scheduler_job_attempts
  SET finished_at = t, outcome = 'COMPLETED', checkpoint_version = j.checkpoint_version
  WHERE job_id = p_job_id AND lease_token = p_token;
  RETURN cluster_db_plugin.job_json(j);
END $$;

CREATE FUNCTION cluster_db_plugin.fail_job(
  p_instance uuid, p_job_id uuid, p_owner uuid, p_token bigint,
  p_error_code text, p_backoff_ms integer, p_retryable boolean
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  j cluster_db_plugin.scheduler_jobs%ROWTYPE;
  t timestamptz;
  next_status text;
  next_run timestamptz;
  safe_err text;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_job_id IS NULL OR p_owner IS NULL OR p_token IS NULL OR p_token <= 0
    OR p_backoff_ms IS NULL OR p_backoff_ms < 0 OR p_retryable IS NULL
  THEN RAISE EXCEPTION 'JOB_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
  safe_err := CASE
    WHEN p_error_code IS NOT NULL AND p_error_code ~ '^[A-Z0-9_]{1,64}$' THEN p_error_code
    ELSE 'JOB_FAILED'
  END;
  SELECT * INTO j FROM cluster_db_plugin.scheduler_jobs WHERE job_id = p_job_id FOR UPDATE;
  t := clock_timestamp();
  IF NOT FOUND OR j.status <> 'RUNNING' OR j.lease_owner IS DISTINCT FROM p_owner
    OR j.lease_token IS DISTINCT FROM p_token OR j.lease_until <= t
  THEN RAISE EXCEPTION 'JOB_LEASE_REJECTED' USING ERRCODE='P0001'; END IF;
  IF p_retryable AND j.attempts < j.max_attempts THEN
    next_status := 'PENDING';
    next_run := t + p_backoff_ms * interval '1 millisecond';
  ELSIF p_retryable THEN
    next_status := 'DEAD_LETTER';
    next_run := j.run_after;
  ELSE
    next_status := 'FAILED';
    next_run := j.run_after;
  END IF;
  UPDATE cluster_db_plugin.scheduler_jobs
  SET status = next_status, run_after = next_run,
      lease_owner = NULL, lease_until = NULL, last_error_code = safe_err,
      updated_at = t
  WHERE job_id = p_job_id
  RETURNING * INTO j;
  UPDATE cluster_db_plugin.scheduler_job_attempts
  SET finished_at = t, outcome = next_status, error_code = safe_err
  WHERE job_id = p_job_id AND lease_token = p_token;
  RETURN cluster_db_plugin.job_json(j);
END $$;

CREATE FUNCTION cluster_db_plugin.cancel_job(
  p_instance uuid, p_job_id uuid, p_reason text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  j cluster_db_plugin.scheduler_jobs%ROWTYPE;
  t timestamptz;
  safe_reason text;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_job_id IS NULL THEN RAISE EXCEPTION 'JOB_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
  safe_reason := CASE
    WHEN p_reason IS NOT NULL AND p_reason ~ '^[A-Z0-9_]{1,64}$' THEN p_reason
    ELSE 'CANCELLED'
  END;
  SELECT * INTO j FROM cluster_db_plugin.scheduler_jobs WHERE job_id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'JOB_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF j.status IN ('COMPLETED','FAILED','CANCELLED','DEAD_LETTER') THEN
    RETURN cluster_db_plugin.job_json(j);
  END IF;
  t := clock_timestamp();
  IF j.status = 'RUNNING' THEN
    UPDATE cluster_db_plugin.scheduler_job_attempts
    SET finished_at = t, outcome = 'CANCELLED', error_code = safe_reason
    WHERE job_id = p_job_id AND lease_token = j.lease_token AND finished_at IS NULL;
  END IF;
  UPDATE cluster_db_plugin.scheduler_jobs
  SET status = 'CANCELLED', lease_owner = NULL, lease_until = NULL,
      last_error_code = safe_reason, updated_at = t
  WHERE job_id = p_job_id
  RETURNING * INTO j;
  RETURN cluster_db_plugin.job_json(j);
END $$;

CREATE FUNCTION cluster_db_plugin.job_status(
  p_instance uuid, p_job_id uuid
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j cluster_db_plugin.scheduler_jobs%ROWTYPE;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_job_id IS NULL THEN RAISE EXCEPTION 'JOB_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
  SELECT * INTO j FROM cluster_db_plugin.scheduler_jobs WHERE job_id = p_job_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN cluster_db_plugin.job_json(j);
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA cluster_db_plugin FROM PUBLIC;
