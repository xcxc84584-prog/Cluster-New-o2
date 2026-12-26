-- DB02 only. Durable bootstrap registry; runtime cannot mutate topology.
CREATE TABLE cluster_db_plugin.registry_revision (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 version bigint NOT NULL CHECK(version>=0)
);
INSERT INTO cluster_db_plugin.registry_revision(singleton,version) VALUES(true,0);
CREATE TABLE cluster_db_plugin.registry_nodes (
 cluster_id text PRIMARY KEY CHECK(cluster_id IN ('DB01','DB02','DB03')),
 node_id text NOT NULL UNIQUE CHECK(node_id=cluster_id||'-01'),
 binding text NOT NULL UNIQUE CHECK(binding=CASE cluster_id WHEN 'DB01' THEN 'DATABASE_URL_2' WHEN 'DB02' THEN 'DATABASE_URL_3' WHEN 'DB03' THEN 'DATABASE_URL_4' END),
 instance_id uuid NOT NULL UNIQUE,
 version bigint NOT NULL CHECK(version>0),
 registered_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Only register initial, never replace/remove a node that may own data.
CREATE FUNCTION cluster_db_plugin.register_node(p_expected_version bigint,p_cluster text,p_instance uuid)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE current_version bigint; next_version bigint; b text;
BEGIN
 SELECT version INTO current_version FROM cluster_db_plugin.registry_revision WHERE singleton FOR UPDATE;
 IF NOT FOUND OR current_version IS DISTINCT FROM p_expected_version
 THEN RAISE EXCEPTION 'REGISTRY_VERSION_CONFLICT' USING ERRCODE='P0001'; END IF;
 b:=CASE p_cluster WHEN 'DB01' THEN 'DATABASE_URL_2' WHEN 'DB02' THEN 'DATABASE_URL_3' WHEN 'DB03' THEN 'DATABASE_URL_4' END;
 IF b IS NULL OR p_instance IS NULL THEN RAISE EXCEPTION 'REGISTRY_INVALID_NODE' USING ERRCODE='P0001'; END IF;
 IF p_cluster='DB02' AND NOT EXISTS(SELECT 1 FROM cluster_db_plugin.node_identity n WHERE n.singleton AND n.instance_id=p_instance)
 THEN RAISE EXCEPTION 'REGISTRY_IDENTITY_MISMATCH' USING ERRCODE='P0001'; END IF;
 next_version:=current_version+1;
 INSERT INTO cluster_db_plugin.registry_nodes(cluster_id,node_id,binding,instance_id,version)
 VALUES(p_cluster,p_cluster||'-01',b,p_instance,next_version);
 UPDATE cluster_db_plugin.registry_revision SET version=next_version WHERE singleton;
 RETURN next_version;
END $$;
CREATE FUNCTION cluster_db_plugin.registry_snapshot()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('version',r.version::text,'nodes',coalesce((
  SELECT jsonb_agg(jsonb_build_object('cluster',n.cluster_id,'node',n.node_id,'binding',n.binding,
    'instance',n.instance_id,'version',n.version::text) ORDER BY n.cluster_id)
  FROM cluster_db_plugin.registry_nodes n),'[]'::jsonb))
 FROM cluster_db_plugin.registry_revision r WHERE r.singleton
$$;
REVOKE ALL ON ALL TABLES IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cluster_db_plugin FROM PUBLIC;
