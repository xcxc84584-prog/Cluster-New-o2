-- DB02 v5 only. Append-only safety migration (v1..v4 checksums immutable).
-- A client-side abort, lost acknowledgement, lease expiry or missing receipt
-- is not evidence that a remote SQL statement has terminated.
ALTER TABLE cluster_db_plugin.permit_grants
  ADD COLUMN permit_class text NOT NULL DEFAULT 'work' CHECK (permit_class IN ('work','reconciliation')),
  ADD COLUMN operation_name text CHECK (operation_name IS NULL OR operation_name ~ '^[a-z][a-z0-9._-]{0,63}$');

-- An old v4 timer release could already have allowed a duplicate operation
-- grant. Keep every old ambiguous grant occupied; new grants remain unique
-- under the authoritative pool-row lock and operation-id check.
DROP INDEX cluster_db_plugin.permit_grants_pool_op_live;
CREATE INDEX permit_grants_pool_op_live ON cluster_db_plugin.permit_grants(pool_id,operation_id)
  WHERE operation_id IS NOT NULL AND status IN ('ACTIVE','QUARANTINED');

-- Fence the v4 runtime while upgrading. The old provider cannot safely certify
-- failed dispatches. Re-isolate legacy quarantine-based releases as well as
-- live grants, because v4 could have freed capacity on a timer. An operator
-- must drain/fence v4 workers and reconcile these records before reopening.
UPDATE cluster_db_plugin.permit_grants g
SET status='QUARANTINED', released_at=NULL, outcome='legacy_unverified',
    quarantine_until=coalesce(g.quarantine_until, g.lease_until + p.quarantine_ms * interval '1 millisecond')
FROM cluster_db_plugin.permit_pools p
WHERE g.pool_id=p.pool_id AND
      (g.status IN ('ACTIVE','QUARANTINED') OR
       (g.status='RELEASED' AND (g.quarantine_until IS NOT NULL OR g.released_at>g.lease_until OR
         g.outcome IS NULL OR g.outcome NOT IN ('ok','committed','cancelled_before_dispatch'))));

-- Owner-authenticated terminal evidence is independent of receipt lookup.
-- Only a hash of the externally verified proof is stored (never raw secrets,
-- SQL payload, connection URI or provider response). Its exact grant identity
-- and authority are audited. The restricted worker role cannot record proofs.
CREATE TABLE cluster_db_plugin.permit_terminal_evidence (
  permit_id uuid PRIMARY KEY REFERENCES cluster_db_plugin.permit_grants(permit_id),
  token bigint NOT NULL CHECK (token>0),
  owner_id uuid NOT NULL,
  operation_id uuid,
  kind text NOT NULL CHECK (kind IN ('authoritative_operation_terminal','server_terminal_response','server_cancel_confirmed','server_execution_bound_confirmed')),
  proof_sha256 text NOT NULL CHECK (proof_sha256 ~ '^[0-9a-f]{64}$'),
  outcome text NOT NULL CHECK(outcome IN ('ok','committed','confirmed_aborted','failed')),
  recorded_by name NOT NULL DEFAULT session_user,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);



CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_scheduler_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF p_instance IS NULL OR NOT EXISTS(
    SELECT 1 FROM cluster_db_plugin.identity() n
    WHERE n.cluster_id='DB02' AND n.node_id='DB02-01' AND n.instance_id=p_instance AND n.schema_version=5
  ) THEN RAISE EXCEPTION 'SCHEDULER_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;

CREATE OR REPLACE FUNCTION cluster_db_plugin.acquire_permit(
  p_instance uuid, p_pool text, p_owner uuid, p_tenant uuid, p_operation_id uuid,
  p_operation_name text, p_units integer, p_ttl_ms integer, p_effective_limit integer
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'SCHEDULER_UPGRADE_REQUIRED' USING ERRCODE='P0001';
END $$;

CREATE FUNCTION cluster_db_plugin.acquire_permit_v5(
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

  reserve_cap := CASE WHEN pool.target_cluster='DB01' THEN 1 ELSE 0 END;
  class_name := CASE WHEN p_operation_name='resource.operation' THEN 'reconciliation' ELSE 'work' END;
  IF class_name='reconciliation' AND
      (reserve_cap=0 OR p_units<>1 OR p_tenant IS NULL OR p_operation_id IS NOT NULL)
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

-- Old runtime recovery endpoint is now an idempotent proof-status check;
-- it cannot create evidence or release capacity merely by asserting outcome.
CREATE OR REPLACE FUNCTION cluster_db_plugin.reconcile_permit(
  p_instance uuid, p_permit_id uuid, p_owner uuid, p_token bigint, p_reconciled_outcome text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g cluster_db_plugin.permit_grants%ROWTYPE;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  SELECT * INTO g FROM cluster_db_plugin.permit_grants WHERE permit_id=p_permit_id FOR UPDATE;
  IF NOT FOUND OR g.owner_id IS DISTINCT FROM p_owner OR g.token IS DISTINCT FROM p_token
  THEN RAISE EXCEPTION 'PERMIT_REJECTED' USING ERRCODE='P0001'; END IF;
  IF g.status='RELEASED' AND EXISTS(
    SELECT 1 FROM cluster_db_plugin.permit_terminal_evidence e
      WHERE e.permit_id=g.permit_id AND e.token=g.token AND e.owner_id=g.owner_id
        AND e.outcome=p_reconciled_outcome
  ) THEN
    RETURN jsonb_build_object('permitId',g.permit_id,'status','RELEASED','outcome',g.outcome);
  END IF;
  RAISE EXCEPTION 'PERMIT_TERMINATION_EVIDENCE_REQUIRED' USING ERRCODE='P0001';
END $$;

-- This routine is owner-only, not granted to the scheduler runtime. The
-- authenticated provisioning/operator principal must independently verify
-- terminal evidence (e.g. provider server cancellation or committed, uniquely
-- identified DB01 operation with no overlapping dispatch), hash that proof,
-- and attest it here. Receipt *absence*, estimated deadlines, elapsed client
-- timeout and unconfirmed cancellation are explicitly invalid evidence.
CREATE FUNCTION cluster_db_plugin.confirm_permit_termination(
  p_instance uuid,p_permit_id uuid,p_owner uuid,p_token bigint,
  p_kind text,p_proof_sha256 text,p_outcome text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g cluster_db_plugin.permit_grants%ROWTYPE;
  existing cluster_db_plugin.permit_terminal_evidence%ROWTYPE;
  t timestamptz;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  IF p_permit_id IS NULL OR p_owner IS NULL OR p_token IS NULL OR p_token<=0
      OR p_proof_sha256 IS NULL OR p_proof_sha256 !~ '^[0-9a-f]{64}$'
      OR p_kind IS NULL OR p_kind NOT IN ('authoritative_operation_terminal','server_terminal_response','server_cancel_confirmed','server_execution_bound_confirmed')
      OR p_outcome IS NULL OR p_outcome NOT IN ('ok','committed','confirmed_aborted','failed')
      OR (p_kind='authoritative_operation_terminal' AND p_outcome<>'committed')
  THEN RAISE EXCEPTION 'PERMIT_TERMINATION_EVIDENCE_INVALID' USING ERRCODE='P0001'; END IF;
  SELECT * INTO g FROM cluster_db_plugin.permit_grants WHERE permit_id=p_permit_id FOR UPDATE;
  IF NOT FOUND OR g.owner_id IS DISTINCT FROM p_owner OR g.token IS DISTINCT FROM p_token
  THEN RAISE EXCEPTION 'PERMIT_REJECTED' USING ERRCODE='P0001'; END IF;
  IF p_kind='authoritative_operation_terminal' AND g.operation_id IS NULL
  THEN RAISE EXCEPTION 'PERMIT_TERMINATION_EVIDENCE_INVALID' USING ERRCODE='P0001'; END IF;
  t := clock_timestamp();
  SELECT * INTO existing FROM cluster_db_plugin.permit_terminal_evidence WHERE permit_id=p_permit_id;
  IF FOUND THEN
    IF existing.kind IS DISTINCT FROM p_kind OR existing.proof_sha256 IS DISTINCT FROM p_proof_sha256 OR existing.outcome IS DISTINCT FROM p_outcome
    THEN RAISE EXCEPTION 'PERMIT_TERMINATION_EVIDENCE_CONFLICT' USING ERRCODE='P0001'; END IF;
    RETURN jsonb_build_object('permitId',g.permit_id,'status','RELEASED','outcome',g.outcome,'duplicate',true);
  END IF;
  IF g.status='RELEASED' OR (g.status='ACTIVE' AND g.lease_until>t)
  THEN RAISE EXCEPTION 'PERMIT_REJECTED' USING ERRCODE='P0001'; END IF;
  INSERT INTO cluster_db_plugin.permit_terminal_evidence(permit_id,token,owner_id,operation_id,kind,proof_sha256,outcome)
    VALUES(g.permit_id,g.token,g.owner_id,g.operation_id,p_kind,p_proof_sha256,p_outcome);
  UPDATE cluster_db_plugin.permit_grants SET status='RELEASED', released_at=t, outcome=p_outcome
    WHERE permit_id=g.permit_id;
  RETURN jsonb_build_object('permitId',g.permit_id,'status','RELEASED','outcome',p_outcome,'duplicate',false);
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
  reserve_cap := CASE WHEN pool.target_cluster='DB01' THEN 1 ELSE 0 END;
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

CREATE OR REPLACE FUNCTION cluster_db_plugin.register_permit_pool(
  p_pool_id text, p_target_cluster text, p_hard_cap integer, p_soft_limit integer,
  p_max_lease_ms integer, p_quarantine_ms integer, p_max_batch_units integer,
  p_retry_budget_max integer, p_retry_window_ms integer
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE row cluster_db_plugin.permit_pools%ROWTYPE;
  old_pool cluster_db_plugin.permit_pools%ROWTYPE;
  used integer;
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
  -- Serialize creation races as well as updates before inspecting occupancy.
  PERFORM pg_advisory_xact_lock(hashtextextended('cluster-db-plugin:permit-pool:'||p_pool_id,0));
  SELECT * INTO old_pool FROM cluster_db_plugin.permit_pools WHERE pool_id=p_pool_id FOR UPDATE;
  IF FOUND THEN
    SELECT coalesce(sum(units),0)::integer INTO used FROM cluster_db_plugin.permit_grants
      WHERE pool_id=p_pool_id AND status IN ('ACTIVE','QUARANTINED');
    IF p_hard_cap<used OR (used>0 AND p_target_cluster IS DISTINCT FROM old_pool.target_cluster)
    THEN RAISE EXCEPTION 'PERMIT_POOL_OCCUPIED' USING ERRCODE='P0001'; END IF;
  END IF;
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

CREATE OR REPLACE FUNCTION cluster_db_plugin.claim_job(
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
  THEN RAISE EXCEPTION 'JOB_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
  -- A rolling v4 worker could pass NULL to claim arbitrary job types. Only
  -- an explicit nonempty allow-list from the local handler registry may claim.
  IF p_job_types IS NULL OR cardinality(p_job_types)=0
    OR EXISTS(SELECT 1 FROM unnest(p_job_types) t(type) WHERE t.type IS NULL OR t.type !~ '^[a-z][a-z0-9._-]{0,63}$')
  THEN RAISE EXCEPTION 'JOB_TYPES_REQUIRED' USING ERRCODE='P0001'; END IF;
  LOOP
    t := clock_timestamp();
    SELECT * INTO j
    FROM cluster_db_plugin.scheduler_jobs
    WHERE job_type = ANY(p_job_types)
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

REVOKE ALL ON ALL TABLES IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA cluster_db_plugin FROM PUBLIC;
