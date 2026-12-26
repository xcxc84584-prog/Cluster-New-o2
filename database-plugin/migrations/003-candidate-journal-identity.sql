-- DB03 v3. The journal target remains the deployment's original node.
ALTER TABLE cluster_db_plugin.node_identity DROP CONSTRAINT node_identity_check;
ALTER TABLE cluster_db_plugin.node_identity ADD CHECK(node_id ~ '^DB03-(0[1-9]|[1-9][0-9])$' AND cluster_id='DB03');

CREATE OR REPLACE FUNCTION cluster_db_plugin.sync_apply(p_instance uuid,p_event jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE fresh boolean;
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.identity() n WHERE
   n.cluster_id='DB03' AND n.node_id='DB03-01' AND n.instance_id=p_instance AND n.schema_version=3)
 THEN RAISE EXCEPTION 'SYNC_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
 fresh:=cluster_db_plugin.sync_record(p_event);
 RETURN jsonb_build_object('status',CASE WHEN fresh THEN 'applied' ELSE 'duplicate' END,'eventId',p_event->>'eventId');
END $$;
