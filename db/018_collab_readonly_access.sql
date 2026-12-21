-- Explicitly scoped authenticated read-only runtime access. No mount or
-- authority-writer grants. Apply after 001 and 016; do not grant raw tables.
BEGIN;
CREATE OR REPLACE FUNCTION cluster_o2_collab_runtime.read_session_tree(session_digest text,t text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.state FROM cluster_o2_collab_runtime.runtime_state r
 JOIN cluster_o2_google.sessions g ON g.account_id=r.actor_id
 WHERE g.digest=session_digest AND g.expires_at>clock_timestamp()
 AND r.tree_id=t AND r.state->>'mode'='READ_ONLY'
$$;
CREATE OR REPLACE FUNCTION cluster_o2_collab_runtime.commit_session_tree(
 session_digest text,t text,expected integer,op uuid,fp text,s jsonb,e text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid; old_state jsonb; now_ms bigint;
BEGIN
 SELECT account_id INTO a FROM cluster_o2_google.sessions
 WHERE digest=session_digest AND expires_at>clock_timestamp() FOR KEY SHARE;
 IF a IS NULL THEN RETURN 'AUTH_REQUIRED'; END IF;
 IF s->>'mode' IS DISTINCT FROM 'READ_ONLY' OR s->>'actorId' IS DISTINCT FROM a::text
 OR jsonb_typeof(s->'agents') IS DISTINCT FROM 'array'
 OR jsonb_typeof(s->'tasks') IS DISTINCT FROM 'array'
 OR jsonb_array_length(s->'agents')>16 OR jsonb_array_length(s->'tasks')>16
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(s->'agents') x WHERE x->'capabilities' IS DISTINCT FROM '[]'::jsonb)
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(s->'tasks') x WHERE x ? 'prompt' OR x ? 'result' OR NOT (x ? 'promptCipher'))
 THEN RETURN 'COLLAB_INVALID_RUNTIME'; END IF;
 SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint INTO now_ms;
 IF expected=-1 THEN
  -- Serialize creation across trees for this account, not task execution.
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
  SELECT state INTO old_state FROM cluster_o2_collab_runtime.runtime_state
  WHERE actor_id=a AND tree_id=t AND state->>'mode'='READ_ONLY';
  IF old_state IS NULL THEN RETURN 'COLLAB_TREE_NOT_FOUND'; END IF;
  IF s->'deadline' IS DISTINCT FROM old_state->'deadline' OR s->'createdAt' IS DISTINCT FROM old_state->'createdAt'
  OR s->'tokenBudget' IS DISTINCT FROM old_state->'tokenBudget' OR s->'limits' IS DISTINCT FROM old_state->'limits'
  THEN RETURN 'COLLAB_INVALID_RUNTIME'; END IF;
 END IF;
 -- Acquire the same per-tree lock before the final live-session check.
 PERFORM pg_advisory_xact_lock(hashtextextended('o2-runtime:'||a::text||':'||t,0));
 IF NOT EXISTS(SELECT 1 FROM cluster_o2_google.sessions WHERE digest=session_digest AND account_id=a AND expires_at>clock_timestamp()) THEN RETURN 'AUTH_REQUIRED'; END IF;
 RETURN cluster_o2_collab_runtime.commit_runtime(a,t,expected,op,fp,s,e);
END $$;
REVOKE ALL ON FUNCTION cluster_o2_collab_runtime.read_session_tree(text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_o2_collab_runtime.commit_session_tree(text,text,integer,uuid,text,jsonb,text) FROM PUBLIC;
GRANT USAGE ON SCHEMA cluster_o2_collab_runtime TO cluster_o2_google_worker;
GRANT EXECUTE ON FUNCTION cluster_o2_collab_runtime.read_session_tree(text,text) TO cluster_o2_google_worker;
GRANT EXECUTE ON FUNCTION cluster_o2_collab_runtime.commit_session_tree(text,text,integer,uuid,text,jsonb,text) TO cluster_o2_google_worker;
COMMIT;
