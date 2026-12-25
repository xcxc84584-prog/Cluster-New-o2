-- Apply after DB022 as schema owner. No new tables or privileges.
-- Split durable continuation state from live provider rounds. The existing
-- actor lock, per-round snapshot validation and atomic quota reservation stay.
-- 60000ms settlement grace mirrors CHAT_POLICY.admissionSettlementGraceMs.
BEGIN;
CREATE INDEX IF NOT EXISTS ai_tasks_active_actor ON cluster_o2_chat.ai_tasks(actor,expires_at)
 WHERE state IN ('READY','IN_FLIGHT');
CREATE OR REPLACE FUNCTION cluster_o2_chat.begin_ai_round(
 a uuid,t uuid,r uuid,q uuid,n integer,s jsonb,prior text,used_tools integer,
 bytes bigint,reserved bigint,quota bigint,max_active integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,cluster_o2_chat AS $$
DECLARE x cluster_o2_chat.ai_tasks%ROWTYPE; decision text; lim jsonb:=s->'effectiveLimits';
 active_count bigint; ready_count bigint; recovered_count bigint:=0;
BEGIN
 -- Actor advisory lock serializes task admission and existing per-day quota reservation.
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text,0));
 SELECT * INTO x FROM cluster_o2_chat.ai_tasks WHERE actor=a AND id=t FOR UPDATE;
 IF NOT FOUND THEN
  IF n<>1 OR used_tools<>0 THEN RETURN jsonb_build_object('decision','AI_SNAPSHOT_MISMATCH'); END IF;
 ELSE
  IF x.room<>r OR x.snapshot-'createdAt'<>s-'createdAt' THEN RETURN jsonb_build_object('decision','AI_SNAPSHOT_MISMATCH'); END IF;
  IF x.expires_at<=clock_timestamp() THEN RETURN jsonb_build_object('decision','AI_TASK_TIMEOUT'); END IF;
  IF x.state<>'READY' OR n<>x.rounds+1 OR used_tools<>x.tools OR prior IS DISTINCT FROM x.continuation_digest
   THEN RETURN jsonb_build_object('decision','UNKNOWN_OUTCOME'); END IF;
 END IF;
 IF n<1 OR n>(lim->>'rounds')::integer OR used_tools>(lim->>'tools')::integer OR bytes>(lim->>'requestBytes')::bigint
  THEN RETURN jsonb_build_object('decision','AI_PROFILE_BUDGET_EXCEEDED'); END IF;
 -- READY is a durable continuation, not a running provider round. Every
 -- new AND resumed round competes for the same actor-scoped execution slots.
 SELECT count(*) INTO active_count FROM cluster_o2_chat.ai_tasks
  WHERE actor=a AND state='IN_FLIGHT' AND expires_at>clock_timestamp();
 IF active_count>=max_active THEN
  -- A lost HTTP stream/isolate may leave IN_FLIGHT after the server-enforced
  -- model deadline. Quarantine only expired model rounds with a known deadline
  -- and an extra settlement grace window; never declare success, refund usage,
  -- delete history, or replay possibly submitted work. Lock the task first,
  -- like finish_ai_round, and skip any currently settling row.
  WITH stalled AS (
   SELECT task.id,task.rounds
    FROM cluster_o2_chat.ai_tasks task
    JOIN cluster_o2_chat.ai_rounds ar ON ar.actor=task.actor AND ar.task=task.id AND ar.round=task.rounds
    WHERE task.actor=a AND task.state='IN_FLIGHT' AND task.expires_at>clock_timestamp() AND ar.state='IN_FLIGHT'
    AND CASE WHEN jsonb_typeof(task.snapshot->'effectiveLimits'->'modelMs')='number'
      THEN (task.snapshot->'effectiveLimits'->>'modelMs')::numeric BETWEEN 1 AND 86400000
       AND EXTRACT(epoch FROM (clock_timestamp()-ar.started_at))*1000 >
         (task.snapshot->'effectiveLimits'->>'modelMs')::numeric+60000
      ELSE false END
    FOR UPDATE OF task SKIP LOCKED
  ), closed AS (
   UPDATE cluster_o2_chat.ai_rounds ar SET state='UNKNOWN_OUTCOME',finished_at=clock_timestamp()
    FROM stalled WHERE ar.actor=a AND ar.task=stalled.id AND ar.round=stalled.rounds AND ar.state='IN_FLIGHT'
    RETURNING ar.task
  ), retired AS (
   UPDATE cluster_o2_chat.ai_tasks task SET state='UNKNOWN_OUTCOME',updated_at=clock_timestamp()
    FROM closed WHERE task.actor=a AND task.id=closed.task AND task.state='IN_FLIGHT'
    RETURNING task.id
  ) SELECT count(*) INTO recovered_count FROM retired;
  SELECT count(*) INTO active_count FROM cluster_o2_chat.ai_tasks
   WHERE actor=a AND state='IN_FLIGHT' AND expires_at>clock_timestamp();
 END IF;
 IF active_count>=max_active THEN
  SELECT count(*) INTO ready_count FROM cluster_o2_chat.ai_tasks
   WHERE actor=a AND state='READY' AND expires_at>clock_timestamp();
  RETURN jsonb_build_object('decision','AI_TASK_BUSY','admissionVersion',2,
   'activeRounds',active_count,'readyTasks',ready_count,'recoveredUnknown',recovered_count);
 END IF;
 decision:=cluster_o2_chat.reserve(a,q,reserved,quota);
 IF decision<>'OK' THEN RETURN jsonb_build_object('decision',decision); END IF;
 IF n=1 THEN
  INSERT INTO cluster_o2_chat.ai_tasks(actor,id,room,snapshot,expires_at,state,rounds)
   VALUES(a,t,r,s,clock_timestamp()+((lim->>'taskMs')::bigint * interval '1 millisecond'),'IN_FLIGHT',1)
   RETURNING * INTO x;
 ELSE
  UPDATE cluster_o2_chat.ai_tasks SET rounds=n,state='IN_FLIGHT',updated_at=clock_timestamp() WHERE actor=a AND id=t RETURNING * INTO x;
 END IF;
 INSERT INTO cluster_o2_chat.ai_rounds(actor,task,round,request,request_bytes,state)
  VALUES(a,t,n,q,bytes,'IN_FLIGHT');
 RETURN jsonb_build_object('decision','OK','admissionVersion',2,'recoveredUnknown',recovered_count,'snapshot',x.snapshot,'remainingMs',greatest(0,floor(extract(epoch FROM (x.expires_at-clock_timestamp()))*1000)::bigint));
END $$;
REVOKE ALL ON FUNCTION cluster_o2_chat.begin_ai_round(uuid,uuid,uuid,uuid,integer,jsonb,text,integer,bigint,bigint,bigint,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cluster_o2_chat.begin_ai_round(uuid,uuid,uuid,uuid,integer,jsonb,text,integer,bigint,bigint,bigint,integer) TO cluster_o2_google_worker;
COMMIT;
