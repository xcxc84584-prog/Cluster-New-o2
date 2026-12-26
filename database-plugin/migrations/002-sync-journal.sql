-- Explicit owner-only source and tenant subscription; no auto-registration.
CREATE TABLE cluster_db_plugin.sync_sources (
 source text PRIMARY KEY CHECK(source IN ('DB01','DB02')), source_instance uuid NOT NULL UNIQUE
);
CREATE TABLE cluster_db_plugin.sync_tenants (
 tenant_id uuid NOT NULL, source text NOT NULL REFERENCES cluster_db_plugin.sync_sources(source), PRIMARY KEY(tenant_id,source)
);
CREATE TABLE cluster_db_plugin.sync_target_ledger (
 source text NOT NULL, source_instance uuid NOT NULL, event_id uuid NOT NULL, tenant_id uuid NOT NULL,
 operation_id uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('resource','state')), state_kind text NOT NULL,
 entry_id uuid NOT NULL, source_version bigint NOT NULL CHECK(source_version>0), authority_epoch bigint NOT NULL CHECK(authority_epoch>0),
 payload_hash text NOT NULL CHECK(payload_hash ~ '^[0-9a-f]{64}$'), event jsonb NOT NULL,
 applied_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(source,event_id), UNIQUE(source,tenant_id,operation_id),
 UNIQUE(source,tenant_id,kind,state_kind,entry_id,source_version),
 FOREIGN KEY(tenant_id,source) REFERENCES cluster_db_plugin.sync_tenants(tenant_id,source)
);
-- Typed private validator and atomic ledger insertion. Exact canonical jsonb
-- comparison also rejects an equal-hash unequal event.
CREATE FUNCTION cluster_db_plugin.sync_record(p_event jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE src text; inst uuid; eid uuid; tenant uuid; op uuid; typ text; sid uuid; ver bigint; ep bigint; act text; p jsonb; sk text:=''; h text;
 prior cluster_db_plugin.sync_target_ledger%ROWTYPE;
BEGIN
 IF jsonb_typeof(p_event) IS DISTINCT FROM 'object' OR octet_length(p_event::text)>8192 THEN RAISE EXCEPTION 'SYNC_EVENT_INVALID' USING ERRCODE='P0001'; END IF;
 IF NOT (p_event ?& ARRAY['source','sourceInstance','eventId','tenantId','operationId','kind','entryId','version','epoch','action','payload'])
 OR (SELECT count(*) FROM jsonb_object_keys(p_event))<>11
 OR EXISTS(SELECT 1 FROM unnest(ARRAY['source','sourceInstance','eventId','tenantId','operationId','kind','entryId','version','epoch','action']) k WHERE jsonb_typeof(p_event->k) IS DISTINCT FROM 'string')
 OR EXISTS(SELECT 1 FROM unnest(ARRAY['sourceInstance','eventId','tenantId','operationId','entryId']) k
   WHERE p_event->>k !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
 OR (p_event->>'version') !~ '^[1-9][0-9]{0,18}$' OR (p_event->>'epoch') !~ '^[1-9][0-9]{0,18}$'
 THEN RAISE EXCEPTION 'SYNC_EVENT_INVALID' USING ERRCODE='P0001'; END IF;
 IF (p_event->>'version')::numeric>9223372036854775807 OR (p_event->>'epoch')::numeric>9223372036854775807
 THEN RAISE EXCEPTION 'SYNC_EVENT_INVALID' USING ERRCODE='P0001'; END IF;
 src:=p_event->>'source'; inst:=(p_event->>'sourceInstance')::uuid; eid:=(p_event->>'eventId')::uuid;
 tenant:=(p_event->>'tenantId')::uuid; op:=(p_event->>'operationId')::uuid; typ:=p_event->>'kind'; sid:=(p_event->>'entryId')::uuid;
 ver:=(p_event->>'version')::bigint; ep:=(p_event->>'epoch')::bigint; act:=p_event->>'action'; p:=p_event->'payload';
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'SYNC_EVENT_INVALID' USING ERRCODE='P0001'; END IF;
 IF src='DB01' AND typ='resource' AND act IN ('create','update','delete') THEN
   IF jsonb_typeof(p->'resourceId') IS DISTINCT FROM 'string' OR p->>'resourceId' IS DISTINCT FROM sid::text
   OR jsonb_typeof(p->'version') IS DISTINCT FROM 'string' OR p->>'version' IS DISTINCT FROM ver::text
   OR p->'deleted' IS DISTINCT FROM to_jsonb(act='delete')
   OR (act='delete' AND ((SELECT count(*) FROM jsonb_object_keys(p))<>3 OR NOT (p ?& ARRAY['resourceId','version','deleted'])))
   OR (act<>'delete' AND ((SELECT count(*) FROM jsonb_object_keys(p))<>5 OR NOT (p ?& ARRAY['resourceId','version','deleted','kind','title'])
      OR jsonb_typeof(p->'kind') IS DISTINCT FROM 'string' OR p->>'kind' !~ '^[a-z][a-z0-9._-]{0,63}$'
      OR jsonb_typeof(p->'title') IS DISTINCT FROM 'string' OR char_length(p->>'title') NOT BETWEEN 1 AND 256
      OR octet_length(p->>'title')>1024 OR btrim(p->>'title')=''))
   OR (act='create' AND ver<>1) OR (act<>'create' AND ver<=1)
   THEN RAISE EXCEPTION 'SYNC_EVENT_INVALID' USING ERRCODE='P0001'; END IF;
 ELSIF src='DB02' AND typ='state' AND act IN ('create','renew','revoke','transition') THEN
   sk:=p->>'stateKind';
   IF (SELECT count(*) FROM jsonb_object_keys(p))<>1 OR jsonb_typeof(p->'stateKind') IS DISTINCT FROM 'string'
   OR sk NOT IN ('session','credential','task') OR (act='transition' AND sk<>'task') OR (act IN ('renew','revoke') AND sk='task')
   OR (act='create' AND ver<>1) OR (act<>'create' AND ver<=1)
   THEN RAISE EXCEPTION 'SYNC_EVENT_INVALID' USING ERRCODE='P0001'; END IF;
 ELSE RAISE EXCEPTION 'SYNC_EVENT_INVALID' USING ERRCODE='P0001'; END IF;
 PERFORM 1 FROM cluster_db_plugin.sync_sources s JOIN cluster_db_plugin.sync_tenants t USING(source)
 WHERE s.source=src AND s.source_instance=inst AND t.tenant_id=tenant FOR SHARE OF s,t;
 IF NOT FOUND THEN RAISE EXCEPTION 'SYNC_SOURCE_DENIED' USING ERRCODE='P0001'; END IF;
 h:=encode(sha256(convert_to(p_event::text,'UTF8')),'hex');
 INSERT INTO cluster_db_plugin.sync_target_ledger(source,source_instance,event_id,tenant_id,operation_id,kind,state_kind,entry_id,source_version,authority_epoch,payload_hash,event)
 VALUES(src,inst,eid,tenant,op,typ,sk,sid,ver,ep,h,p_event) ON CONFLICT DO NOTHING;
 IF FOUND THEN RETURN true; END IF;
 SELECT * INTO prior FROM cluster_db_plugin.sync_target_ledger l WHERE l.source=src AND l.event_id=eid;
 IF NOT FOUND OR prior.payload_hash IS DISTINCT FROM h OR prior.event IS DISTINCT FROM p_event
 THEN RAISE EXCEPTION 'SYNC_EVENT_CONFLICT' USING ERRCODE='P0001'; END IF;
 RETURN false;
END $$;
-- DB03 journal append only; not a source mirror or verified backup/restore.
CREATE FUNCTION cluster_db_plugin.sync_apply(p_instance uuid,p_event jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE fresh boolean;
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.identity() n WHERE
   n.cluster_id='DB03' AND n.node_id='DB03-01' AND n.instance_id=p_instance AND n.schema_version=2)
 THEN RAISE EXCEPTION 'SYNC_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
 fresh:=cluster_db_plugin.sync_record(p_event);
 RETURN jsonb_build_object('status',CASE WHEN fresh THEN 'applied' ELSE 'duplicate' END,'eventId',p_event->>'eventId');
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cluster_db_plugin FROM PUBLIC;
