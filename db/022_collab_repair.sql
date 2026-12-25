-- Additive migration; apply after 021_collab_renewable_time.sql as schema owner.
-- Zero new tables, zero direct Worker/PUBLIC table grants, preserves all DB021 invariants.
-- Adds:
--   1. Partial unique index for atomic idempotent runtime.create (revision = 0).
--   2. Idempotent create replay inside commit_session_tree (returns 'REPLAYED:<treeId>' when tree_id differs).
--   3. Narrow settle_ready_chat_work() to recycle ONLY confirmed pre-submit / settled READY ai_tasks rows.
--   4. repair_version() readiness marker.
BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS runtime_receipt_create_op_idx
 ON cluster_o2_collab_runtime.runtime_receipt (actor_id, operation_id)
 WHERE revision = 0;

CREATE OR REPLACE FUNCTION cluster_o2_collab_runtime.commit_session_tree(
 session_digest text,t text,expected integer,op uuid,fp text,s jsonb,e text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid; old_state jsonb; now_ms bigint; mode_val text; existing_tree text; existing_fp text;
BEGIN
 SELECT account_id INTO a FROM cluster_o2_google.sessions
 WHERE digest=session_digest AND expires_at>clock_timestamp() FOR KEY SHARE;
 IF a IS NULL THEN RETURN 'AUTH_REQUIRED'; END IF;
 mode_val := s->>'mode';
 IF mode_val NOT IN ('READ_ONLY','AUTONOMOUS') OR s->>'actorId' IS DISTINCT FROM a::text
 OR jsonb_typeof(s->'agents') IS DISTINCT FROM 'array'
 OR jsonb_typeof(s->'tasks') IS DISTINCT FROM 'array'
 OR octet_length(s::text)>1048576
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(s->'tasks') x WHERE x ? 'prompt' OR x ? 'result' OR NOT (x ? 'promptCipher'))
 THEN RETURN 'COLLAB_INVALID_RUNTIME'; END IF;

 IF mode_val='READ_ONLY' THEN
  IF s->>'renewableTime'='true' THEN RETURN 'COLLAB_INVALID_RUNTIME'; END IF;
  IF jsonb_array_length(s->'agents')>16 OR jsonb_array_length(s->'tasks')>16
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(s->'agents') x WHERE x->'capabilities' IS DISTINCT FROM '[]'::jsonb)
  THEN RETURN 'COLLAB_INVALID_RUNTIME'; END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(s->'agents') x WHERE jsonb_typeof(x->'capabilities') IS DISTINCT FROM 'array')
  THEN RETURN 'COLLAB_INVALID_RUNTIME'; END IF;
 END IF;

 SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint INTO now_ms;
 IF expected=-1 THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('o2-create:'||a::text,0));
  IF mode_val='READ_ONLY' THEN
   PERFORM pg_advisory_xact_lock(hashtextextended('o2-readonly-create:'||a::text,0));
   SELECT tree_id,fingerprint INTO existing_tree,existing_fp
   FROM cluster_o2_collab_runtime.runtime_receipt
   WHERE actor_id=a AND operation_id=op AND revision=0;
   IF FOUND THEN
    IF existing_fp=fp THEN
     IF existing_tree=t THEN RETURN 'REPLAYED'; ELSE RETURN 'REPLAYED:'||existing_tree; END IF;
    ELSE
     RETURN 'IDEMPOTENCY_CONFLICT';
    END IF;
   END IF;
   IF NOT COALESCE((s->>'createdAt')::bigint BETWEEN now_ms-60000 AND now_ms+60000
   AND (s->>'deadline')::bigint BETWEEN now_ms+1 AND now_ms+900000
   AND (s->>'tokenBudget')::bigint BETWEEN 256 AND 100000,false)
   THEN RETURN 'COLLAB_INVALID_RUNTIME'; END IF;
   IF (SELECT count(*) FROM cluster_o2_collab_runtime.runtime_state
       WHERE actor_id=a AND state->>'mode'='READ_ONLY'
       AND (state->>'createdAt')::bigint>now_ms-86400000)>=16
   THEN RETURN 'COLLAB_TREE_LIMIT'; END IF;
  ELSE
   PERFORM pg_advisory_xact_lock(hashtextextended('o2-autonomous-create:'||a::text,0));
   SELECT tree_id,fingerprint INTO existing_tree,existing_fp
   FROM cluster_o2_collab_runtime.runtime_receipt
   WHERE actor_id=a AND operation_id=op AND revision=0;
   IF FOUND THEN
    IF existing_fp=fp THEN
     IF existing_tree=t THEN RETURN 'REPLAYED'; ELSE RETURN 'REPLAYED:'||existing_tree; END IF;
    ELSE
     RETURN 'IDEMPOTENCY_CONFLICT';
    END IF;
   END IF;
   IF NOT COALESCE((s->>'createdAt')::bigint BETWEEN now_ms-60000 AND now_ms+60000
   AND (s->>'deadline')::bigint BETWEEN now_ms+1 AND now_ms+86400000
   AND (s->'tokenBudget' IS NULL OR jsonb_typeof(s->'tokenBudget')='null' OR (s->>'tokenBudget')::bigint>=256),false)
   THEN RETURN 'COLLAB_INVALID_RUNTIME'; END IF;
   IF (SELECT count(*) FROM cluster_o2_collab_runtime.runtime_state
       WHERE actor_id=a AND state->>'mode'='AUTONOMOUS'
       AND (state->>'createdAt')::bigint>now_ms-86400000)>=64
   THEN RETURN 'COLLAB_TREE_LIMIT'; END IF;
  END IF;
 ELSE
  PERFORM pg_advisory_xact_lock(hashtextextended('o2-runtime:'||a::text||':'||t,0));
  IF EXISTS(SELECT 1 FROM cluster_o2_collab_runtime.runtime_receipt WHERE actor_id=a AND tree_id=t AND operation_id=op) THEN
   RETURN cluster_o2_collab_runtime.commit_runtime(a,t,expected,op,fp,s,e);
  END IF;
  SELECT state INTO old_state FROM cluster_o2_collab_runtime.runtime_state
  WHERE actor_id=a AND tree_id=t AND state->>'mode'=mode_val;
  IF old_state IS NULL THEN RETURN 'COLLAB_TREE_NOT_FOUND'; END IF;
  IF (old_state->>'revision')::integer<>expected THEN RETURN 'STATE_CONFLICT'; END IF;
  IF s->'createdAt' IS DISTINCT FROM old_state->'createdAt'
  OR s->'tokenBudget' IS DISTINCT FROM old_state->'tokenBudget' OR s->'limits' IS DISTINCT FROM old_state->'limits'
  OR s->'renewableTime' IS DISTINCT FROM old_state->'renewableTime'
  THEN RETURN 'COLLAB_INVALID_RUNTIME'; END IF;
  IF s->'deadline' IS DISTINCT FROM old_state->'deadline' THEN
   -- Window bound is per progress transition, never a cumulative runtime cap.
   -- Only the session service can commit this event; browser cannot submit snapshots.
   IF NOT COALESCE(mode_val='AUTONOMOUS' AND old_state->>'renewableTime'='true'
    AND NOT COALESCE((old_state->>'stopped')::boolean,false)
    AND NOT COALESCE((old_state->>'cancelRequested')::boolean,false)
    AND (old_state->>'deadline')::bigint>now_ms
    AND (s->>'deadline')::bigint>(old_state->>'deadline')::bigint
    AND (s->>'deadline')::bigint<=now_ms+86400000
    AND e IN ('TASK_CLAIMED','COLLAB_MODEL_SUBMITTED','COLLAB_MODEL_SETTLED','COLLAB_IMAGE_SUBMITTED','COLLAB_IMAGE_SETTLED','TASK_SUCCEEDED','TASK_WAITING')
    AND s->'timeProgress'->>'event'=e
    AND (s->'timeProgress'->>'seq')::bigint=COALESCE((old_state->'timeProgress'->>'seq')::bigint,0)+1
    AND (s->'timeProgress'->>'at')::bigint BETWEEN now_ms-60000 AND now_ms+60000
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(s->'tasks') x WHERE x->>'id'=s->'timeProgress'->>'taskId'),false)
   THEN RETURN 'COLLAB_INVALID_RUNTIME'; END IF;
  END IF;
 END IF;

 PERFORM pg_advisory_xact_lock(hashtextextended('o2-runtime:'||a::text||':'||t,0));
 IF NOT EXISTS(SELECT 1 FROM cluster_o2_google.sessions WHERE digest=session_digest AND account_id=a AND expires_at>clock_timestamp()) THEN RETURN 'AUTH_REQUIRED'; END IF;
 RETURN cluster_o2_collab_runtime.commit_runtime(a,t,expected,op,fp,s,e);
END $$;

-- Recycle ONLY an already settled READY Chat model row bound to a Collab task
-- with NO SUBMITTED pending model and NO IN_FLIGHT ai_rounds row. Never modifies
-- IN_FLIGHT or UNKNOWN_OUTCOME Chat rows.
CREATE OR REPLACE FUNCTION cluster_o2_collab_runtime.settle_ready_chat_work(
 session_digest text,t text,task_id text,agent_id text,fence bigint,generation bigint,model_run uuid,expected_round integer,target_state text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid; st jsonb;
BEGIN
 SELECT account_id INTO a FROM cluster_o2_google.sessions
 WHERE digest=session_digest AND expires_at>clock_timestamp() FOR KEY SHARE;
 IF a IS NULL OR t IS NULL OR t !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 OR model_run IS NULL OR expected_round IS NULL OR expected_round<1
 OR target_state NOT IN ('COMPLETE','FAILED','CANCELLED') THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('o2-runtime:'||a::text||':'||t,0));
 SELECT state INTO st FROM cluster_o2_collab_runtime.runtime_state WHERE actor_id=a AND tree_id=t;
 IF st IS NULL OR st->>'mode'<>'AUTONOMOUS' THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(st->'tasks') x
  JOIN LATERAL jsonb_array_elements(st->'agents') g ON g->>'id'=x->>'agentId'
  WHERE x->>'id'=task_id AND x->>'agentId'=agent_id
  AND (x->>'fence')::bigint=fence
  AND (g->>'generation')::bigint=generation
  AND x->>'modelRunId'=model_run::text
  AND (x->'pendingModel' IS NULL OR jsonb_typeof(x->'pendingModel')='null' OR x->'pendingModel'->>'phase'<>'SUBMITTED')
  AND COALESCE(x->>'modelOutcome','')<>'UNKNOWN_OUTCOME'
  AND NOT COALESCE((x->>'reconciliationRequired')::boolean,false)
  AND (x->'lastModelReceipt'->>'outcome'='REJECTED_BEFORE_SUBMIT'
   OR x->>'state' IN ('WAITING','SUCCEEDED','FAILED','CANCELLED')
   OR COALESCE((x->>'cancelRequested')::boolean,false))
 ) THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM cluster_o2_chat.ai_rounds WHERE actor=a AND task=model_run AND state='IN_FLIGHT') THEN
  RETURN false;
 END IF;
 UPDATE cluster_o2_chat.ai_tasks
 SET state=target_state,updated_at=clock_timestamp()
 WHERE actor=a AND id=model_run AND room=t::uuid AND state='READY' AND rounds=expected_round;
 RETURN FOUND;
END $$;

CREATE OR REPLACE FUNCTION cluster_o2_collab_runtime.repair_version()
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$ SELECT 1 $$;

REVOKE ALL ON FUNCTION cluster_o2_collab_runtime.commit_session_tree(text,text,integer,uuid,text,jsonb,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cluster_o2_collab_runtime.commit_session_tree(text,text,integer,uuid,text,jsonb,text) TO cluster_o2_google_worker;
REVOKE ALL ON FUNCTION cluster_o2_collab_runtime.settle_ready_chat_work(text,text,text,text,bigint,bigint,uuid,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cluster_o2_collab_runtime.settle_ready_chat_work(text,text,text,text,bigint,bigint,uuid,integer,text) TO cluster_o2_google_worker;
REVOKE ALL ON FUNCTION cluster_o2_collab_runtime.repair_version() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cluster_o2_collab_runtime.repair_version() TO cluster_o2_google_worker;
COMMIT;
