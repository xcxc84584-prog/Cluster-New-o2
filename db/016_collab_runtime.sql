-- Internal execution state. No Worker role or public endpoint receives access.
BEGIN;
CREATE SCHEMA IF NOT EXISTS cluster_o2_collab_runtime;
REVOKE ALL ON SCHEMA cluster_o2_collab_runtime FROM PUBLIC;
CREATE TABLE IF NOT EXISTS cluster_o2_collab_runtime.runtime_state (
 actor_id uuid NOT NULL, tree_id text NOT NULL,
 revision integer NOT NULL CHECK(revision>=0),
 state jsonb NOT NULL CHECK(jsonb_typeof(state)='object' AND octet_length(state::text)<=1048576),
 PRIMARY KEY(actor_id,tree_id),
 CHECK((state->>'actorId'=actor_id::text AND state->>'id'=tree_id AND state->>'revision'=revision::text) IS TRUE)
);
CREATE TABLE IF NOT EXISTS cluster_o2_collab_runtime.runtime_receipt (
 actor_id uuid NOT NULL, tree_id text NOT NULL, revision integer NOT NULL,
 operation_id uuid NOT NULL, fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
 event_type text NOT NULL CHECK(event_type ~ '^[A-Z_]{1,64}$'),
 PRIMARY KEY(actor_id,tree_id,revision), UNIQUE(actor_id,tree_id,operation_id),
 FOREIGN KEY(actor_id,tree_id) REFERENCES cluster_o2_collab_runtime.runtime_state(actor_id,tree_id)
);
CREATE OR REPLACE FUNCTION cluster_o2_collab_runtime.commit_runtime(
 a uuid,t text,expected integer,op uuid,fp text,s jsonb,e text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior text; rev integer;
BEGIN
 IF a IS NULL OR t IS NULL OR t !~ '^[A-Za-z0-9_-]{1,128}$' OR op IS NULL
 OR expected IS NULL OR expected NOT BETWEEN -1 AND 2147483646
 OR fp IS NULL OR fp !~ '^[0-9a-f]{64}$' OR e IS NULL OR e !~ '^[A-Z_]{1,64}$'
 OR s IS NULL OR (s->>'actorId') IS DISTINCT FROM a::text
 OR (s->>'id') IS DISTINCT FROM t OR (s->>'revision') IS DISTINCT FROM (expected+1)::text
 THEN RAISE EXCEPTION 'COLLAB_INVALID_RUNTIME'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('o2-runtime:'||a::text||':'||t,0));
 SELECT fingerprint INTO prior FROM cluster_o2_collab_runtime.runtime_receipt WHERE actor_id=a AND tree_id=t AND operation_id=op;
 IF FOUND THEN IF prior=fp THEN RETURN 'REPLAYED'; ELSE RETURN 'IDEMPOTENCY_CONFLICT'; END IF; END IF;
 SELECT revision INTO rev FROM cluster_o2_collab_runtime.runtime_state WHERE actor_id=a AND tree_id=t;
 IF rev IS DISTINCT FROM NULLIF(expected,-1) THEN RETURN 'STATE_CONFLICT'; END IF;
 IF expected=-1 THEN
 INSERT INTO cluster_o2_collab_runtime.runtime_state VALUES(a,t,0,s);
 ELSE
 UPDATE cluster_o2_collab_runtime.runtime_state SET revision=expected+1,state=s WHERE actor_id=a AND tree_id=t;
 END IF;
 INSERT INTO cluster_o2_collab_runtime.runtime_receipt VALUES(a,t,expected+1,op,fp,e);
 RETURN 'COMMITTED';
END $$;
REVOKE ALL ON cluster_o2_collab_runtime.runtime_state,cluster_o2_collab_runtime.runtime_receipt FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_o2_collab_runtime.commit_runtime(uuid,text,integer,uuid,text,jsonb,text) FROM PUBLIC;
COMMIT;
