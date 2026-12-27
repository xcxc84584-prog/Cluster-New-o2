CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_scheduler_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.identity() n
  WHERE n.cluster_id='DB02' AND n.node_id='DB02-01' AND n.instance_id=p_instance AND n.schema_version=16)
 THEN RAISE EXCEPTION 'SCHEDULER_TARGET_MISMATCH' USING ERRCODE='P0001';END IF;
END $$;

-- Only durable detached admissions carry the authenticated session and messages.
-- Inline admissions use the same table but cannot be run by a detached worker.
ALTER TABLE cluster_db_plugin.chat_ai_tasks ADD COLUMN dispatch_retry_at timestamptz;
CREATE INDEX chat_ai_tasks_dispatch_idx ON cluster_db_plugin.chat_ai_tasks((coalesce(dispatch_retry_at,created_at)), actor_id, task_id)
 WHERE submission_state='NOT_SUBMITTED' AND rounds=0
   AND ((state='QUEUED' AND lease_epoch=0) OR state='RUNNING')
   AND snapshot ? 'authSessionHash' AND snapshot ? 'messages';

CREATE FUNCTION cluster_db_plugin.chat_task_take_dispatches(p_instance uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  t timestamptz := clock_timestamp();
  batch jsonb;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  WITH candidates AS (
    SELECT q.actor_id,q.task_id FROM cluster_db_plugin.chat_ai_tasks q
    WHERE q.submission_state='NOT_SUBMITTED' AND q.rounds=0
      AND ((q.state='QUEUED' AND q.lease_epoch=0)
        OR (q.state='RUNNING' AND q.lease_until IS NOT NULL AND q.lease_until<=t))
      AND q.snapshot ? 'authSessionHash' AND q.snapshot ? 'messages'
      AND q.expires_at>t AND coalesce(q.dispatch_retry_at,q.created_at)<=t
      -- A crashed executor that claimed but never opened a round can be
      -- woken after lease expiry. Never recover any existing round, even
      -- an unmarked one: its facts must go through existing reconciliation.
      AND NOT EXISTS(SELECT 1 FROM cluster_db_plugin.chat_ai_rounds r
        WHERE r.actor_id=q.actor_id AND r.task_id=q.task_id)
    ORDER BY coalesce(q.dispatch_retry_at,q.created_at),q.actor_id,q.task_id
    LIMIT 8 FOR UPDATE SKIP LOCKED
  ), reserved AS (
    UPDATE cluster_db_plugin.chat_ai_tasks q SET dispatch_retry_at=t+interval '30 seconds'
    FROM candidates c WHERE q.actor_id=c.actor_id AND q.task_id=c.task_id
    RETURNING q.actor_id,q.task_id,q.room_id
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('actorId',actor_id,'taskId',task_id,'roomId',room_id)), '[]'::jsonb)
  INTO batch FROM reserved;
  RETURN batch;
END $$;
REVOKE ALL ON FUNCTION cluster_db_plugin.chat_task_take_dispatches(uuid) FROM PUBLIC;
