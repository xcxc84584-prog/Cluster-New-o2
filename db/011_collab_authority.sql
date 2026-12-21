-- Additive and dark: no grants to any application role and no public endpoint.
BEGIN;
CREATE SCHEMA IF NOT EXISTS cluster_o2_collab;
REVOKE ALL ON SCHEMA cluster_o2_collab FROM PUBLIC;

CREATE TABLE IF NOT EXISTS cluster_o2_collab.tree_state (
  actor_id uuid NOT NULL,
  tree_id text NOT NULL CHECK (tree_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  revision integer NOT NULL CHECK (revision >= 0),
  snapshot jsonb NOT NULL CHECK ((
    jsonb_typeof(snapshot) = 'object' AND octet_length(snapshot::text) <= 524288
    AND (snapshot->>'schema') = '1' AND (snapshot->>'actorId') = actor_id::text
    AND (snapshot->>'id') = tree_id AND (snapshot->>'revision') = revision::text
    AND jsonb_typeof(snapshot->'tasks') = 'array'
    AND jsonb_array_length(snapshot->'tasks') <= 256
  ) IS TRUE),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(actor_id, tree_id)
);

-- The append-only receipt is also the outbox record. Only fixed event metadata
-- is stored here; snapshots, diagnostics, model prompts and paths cannot appear.
CREATE TABLE IF NOT EXISTS cluster_o2_collab.tree_outbox (
  actor_id uuid NOT NULL,
  tree_id text NOT NULL,
  revision integer NOT NULL CHECK (revision >= 0),
  operation_id uuid NOT NULL,
  intent_digest text NOT NULL CHECK (intent_digest ~ '^[0-9a-f]{64}$'),
  event_type text NOT NULL CHECK (event_type IN ('TREE_CREATED','TASK_CREATED')),
  subject_id text NOT NULL CHECK (subject_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(actor_id, tree_id, revision),
  UNIQUE(actor_id, tree_id, operation_id),
  FOREIGN KEY(actor_id, tree_id) REFERENCES cluster_o2_collab.tree_state(actor_id, tree_id)
);

CREATE OR REPLACE FUNCTION cluster_o2_collab.commit_tree(
  a uuid, t text, expected integer, op uuid, intent text, s jsonb, event text, subject text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  old cluster_o2_collab.tree_outbox%ROWTYPE;
  current_revision integer;
  previous_snapshot jsonb;
  task_count integer;
  latest_task jsonb;
  next_revision integer;
BEGIN
  IF a IS NULL OR t IS NULL OR t !~ '^[A-Za-z0-9_-]{1,128}$'
    OR op IS NULL OR intent IS NULL OR intent !~ '^[0-9a-f]{64}$'
    OR expected IS NULL OR expected NOT BETWEEN -1 AND 2147483646
    OR s IS NULL OR event IS NULL OR subject IS NULL OR subject !~ '^[A-Za-z0-9_-]{1,128}$'
    OR event <> (CASE WHEN expected=-1 THEN 'TREE_CREATED' ELSE 'TASK_CREATED' END)
  THEN RAISE EXCEPTION 'COLLAB_INVALID_TRANSITION' USING ERRCODE='22023';
  END IF;
  next_revision := expected + 1;
  -- Used only for serialization; a hash collision delays independent work but
  -- cannot join identities. All reads and writes still use the full primary key.
  PERFORM pg_advisory_xact_lock(hashtextextended('o2-collab-tree:' || a::text || ':' || t, 0));
  SELECT * INTO old FROM cluster_o2_collab.tree_outbox
    WHERE actor_id=a AND tree_id=t AND operation_id=op;
  IF FOUND THEN
    IF old.intent_digest <> intent THEN RETURN jsonb_build_object('status','IDEMPOTENCY_CONFLICT'); END IF;
    RETURN jsonb_build_object('status','REPLAYED','revision',old.revision,'event',old.event_type,'subject',old.subject_id);
  END IF;
  SELECT revision,snapshot INTO current_revision,previous_snapshot
    FROM cluster_o2_collab.tree_state WHERE actor_id=a AND tree_id=t;
  IF current_revision IS DISTINCT FROM NULLIF(expected,-1) THEN
    RETURN jsonb_build_object('status','STATE_CONFLICT');
  END IF;
  -- Enforce these staging-only transitions at the writer, not just the adapter.
  IF jsonb_typeof(s->'deadline') IS DISTINCT FROM 'number'
    OR jsonb_typeof(s->'tasks') IS DISTINCT FROM 'array'
    OR jsonb_typeof(s->'agents') IS DISTINCT FROM 'array'
  THEN RAISE EXCEPTION 'COLLAB_INVALID_SNAPSHOT' USING ERRCODE='22023'; END IF;
  IF (s->>'deadline')::numeric <= extract(epoch FROM clock_timestamp())*1000 THEN
    RETURN jsonb_build_object('status','TREE_EXPIRED');
  END IF;
  task_count := jsonb_array_length(s->'tasks');
  IF next_revision=0 THEN
    IF task_count<>0 OR jsonb_array_length(s->'agents')<>1
      OR s#>>'{agents,0,id}' IS DISTINCT FROM subject
      OR s#>'{agents,0,capabilities}' IS DISTINCT FROM '[]'::jsonb
    THEN RAISE EXCEPTION 'COLLAB_INVALID_ROOT' USING ERRCODE='22023'; END IF;
    INSERT INTO cluster_o2_collab.tree_state(actor_id,tree_id,revision,snapshot)
      VALUES(a,t,next_revision,s);
  ELSE
    IF task_count<>jsonb_array_length(previous_snapshot->'tasks')+1
      OR (s - 'tasks' - 'revision') IS DISTINCT FROM (previous_snapshot - 'tasks' - 'revision')
      OR ((s->'tasks') - (task_count-1)) IS DISTINCT FROM (previous_snapshot->'tasks')
    THEN RAISE EXCEPTION 'COLLAB_INVALID_TASK_APPEND' USING ERRCODE='22023'; END IF;
    latest_task := (s->'tasks')->(task_count-1);
    IF latest_task->>'id' IS DISTINCT FROM subject
      OR latest_task->>'agentId' IS DISTINCT FROM s#>>'{agents,0,id}'
      OR latest_task->>'state' IS DISTINCT FROM 'QUEUED'
      OR latest_task->'fence' IS DISTINCT FROM '0'::jsonb
      OR latest_task->'attempt' IS DISTINCT FROM '0'::jsonb
    THEN RAISE EXCEPTION 'COLLAB_INVALID_TASK_APPEND' USING ERRCODE='22023'; END IF;
    UPDATE cluster_o2_collab.tree_state
      SET revision=next_revision,snapshot=s,updated_at=clock_timestamp()
      WHERE actor_id=a AND tree_id=t AND revision=expected;
    IF NOT FOUND THEN RETURN jsonb_build_object('status','STATE_CONFLICT'); END IF;
  END IF;
  INSERT INTO cluster_o2_collab.tree_outbox(actor_id,tree_id,revision,operation_id,intent_digest,event_type,subject_id)
    VALUES(a,t,next_revision,op,intent,event,subject);
  RETURN jsonb_build_object('status','COMMITTED','revision',next_revision,'event',event,'subject',subject);
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA cluster_o2_collab FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_o2_collab.commit_tree(uuid,text,integer,uuid,text,jsonb,text,text) FROM PUBLIC;
COMMIT;
