-- Requires 012; deploy in order after 013. No existing role receives grants.
BEGIN;

CREATE TABLE IF NOT EXISTS cluster_o2_collab.lease_certificate (
  actor_id uuid NOT NULL,
  certificate_id uuid NOT NULL,
  resource_id uuid NOT NULL,
  lease_id uuid NOT NULL,
  generation bigint NOT NULL CHECK (generation > 0),
  tree_id text NOT NULL CHECK (tree_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  task_id text NOT NULL CHECK (task_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  PRIMARY KEY(actor_id,certificate_id),
  UNIQUE(actor_id,resource_id,generation),
  FOREIGN KEY(actor_id,resource_id,generation)
    REFERENCES cluster_o2_collab.lease_receipt(actor_id,resource_id,generation),
  CHECK(expires_at>issued_at AND expires_at<=issued_at+interval '60 seconds')
);

-- The ID is a reference to authoritative state, never a bearer credential.
-- Validate and reserve within the same resource lock used by change_lease.
CREATE OR REPLACE FUNCTION cluster_o2_collab.use_lease_certificate(
 a uuid, resource uuid, cert uuid, verb text, lease uuid, tree text, task text,
 fence bigint, ttl integer, observed text, operation uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
 state cluster_o2_collab.resource_lease%ROWTYPE;
 proof cluster_o2_collab.lease_certificate%ROWTYPE;
 instant timestamptz;
 until_at timestamptz;
 task_deadline timestamptz;
BEGIN
 IF a IS NULL OR resource IS NULL OR cert IS NULL OR lease IS NULL
   OR tree IS NULL OR tree !~ '^[A-Za-z0-9_-]{1,128}$' OR task IS NULL OR task !~ '^[A-Za-z0-9_-]{1,128}$'
   OR fence IS NULL OR fence < 1 OR verb IS NULL OR verb NOT IN ('issue','verify','revoke','reserve')
   OR (verb='issue' AND (ttl IS NULL OR ttl NOT BETWEEN 1 AND 60))
   OR (verb='reserve' AND (observed IS NULL OR observed !~ '^[0-9a-f]{64}$' OR operation IS NULL))
 THEN RAISE EXCEPTION 'COLLAB_INVALID_CERTIFICATE_REQUEST' USING ERRCODE='22023'; END IF;

 PERFORM pg_advisory_xact_lock(hashtextextended('o2-collab-lease:' || a::text || ':' || resource::text,0));
 instant:=clock_timestamp();
 IF verb='revoke' THEN
   UPDATE cluster_o2_collab.lease_certificate SET revoked_at=coalesce(revoked_at,instant)
    WHERE actor_id=a AND certificate_id=cert AND resource_id=resource AND lease_id=lease
     AND tree_id=tree AND task_id=task AND generation=fence;
   RETURN jsonb_build_object('status',CASE WHEN FOUND THEN 'CERTIFICATE_REVOKED' ELSE 'CERTIFICATE_REJECTED' END);
 END IF;
 SELECT * INTO state FROM cluster_o2_collab.resource_lease WHERE actor_id=a AND resource_id=resource;
 IF NOT FOUND OR state.lease_id<>lease OR state.generation<>fence OR state.tree_id<>tree OR state.task_id<>task
   OR state.released OR state.expires_at<=instant THEN RETURN jsonb_build_object('status','CERTIFICATE_REJECTED'); END IF;
 SELECT to_timestamp((snapshot->>'deadline')::double precision/1000) INTO task_deadline
   FROM cluster_o2_collab.tree_state WHERE actor_id=a AND tree_id=tree AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(snapshot->'tasks') AS item WHERE item->>'id'=task AND item->>'state'='QUEUED'
   );
 IF task_deadline IS NULL OR task_deadline<=instant THEN RETURN jsonb_build_object('status','CERTIFICATE_REJECTED'); END IF;
 IF verb='issue' THEN
   IF state.pending_operation IS NOT NULL THEN RETURN jsonb_build_object('status','CERTIFICATE_REJECTED'); END IF;
   SELECT * INTO proof FROM cluster_o2_collab.lease_certificate WHERE actor_id=a AND resource_id=resource AND generation=fence;
   IF FOUND THEN
     IF proof.revoked_at IS NOT NULL OR proof.expires_at<=instant THEN RETURN jsonb_build_object('status','CERTIFICATE_REJECTED'); END IF;
     RETURN jsonb_build_object('status','CERTIFICATE_REPLAYED','certificateId',proof.certificate_id,'expiresAt',proof.expires_at);
   END IF;
   until_at:=least(state.expires_at,task_deadline,instant+make_interval(secs=>ttl));
   INSERT INTO cluster_o2_collab.lease_certificate(actor_id,certificate_id,resource_id,lease_id,generation,tree_id,task_id,issued_at,expires_at)
     VALUES(a,cert,resource,lease,fence,tree,task,instant,until_at);
   RETURN jsonb_build_object('status','CERTIFICATE_ISSUED','certificateId',cert,'expiresAt',until_at);
 END IF;

 SELECT * INTO proof FROM cluster_o2_collab.lease_certificate
   WHERE actor_id=a AND certificate_id=cert AND resource_id=resource AND generation=fence
    AND lease_id=lease AND tree_id=tree AND task_id=task;
 IF NOT FOUND OR proof.revoked_at IS NOT NULL OR proof.expires_at<=clock_timestamp()
 THEN RETURN jsonb_build_object('status','CERTIFICATE_REJECTED'); END IF;
 IF verb='verify' THEN RETURN jsonb_build_object('status','CERTIFICATE_VALID','expiresAt',proof.expires_at); END IF;
 -- All successful return statuses from this branch concern an intent only.
 RETURN cluster_o2_collab.change_lease(a,resource,'reserve',lease,tree,task,fence,observed,NULL,operation);
END $fn$;

REVOKE ALL ON cluster_o2_collab.lease_certificate FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_o2_collab.use_lease_certificate(uuid,uuid,uuid,text,uuid,text,text,bigint,integer,text,uuid) FROM PUBLIC;
COMMIT;
