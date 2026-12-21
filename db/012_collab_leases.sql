-- Requires 011. Staging authority, no grants or connection to a file writer.
BEGIN;
CREATE TABLE IF NOT EXISTS cluster_o2_collab.resource_lease (
  actor_id uuid NOT NULL, resource_id uuid NOT NULL,
  generation bigint NOT NULL CHECK (generation > 0),
  lease_id uuid NOT NULL, tree_id text NOT NULL, task_id text NOT NULL,
  base_version text NOT NULL CHECK (base_version ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL, released boolean NOT NULL DEFAULT false,
  pending_operation uuid,
  PRIMARY KEY(actor_id,resource_id),
  FOREIGN KEY(actor_id,tree_id) REFERENCES cluster_o2_collab.tree_state(actor_id,tree_id)
);
CREATE TABLE IF NOT EXISTS cluster_o2_collab.lease_receipt (
  actor_id uuid NOT NULL, resource_id uuid NOT NULL, lease_id uuid NOT NULL,
  generation bigint NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(actor_id,resource_id,lease_id),
  UNIQUE(actor_id,resource_id,generation),
  FOREIGN KEY(actor_id,resource_id) REFERENCES cluster_o2_collab.resource_lease(actor_id,resource_id)
);
CREATE TABLE IF NOT EXISTS cluster_o2_collab.write_intent (
  actor_id uuid NOT NULL, resource_id uuid NOT NULL, generation bigint NOT NULL,
  operation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(actor_id,resource_id,operation_id),
  UNIQUE(actor_id,resource_id,generation),
  FOREIGN KEY(actor_id,resource_id,generation)
    REFERENCES cluster_o2_collab.lease_receipt(actor_id,resource_id,generation)
);

CREATE OR REPLACE FUNCTION cluster_o2_collab.change_lease(
 a uuid, resource uuid, verb text, lease uuid, tree text, task text,
 fence bigint, version text, duration integer, operation uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 row_now cluster_o2_collab.resource_lease%ROWTYPE;
 task_deadline timestamptz;
 instant timestamptz;
 next_fence bigint;
 finish_at timestamptz;
BEGIN
 IF a IS NULL OR resource IS NULL OR lease IS NULL OR tree IS NULL OR tree !~ '^[A-Za-z0-9_-]{1,128}$'
   OR task IS NULL OR task !~ '^[A-Za-z0-9_-]{1,128}$'
   OR verb IS NULL OR verb NOT IN ('acquire','renew','release','reserve')
   OR (verb='acquire' AND fence IS NOT NULL)
   OR (verb<>'acquire' AND (fence IS NULL OR fence < 1))
   OR (verb IN ('acquire','reserve') AND (version IS NULL OR version !~ '^[0-9a-f]{64}$'))
   OR (verb IN ('acquire','renew') AND (duration IS NULL OR duration NOT BETWEEN 15 AND 1800))
   OR (verb='reserve' AND operation IS NULL)
 THEN RAISE EXCEPTION 'COLLAB_INVALID_LEASE_REQUEST' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('o2-collab-lease:' || a::text || ':' || resource::text,0));
 instant:=clock_timestamp();
 SELECT * INTO row_now FROM cluster_o2_collab.resource_lease WHERE actor_id=a AND resource_id=resource;
 -- Staging accepts only an existing queued tree task. This does not grant RWXD
 -- or any resource permission. A production writer must re-check both.
 SELECT to_timestamp((snapshot->>'deadline')::double precision / 1000) INTO task_deadline
   FROM cluster_o2_collab.tree_state
   WHERE actor_id=a AND tree_id=tree AND EXISTS (
     SELECT 1 FROM jsonb_array_elements(snapshot->'tasks') AS item
       WHERE item->>'id'=task AND item->>'state'='QUEUED'
   );
 IF verb='acquire' THEN
   IF row_now.pending_operation IS NOT NULL THEN RETURN jsonb_build_object('status','RECONCILIATION_REQUIRED'); END IF;
   IF row_now.lease_id=lease AND (row_now.tree_id<>tree OR row_now.task_id<>task OR row_now.base_version<>version) THEN
     RETURN jsonb_build_object('status','LEASE_REQUEST_CONFLICT');
   END IF;
   IF row_now.actor_id IS NOT NULL AND NOT row_now.released AND row_now.expires_at>instant THEN
     IF row_now.lease_id=lease THEN
       IF task_deadline IS NULL OR task_deadline<=instant THEN RETURN jsonb_build_object('status','TASK_UNAVAILABLE'); END IF;
       RETURN jsonb_build_object('status','LEASE_REPLAYED','generation',row_now.generation::text,'expiresAt',row_now.expires_at);
     END IF;
     RETURN jsonb_build_object('status','RESOURCE_BUSY');
   END IF;
   IF EXISTS(SELECT 1 FROM cluster_o2_collab.lease_receipt WHERE actor_id=a AND resource_id=resource AND lease_id=lease) THEN
     RETURN jsonb_build_object('status','STALE_LEASE');
   END IF;
 ELSE
   IF row_now.actor_id IS NULL OR row_now.lease_id<>lease OR row_now.tree_id<>tree
     OR row_now.task_id<>task OR row_now.generation<>fence OR row_now.released OR row_now.expires_at<=instant THEN
      RETURN jsonb_build_object('status','STALE_LEASE');
   END IF;
   IF row_now.pending_operation IS NOT NULL THEN
     RETURN jsonb_build_object('status',CASE WHEN verb='reserve' AND row_now.pending_operation=operation
       AND row_now.base_version=version THEN 'INTENT_REPLAYED' ELSE 'RECONCILIATION_REQUIRED' END);
   END IF;
 END IF;

 IF task_deadline IS NULL OR task_deadline<=instant THEN RETURN jsonb_build_object('status','TASK_UNAVAILABLE'); END IF;
 IF verb='release' THEN
   UPDATE cluster_o2_collab.resource_lease SET released=true WHERE actor_id=a AND resource_id=resource;
   RETURN jsonb_build_object('status','LEASE_RELEASED');
 ELSIF verb='reserve' THEN
   IF version<>row_now.base_version THEN RETURN jsonb_build_object('status','RESOURCE_VERSION_CONFLICT'); END IF;
   IF EXISTS(SELECT 1 FROM cluster_o2_collab.write_intent WHERE actor_id=a AND resource_id=resource AND operation_id=operation)
   THEN RETURN jsonb_build_object('status','WRITE_OPERATION_CONFLICT'); END IF;
   INSERT INTO cluster_o2_collab.write_intent VALUES(a,resource,row_now.generation,operation,instant);
   UPDATE cluster_o2_collab.resource_lease SET pending_operation=operation WHERE actor_id=a AND resource_id=resource;
   RETURN jsonb_build_object('status','INTENT_RESERVED');
 END IF;

 finish_at:=least(task_deadline,instant+make_interval(secs=>duration));
 IF verb='renew' THEN
   UPDATE cluster_o2_collab.resource_lease SET expires_at=greatest(expires_at,finish_at) WHERE actor_id=a AND resource_id=resource
     RETURNING expires_at INTO finish_at;
   RETURN jsonb_build_object('status','LEASE_RENEWED','generation',fence::text,'expiresAt',finish_at);
 END IF;
 next_fence:=coalesce(row_now.generation,0)+1;
 INSERT INTO cluster_o2_collab.resource_lease(actor_id,resource_id,generation,lease_id,tree_id,task_id,base_version,expires_at)
   VALUES(a,resource,next_fence,lease,tree,task,version,finish_at)
 ON CONFLICT(actor_id,resource_id) DO UPDATE SET generation=excluded.generation, lease_id=excluded.lease_id,
   tree_id=excluded.tree_id, task_id=excluded.task_id, base_version=excluded.base_version,
   expires_at=excluded.expires_at, released=false, pending_operation=NULL;
 INSERT INTO cluster_o2_collab.lease_receipt(actor_id,resource_id,lease_id,generation) VALUES(a,resource,lease,next_fence);
 RETURN jsonb_build_object('status','LEASE_ACQUIRED','generation',next_fence::text,'expiresAt',finish_at);
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA cluster_o2_collab FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_o2_collab.change_lease(uuid,uuid,text,uuid,text,text,bigint,text,integer,uuid) FROM PUBLIC;
COMMIT;
