-- Additive migration; apply after 008. No chat text, API credential, or provider
-- reasoning is stored here. The Worker passes only server-resolved snapshots.
BEGIN;
CREATE TABLE IF NOT EXISTS cluster_o2_chat.ai_tasks (
 actor uuid NOT NULL, id uuid NOT NULL, room uuid NOT NULL,
 snapshot jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 state text NOT NULL CHECK(state IN ('IN_FLIGHT','READY','COMPLETE','FAILED','CANCELLED','UNKNOWN_OUTCOME')),
 rounds integer NOT NULL DEFAULT 0 CHECK(rounds>=0), tools integer NOT NULL DEFAULT 0 CHECK(tools>=0),
 continuation_digest text, PRIMARY KEY(actor,id)
);
CREATE INDEX IF NOT EXISTS ai_tasks_expiry ON cluster_o2_chat.ai_tasks(expires_at);
CREATE TABLE IF NOT EXISTS cluster_o2_chat.ai_rounds (
 actor uuid NOT NULL, task uuid NOT NULL, round integer NOT NULL,
 request uuid NOT NULL, request_bytes bigint NOT NULL CHECK(request_bytes>=0),
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(), finished_at timestamptz,
 usage jsonb, state text NOT NULL, PRIMARY KEY(actor,task,round), UNIQUE(actor,request),
 FOREIGN KEY(actor,task) REFERENCES cluster_o2_chat.ai_tasks(actor,id) ON DELETE CASCADE
);
CREATE OR REPLACE FUNCTION cluster_o2_chat.begin_ai_round(
 a uuid,t uuid,r uuid,q uuid,n integer,s jsonb,prior text,used_tools integer,
 bytes bigint,reserved bigint,quota bigint,max_active integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,cluster_o2_chat AS $$
DECLARE x cluster_o2_chat.ai_tasks%ROWTYPE; decision text; lim jsonb:=s->'effectiveLimits';
BEGIN
 -- Actor advisory lock serializes task admission and existing per-day quota reservation.
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text,0));
 SELECT * INTO x FROM cluster_o2_chat.ai_tasks WHERE actor=a AND id=t FOR UPDATE;
 IF NOT FOUND THEN
  IF n<>1 OR used_tools<>0 THEN RETURN jsonb_build_object('decision','AI_SNAPSHOT_MISMATCH'); END IF;
  IF (SELECT count(*) FROM cluster_o2_chat.ai_tasks WHERE actor=a AND state IN ('READY','IN_FLIGHT') AND expires_at>clock_timestamp())>=max_active
   THEN RETURN jsonb_build_object('decision','AI_TASK_BUSY'); END IF;
 ELSE
  IF x.room<>r OR x.snapshot-'createdAt'<>s-'createdAt' THEN RETURN jsonb_build_object('decision','AI_SNAPSHOT_MISMATCH'); END IF;
  IF x.expires_at<=clock_timestamp() THEN RETURN jsonb_build_object('decision','AI_TASK_TIMEOUT'); END IF;
  IF x.state<>'READY' OR n<>x.rounds+1 OR used_tools<>x.tools OR prior IS DISTINCT FROM x.continuation_digest
   THEN RETURN jsonb_build_object('decision','UNKNOWN_OUTCOME'); END IF;
 END IF;
 IF n<1 OR n>(lim->>'rounds')::integer OR used_tools>(lim->>'tools')::integer OR bytes>(lim->>'requestBytes')::bigint
  THEN RETURN jsonb_build_object('decision','AI_PROFILE_BUDGET_EXCEEDED'); END IF;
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
 RETURN jsonb_build_object('decision','OK','snapshot',x.snapshot,'remainingMs',greatest(0,floor(extract(epoch FROM (x.expires_at-clock_timestamp()))*1000)::bigint));
END $$;
CREATE OR REPLACE FUNCTION cluster_o2_chat.finish_ai_round(
 a uuid,t uuid,q uuid,n integer,outcome text,call_count integer,next_digest text,u jsonb,actual bigint
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,cluster_o2_chat AS $$
DECLARE x cluster_o2_chat.ai_tasks%ROWTYPE;
BEGIN
 SELECT * INTO x FROM cluster_o2_chat.ai_tasks WHERE actor=a AND id=t FOR UPDATE;
 IF NOT FOUND OR x.rounds<>n OR x.state<>'IN_FLIGHT' OR NOT EXISTS(
  SELECT 1 FROM cluster_o2_chat.ai_rounds WHERE actor=a AND task=t AND round=n AND request=q AND state='IN_FLIGHT'
 ) THEN RETURN false; END IF;
 IF outcome NOT IN ('READY','COMPLETE','FAILED','UNKNOWN_OUTCOME') OR call_count<0
  OR x.tools+call_count>(x.snapshot->'effectiveLimits'->>'tools')::integer THEN RETURN false; END IF;
 IF outcome='READY' AND (call_count=0 OR next_digest IS NULL OR n>=(x.snapshot->'effectiveLimits'->>'rounds')::integer OR x.expires_at<=clock_timestamp())
  THEN RETURN false; END IF;
 IF outcome<>'READY' AND call_count<>0 THEN RETURN false; END IF;
 IF actual IS NOT NULL THEN PERFORM cluster_o2_chat.settle(a,q,actual); END IF;
 UPDATE cluster_o2_chat.ai_rounds SET state=outcome,finished_at=clock_timestamp(),usage=u WHERE actor=a AND task=t AND round=n;
 UPDATE cluster_o2_chat.ai_tasks SET state=outcome, tools=tools+call_count,continuation_digest=next_digest,updated_at=clock_timestamp() WHERE actor=a AND id=t;
 RETURN true;
END $$;
CREATE OR REPLACE FUNCTION cluster_o2_chat.cancel_ai_task(a uuid,t uuid,r uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,cluster_o2_chat AS $$
BEGIN
 UPDATE cluster_o2_chat.ai_tasks SET state='CANCELLED',updated_at=clock_timestamp() WHERE actor=a AND id=t AND room=r AND state IN ('READY','IN_FLIGHT');
 RETURN FOUND;
END $$;
CREATE OR REPLACE FUNCTION cluster_o2_chat.sweep_ai_tasks(retention_ms bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,cluster_o2_chat AS $$
BEGIN
 UPDATE cluster_o2_chat.ai_tasks SET state='UNKNOWN_OUTCOME',updated_at=clock_timestamp() WHERE expires_at<=clock_timestamp() AND state IN ('READY','IN_FLIGHT');
 DELETE FROM cluster_o2_chat.ai_tasks WHERE updated_at<clock_timestamp()-(retention_ms*interval '1 millisecond');
END $$;
REVOKE ALL ON cluster_o2_chat.ai_tasks,cluster_o2_chat.ai_rounds FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_o2_chat.begin_ai_round(uuid,uuid,uuid,uuid,integer,jsonb,text,integer,bigint,bigint,bigint,integer),cluster_o2_chat.finish_ai_round(uuid,uuid,uuid,integer,text,integer,text,jsonb,bigint),cluster_o2_chat.cancel_ai_task(uuid,uuid,uuid),cluster_o2_chat.sweep_ai_tasks(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cluster_o2_chat.begin_ai_round(uuid,uuid,uuid,uuid,integer,jsonb,text,integer,bigint,bigint,bigint,integer),cluster_o2_chat.finish_ai_round(uuid,uuid,uuid,integer,text,integer,text,jsonb,bigint),cluster_o2_chat.cancel_ai_task(uuid,uuid,uuid),cluster_o2_chat.sweep_ai_tasks(bigint) TO cluster_o2_google_worker;
COMMIT;
