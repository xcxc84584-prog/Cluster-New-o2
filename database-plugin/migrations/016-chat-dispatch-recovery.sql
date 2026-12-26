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
 WHERE state='QUEUED' AND submission_state='NOT_SUBMITTED' AND lease_epoch=0
   AND snapshot ? 'authSessionHash' AND snapshot ? 'messages';

CREATE FUNCTION cluster_db_plugin.chat_task_take_dispatches(p_instance uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  t timestamptz := clock_timestamp();
  batch jsonb;
BEGIN
  PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
  WITH candidates AS (
    SELECT actor_id,task_id FROM cluster_db_plugin.chat_ai_tasks
    WHERE state='QUEUED' AND submission_state='NOT_SUBMITTED' AND lease_epoch=0
      AND snapshot ? 'authSessionHash' AND snapshot ? 'messages'
      AND expires_at>t AND coalesce(dispatch_retry_at,created_at)<=t
    ORDER BY coalesce(dispatch_retry_at,created_at),actor_id,task_id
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
