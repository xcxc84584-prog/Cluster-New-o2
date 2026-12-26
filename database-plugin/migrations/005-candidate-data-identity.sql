-- DB01 v5. Candidate provisioning can publish identity only. Legacy data and
-- sync RPCs remain pinned to the deployment's original writable node.
ALTER TABLE cluster_db_plugin.node_identity DROP CONSTRAINT node_identity_check;
ALTER TABLE cluster_db_plugin.node_identity ADD CHECK(node_id ~ '^DB01-(0[1-9]|[1-9][0-9])$' AND cluster_id='DB01');

CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_resource_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.identity() n
  WHERE n.cluster_id='DB01' AND n.node_id='DB01-01' AND n.instance_id=p_instance AND n.schema_version=5)
 THEN RAISE EXCEPTION 'RESOURCE_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;
CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_sync_source(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.identity() n
  WHERE n.cluster_id='DB01' AND n.node_id='DB01-01' AND n.instance_id=p_instance AND n.schema_version=5)
 THEN RAISE EXCEPTION 'SYNC_SOURCE_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;
