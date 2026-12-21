-- 013: dark delivery port, requires 011. No grants or automatic deployment.
BEGIN;
CREATE TABLE IF NOT EXISTS cluster_o2_collab.outbox_delivery (
 actor_id uuid NOT NULL, tree_id text NOT NULL, revision integer NOT NULL,
 attempt bigint NOT NULL CHECK (attempt > 0), claim_id uuid,
 lease_until timestamptz, next_attempt_at timestamptz NOT NULL,
 delivered_at timestamptz,
 PRIMARY KEY(actor_id,tree_id,revision),
 FOREIGN KEY(actor_id,tree_id,revision) REFERENCES cluster_o2_collab.tree_outbox(actor_id,tree_id,revision),
 CHECK ((claim_id IS NULL) = (lease_until IS NULL))
);
-- A durable receiver, independent of the append-only producer receipt.
-- Consumers read the event through its immutable foreign key.
CREATE TABLE IF NOT EXISTS cluster_o2_collab.event_inbox (
 actor_id uuid NOT NULL, tree_id text NOT NULL, revision integer NOT NULL,
 received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(actor_id,tree_id,revision),
 FOREIGN KEY(actor_id,tree_id,revision) REFERENCES cluster_o2_collab.tree_outbox(actor_id,tree_id,revision)
);
CREATE OR REPLACE FUNCTION cluster_o2_collab.claim_tree_event(a uuid, claim uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 e cluster_o2_collab.tree_outbox%ROWTYPE;
 d cluster_o2_collab.outbox_delivery%ROWTYPE;
 instant timestamptz;
BEGIN
 IF a IS NULL OR claim IS NULL THEN RAISE EXCEPTION 'COLLAB_INVALID_OUTBOX_REQUEST' USING ERRCODE='22023'; END IF;
 instant:=clock_timestamp();
 SELECT o.* INTO e FROM cluster_o2_collab.tree_outbox o
 LEFT JOIN cluster_o2_collab.outbox_delivery s USING(actor_id,tree_id,revision)
 WHERE o.actor_id=a AND s.delivered_at IS NULL
 AND (s.next_attempt_at IS NULL OR s.next_attempt_at<=instant)
 AND (s.lease_until IS NULL OR s.lease_until<=instant)
 AND NOT EXISTS (
   SELECT 1 FROM cluster_o2_collab.tree_outbox earlier
   LEFT JOIN cluster_o2_collab.outbox_delivery prior USING(actor_id,tree_id,revision)
   WHERE earlier.actor_id=o.actor_id AND earlier.tree_id=o.tree_id
     AND earlier.revision<o.revision AND prior.delivered_at IS NULL
 )
 ORDER BY o.created_at,o.tree_id,o.revision LIMIT 1 FOR NO KEY UPDATE OF o SKIP LOCKED;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','EMPTY'); END IF;
 instant:=clock_timestamp();
 INSERT INTO cluster_o2_collab.outbox_delivery AS s
 (actor_id,tree_id,revision,attempt,claim_id,lease_until,next_attempt_at)
 VALUES(a,e.tree_id,e.revision,1,claim,instant+interval '30 seconds',instant)
 ON CONFLICT(actor_id,tree_id,revision) DO UPDATE SET attempt=s.attempt+1,
 claim_id=excluded.claim_id,lease_until=excluded.lease_until,next_attempt_at=excluded.next_attempt_at
 WHERE s.delivered_at IS NULL AND s.next_attempt_at<=instant
 AND (s.lease_until IS NULL OR s.lease_until<=instant)
 RETURNING * INTO d;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','EMPTY'); END IF;
 RETURN jsonb_build_object('status','CLAIMED','treeId',e.tree_id,'revision',e.revision,
 'operationId',e.operation_id,'event',e.event_type,'subject',e.subject_id,
 'attempt',d.attempt::text,'claimId',claim,'leaseUntil',d.lease_until);
END $$;

CREATE OR REPLACE FUNCTION cluster_o2_collab.finish_tree_event(
 a uuid, t text, r integer, claim uuid, attempt_no bigint, delivered boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 d cluster_o2_collab.outbox_delivery%ROWTYPE;
 instant timestamptz;
BEGIN
 IF a IS NULL OR t IS NULL OR t !~ '^[A-Za-z0-9_-]{1,128}$' OR r IS NULL OR r<0
 OR claim IS NULL OR attempt_no IS NULL OR attempt_no<1 OR delivered IS NULL
 THEN RAISE EXCEPTION 'COLLAB_INVALID_OUTBOX_REQUEST' USING ERRCODE='22023'; END IF;
 SELECT * INTO d FROM cluster_o2_collab.outbox_delivery
 WHERE actor_id=a AND tree_id=t AND revision=r FOR UPDATE;
 IF NOT FOUND OR d.claim_id IS DISTINCT FROM claim OR d.attempt<>attempt_no
 THEN RETURN jsonb_build_object('status','STALE_CLAIM'); END IF;
 IF d.delivered_at IS NOT NULL THEN
   RETURN jsonb_build_object('status',CASE WHEN delivered THEN 'DELIVERED' ELSE 'STALE_CLAIM' END);
 END IF;
 instant:=clock_timestamp();
 IF d.lease_until<=instant THEN RETURN jsonb_build_object('status','STALE_CLAIM'); END IF;
 IF delivered THEN
   INSERT INTO cluster_o2_collab.event_inbox(actor_id,tree_id,revision)
   VALUES(a,t,r) ON CONFLICT DO NOTHING;
   UPDATE cluster_o2_collab.outbox_delivery SET delivered_at=instant
   WHERE actor_id=a AND tree_id=t AND revision=r;
   RETURN jsonb_build_object('status','DELIVERED');
 END IF;
 -- Capped exponential retry; no terminal drop, later revisions remain blocked.
 UPDATE cluster_o2_collab.outbox_delivery SET claim_id=NULL,lease_until=NULL,
 next_attempt_at=instant+make_interval(secs=>least(300, power(2,least(d.attempt,9)::int))::int)
 WHERE actor_id=a AND tree_id=t AND revision=r;
 RETURN jsonb_build_object('status','RETRY_SCHEDULED');
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA cluster_o2_collab FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_o2_collab.claim_tree_event(uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_o2_collab.finish_tree_event(uuid,text,integer,uuid,bigint,boolean) FROM PUBLIC;
COMMIT;
