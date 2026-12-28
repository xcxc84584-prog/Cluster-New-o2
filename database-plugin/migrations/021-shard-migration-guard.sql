-- Serialize competing PREPARE requests and reject late updates from prior migrations.
CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_scheduler_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(
  SELECT 1 FROM cluster_db_plugin.identity() n
  WHERE n.cluster_id='DB02' AND n.node_id ~ '^DB02-[0-9]{2}$'
    AND n.instance_id=p_instance AND n.schema_version=21
 ) THEN RAISE EXCEPTION 'SCHEDULER_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;

UPDATE cluster_db_plugin.db02_nodes SET schema_version=21
 WHERE instance_id=(SELECT instance_id FROM cluster_db_plugin.identity());

-- migration_upsert uses INSERT ON CONFLICT. The BEFORE INSERT trigger executes
-- before either path, in the transaction that changes the routing registry.
CREATE FUNCTION cluster_db_plugin.guard_shard_migration()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE s cluster_db_plugin.db02_virtual_shards%ROWTYPE;
BEGIN
 SELECT * INTO STRICT s FROM cluster_db_plugin.db02_virtual_shards
 WHERE shard_id=NEW.shard_id FOR UPDATE;
 IF NEW.phase='PREPARE' THEN
  IF s.migration_state<>'STEADY' OR s.owner_node<>NEW.source_node
     OR s.authority_epoch<>NEW.source_epoch OR NEW.target_epoch<>NEW.source_epoch+1
     OR NEW.target_node=NEW.source_node OR EXISTS(
      SELECT 1 FROM cluster_db_plugin.db02_shard_migrations WHERE migration_id=NEW.migration_id)
  THEN RAISE EXCEPTION 'MIGRATION_CONFLICT'; END IF;
 ELSIF s.migration_id IS DISTINCT FROM NEW.migration_id OR s.migration_state='STEADY'
  OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.db02_shard_migrations m
    WHERE m.migration_id=NEW.migration_id AND m.shard_id=NEW.shard_id
    AND m.source_node=NEW.source_node AND m.target_node=NEW.target_node
    AND m.source_epoch=NEW.source_epoch AND m.target_epoch=NEW.target_epoch)
  OR NOT (CASE NEW.phase
    WHEN 'COPY' THEN s.migration_state IN ('PREPARE','COPY')
    WHEN 'SYNC' THEN s.migration_state='COPY'
    WHEN 'VERIFY' THEN s.migration_state='SYNC'
    WHEN 'FENCE' THEN s.migration_state='VERIFY'
    WHEN 'SWITCH' THEN s.migration_state='FENCE' AND NEW.source_digest IS NOT NULL
       AND NEW.source_digest IS NOT DISTINCT FROM NEW.target_digest
    WHEN 'CLEANUP' THEN s.migration_state='SWITCH'
    WHEN 'COMPLETED' THEN s.migration_state='CLEANUP'
    WHEN 'ABORTED' THEN s.migration_state NOT IN ('SWITCH','CLEANUP')
    WHEN 'FAILED' THEN s.migration_state IN ('SWITCH','CLEANUP')
    ELSE false END)
 THEN RAISE EXCEPTION 'MIGRATION_CONFLICT'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION cluster_db_plugin.guard_shard_migration() FROM PUBLIC;
CREATE TRIGGER guard_shard_migration BEFORE INSERT ON cluster_db_plugin.db02_shard_migrations
 FOR EACH ROW EXECUTE FUNCTION cluster_db_plugin.guard_shard_migration();
