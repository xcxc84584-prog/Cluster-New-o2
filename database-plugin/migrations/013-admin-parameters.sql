-- DB02 control node only. Persist values separately from code-owned definitions.
CREATE TABLE cluster_db_plugin.admin_parameter_snapshot (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 revision bigint NOT NULL DEFAULT 0 CHECK(revision>=0),
 values_json jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(values_json)='object' AND octet_length(values_json::text)<=262144)
);
INSERT INTO cluster_db_plugin.admin_parameter_snapshot DEFAULT VALUES;

CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_scheduler_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.identity() n
  WHERE n.cluster_id='DB02' AND n.node_id='DB02-01' AND n.instance_id=p_instance AND n.schema_version=13)
 THEN RAISE EXCEPTION 'SCHEDULER_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;

CREATE FUNCTION cluster_db_plugin.admin_parameters_read(p_instance uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 RETURN (SELECT jsonb_build_object('revision',revision::text,'values',values_json)
  FROM cluster_db_plugin.admin_parameter_snapshot WHERE singleton);
END $$;

CREATE FUNCTION cluster_db_plugin.admin_parameters_write(p_instance uuid,p_expected bigint,p_values jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE changed bigint;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF p_values IS NULL OR jsonb_typeof(p_values)<>'object' OR octet_length(p_values::text)>262144
 THEN RAISE EXCEPTION 'PARAMETER_STORAGE_INVALID' USING ERRCODE='P0001'; END IF;
 UPDATE cluster_db_plugin.admin_parameter_snapshot SET revision=revision+1,values_json=p_values
 WHERE singleton AND revision=p_expected RETURNING revision INTO changed;
 RETURN changed::text;
END $$;

REVOKE ALL ON TABLE cluster_db_plugin.admin_parameter_snapshot FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_db_plugin.admin_parameters_read(uuid),cluster_db_plugin.admin_parameters_write(uuid,bigint,jsonb) FROM PUBLIC;
