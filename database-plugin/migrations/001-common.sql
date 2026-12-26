-- ONLY run through the explicitly targeted database-plugin migration runner.
-- This directory intentionally sits outside legacy db/*.sql.
CREATE SCHEMA cluster_db_plugin;
REVOKE ALL ON SCHEMA cluster_db_plugin FROM PUBLIC;
CREATE TABLE cluster_db_plugin.node_identity (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  cluster_id text NOT NULL CHECK (cluster_id IN ('DB01','DB02','DB03')),
  node_id text NOT NULL CHECK (node_id=cluster_id||'-01'),
  instance_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE cluster_db_plugin.migrations (
  version integer PRIMARY KEY CHECK (version>0),
  checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
  installed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION cluster_db_plugin.identity()
RETURNS TABLE(cluster_id text,node_id text,instance_id uuid,schema_version integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT n.cluster_id,n.node_id,n.instance_id,coalesce((SELECT max(m.version) FROM cluster_db_plugin.migrations m),0)
 FROM cluster_db_plugin.node_identity n WHERE n.singleton
$$;
REVOKE ALL ON ALL TABLES IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cluster_db_plugin FROM PUBLIC;
