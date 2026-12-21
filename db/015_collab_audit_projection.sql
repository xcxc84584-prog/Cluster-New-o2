-- Dark audit consumer: requires 002 and 011–014. No exposure or role grants.
BEGIN;
CREATE TABLE IF NOT EXISTS cluster_o2_collab.event_audit (
 actor_id uuid NOT NULL, tree_id text NOT NULL, revision integer NOT NULL,
 event_id uuid NOT NULL UNIQUE REFERENCES cluster_o2_log.events(event_id),
 PRIMARY KEY(actor_id,tree_id,revision),
 FOREIGN KEY(actor_id,tree_id,revision) REFERENCES cluster_o2_collab.event_inbox(actor_id,tree_id,revision)
);

CREATE OR REPLACE FUNCTION cluster_o2_collab.project_tree_audit(a uuid, batch_size integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE projected integer;
BEGIN
 IF a IS NULL OR batch_size IS NULL OR batch_size NOT BETWEEN 1 AND 128 THEN
  RAISE EXCEPTION 'COLLAB_INVALID_AUDIT_REQUEST' USING ERRCODE='22023';
 END IF;
 -- A concurrent call for this actor can retry without waiting. The read
 -- below runs after the lock, with a fresh snapshot at READ COMMITTED.
 IF NOT pg_try_advisory_xact_lock(hashtextextended('o2-collab-audit:'||a::text,0)) THEN
  RETURN 0;
 END IF;
 -- Consume only persisted inbox receipts. The previous revision must have a
 -- committed audit row; a concurrent worker skips locked inbox rows.
 WITH ready AS MATERIALIZED (
  SELECT i.actor_id,i.tree_id,i.revision,o.operation_id,o.created_at,
         CASE o.event_type WHEN 'TREE_CREATED' THEN 'COLLAB_TREE_CREATED'
              WHEN 'TASK_CREATED' THEN 'COLLAB_TASK_CREATED' END AS event_type,
         root.event_id AS root_id,gen_random_uuid() AS event_id
  FROM cluster_o2_collab.event_inbox i
  JOIN cluster_o2_collab.tree_outbox o USING(actor_id,tree_id,revision)
  LEFT JOIN cluster_o2_collab.event_audit root
   ON root.actor_id=i.actor_id AND root.tree_id=i.tree_id AND root.revision=0
  WHERE i.actor_id=a AND NOT EXISTS (
   SELECT 1 FROM cluster_o2_collab.event_audit m
   WHERE m.actor_id=i.actor_id AND m.tree_id=i.tree_id AND m.revision=i.revision
  ) AND (i.revision=0 OR (root.event_id IS NOT NULL AND EXISTS (
   SELECT 1 FROM cluster_o2_collab.event_audit m
   WHERE m.actor_id=i.actor_id AND m.tree_id=i.tree_id AND m.revision=i.revision-1
  )))
  ORDER BY i.received_at,i.tree_id,i.revision
  LIMIT batch_size FOR UPDATE OF i SKIP LOCKED
 ), logged AS (
  -- Use the existing System Log V1 store. No snapshots, paths, secrets or
  -- caller-supplied envelope fields leave the Collab schema.
  INSERT INTO cluster_o2_log.events(event_id,occurred_at,envelope)
  SELECT event_id,created_at,jsonb_build_object(
   'schema_version',1,'project_id','cluster-new-o2','plugin_id','collab',
   'event_id',event_id,'timestamp_utc',created_at,'actor_id',actor_id,
   'task_id',CASE WHEN revision=0 THEN 'collab.tree.create' ELSE 'collab.task.create' END,
   'event_type',event_type,'category','EC','severity','INFO','status','SUCCESS',
   'message',event_type,'error_code',NULL,'operation_id',operation_id,
   'chain_id','COLLAB_TREE_AUTHORITY','chain_run_id',coalesce(root_id,event_id),
   'trace_id',coalesce(root_id,event_id),'span_id',event_id,'parent_span_id',root_id,
   'attributes',jsonb_build_object('revision',revision,'source','db/015_collab_audit_projection.sql')
  )
  FROM ready RETURNING event_id
 )
 INSERT INTO cluster_o2_collab.event_audit(actor_id,tree_id,revision,event_id)
 SELECT r.actor_id,r.tree_id,r.revision,r.event_id FROM ready r JOIN logged USING(event_id);
 GET DIAGNOSTICS projected=ROW_COUNT;
 RETURN projected;
END $$;

REVOKE ALL ON TABLE cluster_o2_collab.event_audit FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_o2_collab.project_tree_audit(uuid,integer) FROM PUBLIC;
COMMIT;
