-- DB02 only. Candidate inventory is separate from legacy cluster ownership.
ALTER TABLE cluster_db_plugin.node_identity DROP CONSTRAINT node_identity_check;
ALTER TABLE cluster_db_plugin.node_identity ADD CHECK(node_id ~ '^DB02-(0[1-9]|[1-9][0-9])$' AND cluster_id='DB02');

CREATE TABLE cluster_db_plugin.registry_candidates (
 cluster_id text NOT NULL CHECK(cluster_id IN ('DB01','DB02','DB03')),
 node_id text PRIMARY KEY CHECK(node_id ~ '^DB0[123]-(0[2-9]|[1-9][0-9])$' AND left(node_id,4)=cluster_id),
 binding text GENERATED ALWAYS AS (
  CASE cluster_id WHEN 'DB01' THEN 'DATABASE_URL_2' WHEN 'DB02' THEN 'DATABASE_URL_3' WHEN 'DB03' THEN 'DATABASE_URL_4' END
  || '_NODE_' || right(node_id,2)
 ) STORED UNIQUE,
 instance_id uuid NOT NULL UNIQUE,
 lifecycle text NOT NULL DEFAULT 'REGISTERED' CHECK(lifecycle IN ('REGISTERED','VALIDATING')),
 version bigint NOT NULL CHECK(version>0)
);

-- Serializes candidate changes with bootstrap registration through the same
-- revision row. Instance identities cannot belong to both inventories.
CREATE FUNCTION cluster_db_plugin.reject_candidate_identity_collision()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM cluster_db_plugin.registry_candidates c WHERE c.instance_id=NEW.instance_id)
 THEN RAISE EXCEPTION 'REGISTRY_IDENTITY_CONFLICT' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER registry_bootstrap_candidate_identity BEFORE INSERT ON cluster_db_plugin.registry_nodes
FOR EACH ROW EXECUTE FUNCTION cluster_db_plugin.reject_candidate_identity_collision();

-- Owner-only. A candidate cannot acquire authority through this function.
-- Changing identity requires an explicit return from VALIDATING to REGISTERED.
CREATE FUNCTION cluster_db_plugin.configure_candidate(p_expected_version bigint,p_node text,p_instance uuid,p_lifecycle text)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE current_version bigint; next_version bigint; control_instance uuid; prior cluster_db_plugin.registry_candidates%ROWTYPE;
BEGIN
 SELECT version INTO current_version FROM cluster_db_plugin.registry_revision WHERE singleton FOR UPDATE;
 IF NOT FOUND OR current_version IS DISTINCT FROM p_expected_version
 THEN RAISE EXCEPTION 'REGISTRY_VERSION_CONFLICT' USING ERRCODE='P0001'; END IF;
 SELECT instance_id INTO control_instance FROM cluster_db_plugin.node_identity WHERE singleton AND cluster_id='DB02' AND node_id='DB02-01';
 IF NOT FOUND OR p_node IS NULL OR p_node !~ '^DB0[123]-(0[2-9]|[1-9][0-9])$' OR p_instance IS NULL
    OR p_lifecycle IS NULL OR p_lifecycle NOT IN ('REGISTERED','VALIDATING')
 THEN RAISE EXCEPTION 'REGISTRY_INVALID_NODE' USING ERRCODE='P0001'; END IF;
 IF p_instance=control_instance OR EXISTS(SELECT 1 FROM cluster_db_plugin.registry_nodes n WHERE n.instance_id=p_instance)
    OR EXISTS(SELECT 1 FROM cluster_db_plugin.registry_candidates n WHERE n.instance_id=p_instance AND n.node_id<>p_node)
 THEN RAISE EXCEPTION 'REGISTRY_IDENTITY_CONFLICT' USING ERRCODE='P0001'; END IF;
 SELECT * INTO prior FROM cluster_db_plugin.registry_candidates WHERE node_id=p_node;
 IF (NOT FOUND AND p_lifecycle<>'REGISTERED') OR
    (prior.instance_id IS DISTINCT FROM p_instance AND prior.node_id IS NOT NULL
      AND (prior.lifecycle<>'REGISTERED' OR p_lifecycle<>'REGISTERED'))
 THEN RAISE EXCEPTION 'REGISTRY_INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 IF prior.instance_id=p_instance AND prior.lifecycle=p_lifecycle THEN RETURN current_version; END IF;
 next_version:=current_version+1;
 INSERT INTO cluster_db_plugin.registry_candidates(cluster_id,node_id,instance_id,lifecycle,version)
 VALUES(left(p_node,4),p_node,p_instance,p_lifecycle,next_version)
 ON CONFLICT(node_id) DO UPDATE SET instance_id=EXCLUDED.instance_id,lifecycle=EXCLUDED.lifecycle,version=EXCLUDED.version;
 UPDATE cluster_db_plugin.registry_revision SET version=next_version WHERE singleton;
 RETURN next_version;
END $$;

CREATE OR REPLACE FUNCTION cluster_db_plugin.registry_snapshot()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('version',r.version::text,'nodes',coalesce((
  SELECT jsonb_agg(jsonb_build_object('cluster',n.cluster_id,'node',n.node_id,'binding',n.binding,
    'instance',n.instance_id,'version',n.version::text) ORDER BY n.cluster_id)
  FROM cluster_db_plugin.registry_nodes n),'[]'::jsonb),'candidates',coalesce((
  SELECT jsonb_agg(jsonb_build_object('cluster',c.cluster_id,'node',c.node_id,'binding',c.binding,'instance',c.instance_id,
    'lifecycle',c.lifecycle,'version',c.version::text) ORDER BY c.node_id)
  FROM cluster_db_plugin.registry_candidates c),'[]'::jsonb))
 FROM cluster_db_plugin.registry_revision r WHERE r.singleton
$$;

-- Preserve version-checked operations on the deployment's control identity.
CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_scheduler_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.identity() n
  WHERE n.cluster_id='DB02' AND n.node_id='DB02-01' AND n.instance_id=p_instance AND n.schema_version=8)
 THEN RAISE EXCEPTION 'SCHEDULER_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;
CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_sync_source(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.identity() n
  WHERE n.cluster_id='DB02' AND n.node_id='DB02-01' AND n.instance_id=p_instance AND n.schema_version=8)
 THEN RAISE EXCEPTION 'SYNC_SOURCE_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;

REVOKE ALL ON TABLE cluster_db_plugin.registry_candidates FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_db_plugin.configure_candidate(bigint,text,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_db_plugin.reject_candidate_identity_collision() FROM PUBLIC;
