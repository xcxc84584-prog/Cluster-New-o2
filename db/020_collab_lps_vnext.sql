-- Collab x LPS VNext additive idempotent migration (PRD 06-15, 29).
-- Apply after 001, 016, 018, and 019 as schema owner.
-- Zero raw table grants are given on cluster_o2_collab or cluster_o2_collab_runtime.
BEGIN;

CREATE OR REPLACE FUNCTION cluster_o2_collab_runtime.read_session_tree(session_digest text,t text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.state FROM cluster_o2_collab_runtime.runtime_state r
 JOIN cluster_o2_google.sessions g ON g.account_id=r.actor_id
 WHERE g.digest=session_digest AND g.expires_at>clock_timestamp()
 AND r.tree_id=t AND r.state->>'mode' IN ('READ_ONLY','AUTONOMOUS')
$$;

CREATE OR REPLACE FUNCTION cluster_o2_collab_runtime.commit_session_tree(
 session_digest text,t text,expected integer,op uuid,fp text,s jsonb,e text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid; old_state jsonb; now_ms bigint; mode_val text;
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
  IF jsonb_array_length(s->'agents')>16 OR jsonb_array_length(s->'tasks')>16
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(s->'agents') x WHERE x->'capabilities' IS DISTINCT FROM '[]'::jsonb)
  THEN RETURN 'COLLAB_INVALID_RUNTIME'; END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(s->'agents') x WHERE jsonb_typeof(x->'capabilities') IS DISTINCT FROM 'array')
  THEN RETURN 'COLLAB_INVALID_RUNTIME'; END IF;
 END IF;

 SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint INTO now_ms;
 IF expected=-1 THEN
  IF mode_val='READ_ONLY' THEN
   PERFORM pg_advisory_xact_lock(hashtextextended('o2-readonly-create:'||a::text,0));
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
  SELECT state INTO old_state FROM cluster_o2_collab_runtime.runtime_state
  WHERE actor_id=a AND tree_id=t AND state->>'mode'=mode_val;
  IF old_state IS NULL THEN RETURN 'COLLAB_TREE_NOT_FOUND'; END IF;
  IF s->'deadline' IS DISTINCT FROM old_state->'deadline' OR s->'createdAt' IS DISTINCT FROM old_state->'createdAt'
  OR s->'tokenBudget' IS DISTINCT FROM old_state->'tokenBudget' OR s->'limits' IS DISTINCT FROM old_state->'limits'
  THEN RETURN 'COLLAB_INVALID_RUNTIME'; END IF;
 END IF;

 PERFORM pg_advisory_xact_lock(hashtextextended('o2-runtime:'||a::text||':'||t,0));
 IF NOT EXISTS(SELECT 1 FROM cluster_o2_google.sessions WHERE digest=session_digest AND account_id=a AND expires_at>clock_timestamp()) THEN RETURN 'AUTH_REQUIRED'; END IF;
 RETURN cluster_o2_collab_runtime.commit_runtime(a,t,expected,op,fp,s,e);
END $$;

CREATE OR REPLACE FUNCTION cluster_o2_collab_runtime.renew_session_tree(
 session_digest text,t text,task_id text,agent_id text,fence bigint,generation bigint,op uuid,fp text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 a uuid;
 cur_rev integer;
 cur_state jsonb;
 prior_fp text;
 instant bigint;
 task_idx integer;
 expiry bigint;
 new_state jsonb;
BEGIN
 SELECT account_id INTO a FROM cluster_o2_google.sessions
 WHERE digest=session_digest AND expires_at>clock_timestamp() FOR KEY SHARE;
 IF a IS NULL THEN RETURN 'AUTH_REQUIRED'; END IF;
 IF t IS NULL OR t !~ '^[A-Za-z0-9_-]{1,128}$'
 OR task_id IS NULL OR task_id !~ '^[A-Za-z0-9_-]{1,128}$'
 OR agent_id IS NULL OR agent_id !~ '^[A-Za-z0-9_-]{1,128}$'
 OR fence IS NULL OR fence<1 OR generation IS NULL OR generation<1
 OR op IS NULL OR fp IS NULL OR fp !~ '^[0-9a-f]{64}$'
 THEN RETURN 'COLLAB_INVALID_RUNTIME'; END IF;

 PERFORM pg_advisory_xact_lock(hashtextextended('o2-runtime:'||a::text||':'||t,0));
 IF NOT EXISTS(SELECT 1 FROM cluster_o2_google.sessions WHERE digest=session_digest AND account_id=a AND expires_at>clock_timestamp()) THEN RETURN 'AUTH_REQUIRED'; END IF;

 SELECT fingerprint INTO prior_fp FROM cluster_o2_collab_runtime.runtime_receipt
 WHERE actor_id=a AND tree_id=t AND operation_id=op;
 IF FOUND THEN
  IF prior_fp=fp THEN RETURN 'REPLAYED'; ELSE RETURN 'IDEMPOTENCY_CONFLICT'; END IF;
 END IF;

 SELECT revision,state INTO cur_rev,cur_state FROM cluster_o2_collab_runtime.runtime_state
 WHERE actor_id=a AND tree_id=t AND state->>'mode' IN ('READ_ONLY','AUTONOMOUS');
 IF cur_state IS NULL THEN RETURN 'COLLAB_TREE_NOT_FOUND'; END IF;
 IF cur_rev>=2147483647 THEN RETURN 'COLLAB_INVALID_RUNTIME'; END IF;

 SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint INTO instant;
 IF NOT COALESCE((cur_state->>'deadline')::bigint>instant
 AND (cur_state->'limits'->>'leaseSeconds')::bigint BETWEEN 1 AND 3600,false)
 THEN RETURN 'STALE_FENCING_TOKEN'; END IF;

 SELECT (x.ordinality-1)::integer,
  least((cur_state->>'deadline')::bigint,instant+(cur_state->'limits'->>'leaseSeconds')::bigint*1000)
 INTO task_idx,expiry
 FROM jsonb_array_elements(cur_state->'tasks') WITH ORDINALITY x(task,ordinality)
 CROSS JOIN jsonb_array_elements(cur_state->'agents') ag(agent)
 WHERE x.task->>'id'=task_id AND x.task->>'agentId'=agent_id AND x.task->>'state'='RUNNING'
 AND (x.task->>'fence')::bigint=fence AND (x.task->>'expiresAt')::bigint>instant
 AND ag.agent->>'id'=agent_id AND ag.agent->>'state'<>'TERMINATED' AND (ag.agent->>'generation')::bigint=generation
 LIMIT 1;

 IF task_idx IS NULL THEN RETURN 'STALE_FENCING_TOKEN'; END IF;

 new_state := jsonb_set(
  jsonb_set(cur_state,ARRAY['tasks',task_idx::text,'expiresAt'],to_jsonb(expiry),false),
  ARRAY['revision'],to_jsonb(cur_rev+1),false
 );
 IF octet_length(new_state::text)>1048576 THEN RETURN 'COLLAB_SNAPSHOT_LIMIT'; END IF;
 RETURN cluster_o2_collab_runtime.commit_runtime(a,t,cur_rev,op,fp,new_state,'TASK_LEASE_RENEWED');
END $$;

REVOKE ALL ON FUNCTION cluster_o2_collab_runtime.read_session_tree(text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_o2_collab_runtime.commit_session_tree(text,text,integer,uuid,text,jsonb,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_o2_collab_runtime.renew_session_tree(text,text,text,text,bigint,bigint,uuid,text) FROM PUBLIC;
GRANT USAGE ON SCHEMA cluster_o2_collab_runtime TO cluster_o2_google_worker;
GRANT EXECUTE ON FUNCTION cluster_o2_collab_runtime.read_session_tree(text,text) TO cluster_o2_google_worker;
GRANT EXECUTE ON FUNCTION cluster_o2_collab_runtime.commit_session_tree(text,text,integer,uuid,text,jsonb,text) TO cluster_o2_google_worker;
GRANT EXECUTE ON FUNCTION cluster_o2_collab_runtime.renew_session_tree(text,text,text,text,bigint,bigint,uuid,text) TO cluster_o2_google_worker;

ALTER TABLE cluster_o2_lps.tasks ADD COLUMN IF NOT EXISTS trace_id text;
ALTER TABLE cluster_o2_lps.tasks ADD COLUMN IF NOT EXISTS agent_id text;
ALTER TABLE cluster_o2_lps.tasks ADD COLUMN IF NOT EXISTS signature_digest text;
ALTER TABLE cluster_o2_lps.tasks ADD COLUMN IF NOT EXISTS terminal_event_id text;
ALTER TABLE cluster_o2_lps.tasks ADD COLUMN IF NOT EXISTS started_at timestamptz;
ALTER TABLE cluster_o2_lps.tasks ADD COLUMN IF NOT EXISTS duration_ms integer;
ALTER TABLE cluster_o2_lps.tasks ADD COLUMN IF NOT EXISTS output_summary jsonb;
ALTER TABLE cluster_o2_lps.tasks ADD COLUMN IF NOT EXISTS execution_kind text NOT NULL DEFAULT 'executable';

CREATE INDEX IF NOT EXISTS lps_tasks_actor_device_op_idx ON cluster_o2_lps.tasks(actor_id,device_id,operation_id);
CREATE INDEX IF NOT EXISTS lps_tasks_trace_idx ON cluster_o2_lps.tasks(actor_id,trace_id) WHERE trace_id IS NOT NULL;

COMMIT;
