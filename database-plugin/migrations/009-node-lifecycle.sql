-- DB02 only. READY records a validated deployment, separate from live health
-- and routing authority. DISABLED retains the candidate identity as a tombstone.
ALTER TABLE cluster_db_plugin.registry_candidates DROP CONSTRAINT registry_candidates_lifecycle_check;
ALTER TABLE cluster_db_plugin.registry_candidates ADD CHECK(lifecycle IN ('REGISTERED','VALIDATING','READY','DRAINING','DISABLED'));
ALTER TABLE cluster_db_plugin.registry_candidates ADD COLUMN validated_schema integer,
 ADD COLUMN validated_at timestamptz,
 ADD CHECK((validated_schema IS NULL)=(validated_at IS NULL));
CREATE TABLE cluster_db_plugin.registry_lifecycle_events (
 version bigint PRIMARY KEY,
 node_id text NOT NULL REFERENCES cluster_db_plugin.registry_candidates(node_id),
 previous_state text NOT NULL,
 next_state text NOT NULL,
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION cluster_db_plugin.guard_candidate_lifecycle()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF OLD.lifecycle IN ('READY','DRAINING','DISABLED') AND NEW.lifecycle IN ('REGISTERED','VALIDATING')
 THEN RAISE EXCEPTION 'REGISTRY_INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER registry_candidate_lifecycle BEFORE UPDATE ON cluster_db_plugin.registry_candidates
FOR EACH ROW EXECUTE FUNCTION cluster_db_plugin.guard_candidate_lifecycle();

CREATE FUNCTION cluster_db_plugin.guard_candidate_sync_source()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE state text;
BEGIN
 SELECT lifecycle INTO state FROM cluster_db_plugin.registry_candidates WHERE instance_id=NEW.source_instance FOR SHARE;
 IF FOUND AND state<>'READY' THEN RAISE EXCEPTION 'REGISTRY_NODE_NOT_READY' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER registry_candidate_sync_source BEFORE INSERT OR UPDATE ON cluster_db_plugin.sync_sources
FOR EACH ROW EXECUTE FUNCTION cluster_db_plugin.guard_candidate_sync_source();

-- Trusted operator only. The verification command obtains the observed identity
-- and checks the candidate's restricted role before submitting a READY CAS.
CREATE FUNCTION cluster_db_plugin.transition_candidate(p_expected bigint,p_node text,p_instance uuid,p_next text,p_observed_schema integer)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE revision bigint; prior cluster_db_plugin.registry_candidates%ROWTYPE; desired_schema integer;
BEGIN
 SELECT version INTO revision FROM cluster_db_plugin.registry_revision WHERE singleton FOR UPDATE;
 IF NOT FOUND OR revision IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'REGISTRY_VERSION_CONFLICT' USING ERRCODE='P0001'; END IF;
 PERFORM cluster_db_plugin.assert_scheduler_target((SELECT instance_id FROM cluster_db_plugin.node_identity WHERE singleton));
 IF p_next='DISABLED' THEN LOCK TABLE cluster_db_plugin.sync_sources IN SHARE MODE; END IF;
 SELECT * INTO prior FROM cluster_db_plugin.registry_candidates WHERE node_id=p_node FOR UPDATE;
 IF NOT FOUND OR prior.instance_id IS DISTINCT FROM p_instance THEN RAISE EXCEPTION 'REGISTRY_IDENTITY_MISMATCH' USING ERRCODE='P0001'; END IF;
 IF p_next='READY' AND prior.lifecycle IN ('VALIDATING','DRAINING') THEN
  desired_schema:=CASE prior.cluster_id WHEN 'DB01' THEN 5 WHEN 'DB02' THEN (SELECT schema_version FROM cluster_db_plugin.identity()) WHEN 'DB03' THEN 3 END;
  IF p_observed_schema IS DISTINCT FROM desired_schema THEN RAISE EXCEPTION 'REGISTRY_VALIDATION_REQUIRED' USING ERRCODE='P0001'; END IF;
 ELSIF p_next='DRAINING' AND prior.lifecycle='READY' AND p_observed_schema IS NULL THEN
  NULL;
 ELSIF p_next='DISABLED' AND prior.lifecycle='DRAINING' AND p_observed_schema IS NULL THEN
  -- Candidate runtime roles cannot acquire data authority. Guard all current
  -- ownership references, and serialize against changes to sync subscriptions.
  IF EXISTS(SELECT 1 FROM cluster_db_plugin.registry_nodes WHERE instance_id=prior.instance_id)
     OR EXISTS(SELECT 1 FROM cluster_db_plugin.sync_sources WHERE source_instance=prior.instance_id)
  THEN RAISE EXCEPTION 'REGISTRY_NODE_OWNS_DATA' USING ERRCODE='P0001'; END IF;
 ELSE RAISE EXCEPTION 'REGISTRY_INVALID_TRANSITION' USING ERRCODE='P0001';
 END IF;
 revision:=revision+1;
 UPDATE cluster_db_plugin.registry_candidates SET lifecycle=p_next,version=revision,
  validated_schema=CASE WHEN p_next='READY' THEN p_observed_schema ELSE validated_schema END,
  validated_at=CASE WHEN p_next='READY' THEN clock_timestamp() ELSE validated_at END
 WHERE node_id=p_node;
 INSERT INTO cluster_db_plugin.registry_lifecycle_events(version,node_id,previous_state,next_state)
 VALUES(revision,p_node,prior.lifecycle,p_next);
 UPDATE cluster_db_plugin.registry_revision SET version=revision WHERE singleton;
 RETURN revision;
END $$;

CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_scheduler_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.identity() n
  WHERE n.cluster_id='DB02' AND n.node_id='DB02-01' AND n.instance_id=p_instance AND n.schema_version=9)
 THEN RAISE EXCEPTION 'SCHEDULER_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;
CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_sync_source(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
EXCEPTION WHEN raise_exception THEN
 RAISE EXCEPTION 'SYNC_SOURCE_MISMATCH' USING ERRCODE='P0001';
END $$;

REVOKE ALL ON TABLE cluster_db_plugin.registry_lifecycle_events FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_db_plugin.transition_candidate(bigint,text,uuid,text,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_db_plugin.guard_candidate_lifecycle() FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_db_plugin.guard_candidate_sync_source() FROM PUBLIC;
