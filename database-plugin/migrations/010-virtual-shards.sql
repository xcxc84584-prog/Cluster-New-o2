-- DB02 only. Versioned contiguous hash ranges for the typed DB01 gateway.
-- Routing is still pinned to the original authority until cutover can prove
-- a new target's fence. Old generations remain available for inspection.
CREATE TABLE cluster_db_plugin.resource_route_generations (
 version bigint PRIMARY KEY CHECK(version>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE cluster_db_plugin.resource_route_revision (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 version bigint REFERENCES cluster_db_plugin.resource_route_generations(version)
);
INSERT INTO cluster_db_plugin.resource_route_revision DEFAULT VALUES;
CREATE TABLE cluster_db_plugin.resource_route_ranges (
 version bigint NOT NULL REFERENCES cluster_db_plugin.resource_route_generations(version),
 lower_hash integer NOT NULL CHECK(lower_hash>=0),
 upper_hash integer NOT NULL CHECK(upper_hash<=65536 AND upper_hash>lower_hash),
 owner_node text NOT NULL REFERENCES cluster_db_plugin.registry_nodes(node_id) CHECK(owner_node='DB01-01'),
 PRIMARY KEY(version,lower_hash)
);

-- The boundary list supplies exclusive ends. Its implied start is zero and
-- its final end is 65536, so a published generation has no gaps or overlaps.
CREATE FUNCTION cluster_db_plugin.publish_resource_routes(p_expected bigint,p_ends integer[])
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE revision bigint; next_revision bigint; upper_bound integer; lower_bound integer:=0;
BEGIN
 SELECT version INTO revision FROM cluster_db_plugin.resource_route_revision WHERE singleton FOR UPDATE;
 IF NOT FOUND OR coalesce(revision,0) IS DISTINCT FROM p_expected
 THEN RAISE EXCEPTION 'ROUTE_VERSION_CONFLICT' USING ERRCODE='P0001'; END IF;
 IF p_ends IS NULL OR array_ndims(p_ends) IS DISTINCT FROM 1 OR cardinality(p_ends) NOT BETWEEN 1 AND 4096 OR
    p_ends[array_upper(p_ends,1)] IS DISTINCT FROM 65536
 THEN RAISE EXCEPTION 'ROUTE_MAP_INVALID' USING ERRCODE='P0001'; END IF;
 PERFORM cluster_db_plugin.assert_scheduler_target((SELECT instance_id FROM cluster_db_plugin.node_identity WHERE singleton));
 next_revision:=coalesce(revision,0)+1;
 INSERT INTO cluster_db_plugin.resource_route_generations(version) VALUES(next_revision);
 FOREACH upper_bound IN ARRAY p_ends LOOP
  IF upper_bound IS NULL OR upper_bound<=lower_bound OR upper_bound>65536
  THEN RAISE EXCEPTION 'ROUTE_MAP_INVALID' USING ERRCODE='P0001'; END IF;
  INSERT INTO cluster_db_plugin.resource_route_ranges VALUES(next_revision,lower_bound,upper_bound,'DB01-01');
  lower_bound:=upper_bound;
 END LOOP;
 UPDATE cluster_db_plugin.resource_route_revision SET version=next_revision WHERE singleton;
 RETURN next_revision;
END $$;

CREATE FUNCTION cluster_db_plugin.resource_route(p_instance uuid,p_tenant uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE digest bytea; bucket integer; result jsonb;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF p_tenant IS NULL THEN RAISE EXCEPTION 'ROUTE_MAP_INVALID' USING ERRCODE='P0001'; END IF;
 digest:=sha256(convert_to('database.resource:'||p_tenant::text,'UTF8'));
 bucket:=get_byte(digest,0)*256+get_byte(digest,1);
 SELECT jsonb_build_object('namespace','database.resource','version',r.version::text,'hash',bucket,
   'lower',s.lower_hash,'upper',s.upper_hash,'node',n.node_id,'instance',n.instance_id)
 INTO result FROM cluster_db_plugin.resource_route_revision r
 JOIN cluster_db_plugin.resource_route_ranges s ON s.version=r.version AND bucket<s.upper_hash AND bucket>=s.lower_hash
 JOIN cluster_db_plugin.registry_nodes n ON n.node_id=s.owner_node WHERE r.singleton;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_scheduler_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.identity() n
  WHERE n.cluster_id='DB02' AND n.node_id='DB02-01' AND n.instance_id=p_instance AND n.schema_version=10)
 THEN RAISE EXCEPTION 'SCHEDULER_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;

REVOKE ALL ON TABLE cluster_db_plugin.resource_route_generations,cluster_db_plugin.resource_route_revision,cluster_db_plugin.resource_route_ranges FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_db_plugin.publish_resource_routes(bigint,integer[]),cluster_db_plugin.resource_route(uuid,uuid) FROM PUBLIC;
