-- The management role can read storage and publication status without seeing
-- keys, manifests, instance IDs, encrypted chunks, or source records.
CREATE OR REPLACE FUNCTION cluster_db_plugin.backup_assert_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.identity() n WHERE
  n.cluster_id='DB03' AND n.node_id='DB03-01' AND n.instance_id=p_instance AND n.schema_version=5)
 THEN RAISE EXCEPTION 'BACKUP_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;

CREATE FUNCTION cluster_db_plugin.backup_overview(p_instance uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 PERFORM cluster_db_plugin.backup_assert_target(p_instance);
 SELECT coalesce(jsonb_agg(jsonb_build_object('source',p.source,'usedBytes',p.used_bytes::text,'maxBytes',p.max_bytes::text,
  'rpoSeconds',p.rpo_seconds,'pending',pending.id IS NOT NULL,'completedAt',latest.completed_at,
  'kind',latest.kind,'dueAt',latest.created_at+make_interval(secs=>p.rpo_seconds)) ORDER BY p.source),'[]'::jsonb)
 INTO result FROM cluster_db_plugin.backup_policies p
 LEFT JOIN LATERAL (SELECT v.completed_at,v.created_at,v.kind FROM cluster_db_plugin.backup_versions v
  WHERE v.source=p.source AND v.completed_at IS NOT NULL ORDER BY v.completed_at DESC,v.id DESC LIMIT 1) latest ON true
 LEFT JOIN LATERAL (SELECT v.id FROM cluster_db_plugin.backup_versions v
  WHERE v.source=p.source AND v.completed_at IS NULL LIMIT 1) pending ON true;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION cluster_db_plugin.sync_apply(p_instance uuid,p_event jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE fresh boolean;
BEGIN
 BEGIN
  PERFORM cluster_db_plugin.backup_assert_target(p_instance);
 EXCEPTION WHEN raise_exception THEN
  RAISE EXCEPTION 'SYNC_TARGET_MISMATCH' USING ERRCODE='P0001';
 END;
 fresh:=cluster_db_plugin.sync_record(p_event);
 RETURN jsonb_build_object('status',CASE WHEN fresh THEN 'applied' ELSE 'duplicate' END,'eventId',p_event->>'eventId');
END $$;

REVOKE ALL ON FUNCTION cluster_db_plugin.backup_overview(uuid) FROM PUBLIC;
