-- DB02 schema v7, source and target synchronization. Prior migrations preserved.
CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_scheduler_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(
  SELECT 1 FROM cluster_db_plugin.identity() n
  WHERE n.cluster_id='DB02' AND n.node_id='DB02-01' AND n.instance_id=p_instance AND n.schema_version=7
 ) THEN RAISE EXCEPTION 'SCHEDULER_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;

-- S0.6 source outbox: independent durable delivery per fixed consumer.
-- The original mutation/outbox transaction remains authoritative. No timestamp
-- or sequence is used as a commit watermark.
CREATE TABLE cluster_db_plugin.sync_consumers (
 consumer text PRIMARY KEY CHECK(consumer IN ('index','backup')),
 retention_ms bigint NOT NULL CHECK(retention_ms BETWEEN 0 AND 31536000000),
 registered_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE cluster_db_plugin.sync_capacity (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 hard_cap integer NOT NULL DEFAULT 0 CHECK(hard_cap>=0),
 occupied bigint NOT NULL DEFAULT 0 CHECK(occupied>=0)
);
INSERT INTO cluster_db_plugin.sync_capacity DEFAULT VALUES;
CREATE TABLE cluster_db_plugin.sync_deliveries (
 consumer text NOT NULL REFERENCES cluster_db_plugin.sync_consumers(consumer),
 event_id uuid NOT NULL REFERENCES cluster_db_plugin.state_outbox(event_id) ON DELETE CASCADE,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','claimed','ack','poison')),
 available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 lease_until timestamptz, owner_id uuid, token uuid,
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
 last_result text CHECK(last_result IN ('ack','retry','poison')),
 last_error text CHECK(last_error IS NULL OR last_error ~ '^[A-Z][A-Z0-9_]{0,63}$'),
 acked_at timestamptz,
 PRIMARY KEY(consumer,event_id)
);
CREATE INDEX sync_delivery_pending ON cluster_db_plugin.sync_deliveries(consumer,available_at,event_id) WHERE status='pending';
CREATE INDEX sync_delivery_claimed ON cluster_db_plugin.sync_deliveries(consumer,lease_until,event_id) WHERE status='claimed';
CREATE INDEX sync_delivery_poison ON cluster_db_plugin.sync_deliveries(consumer,event_id) WHERE status='poison';
CREATE INDEX sync_delivery_backlog ON cluster_db_plugin.sync_deliveries(consumer,event_id) WHERE status<>'ack';
CREATE INDEX sync_delivery_acked ON cluster_db_plugin.sync_deliveries(consumer,event_id) WHERE status='ack';

CREATE FUNCTION cluster_db_plugin.assert_sync_source(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.identity()
 WHERE cluster_id='DB02' AND node_id='DB02-01' AND instance_id=p_instance AND schema_version=7)
 THEN RAISE EXCEPTION 'SYNC_SOURCE_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;

-- Optional exact cap. Configuration obtains a table lock against inserts and
-- deletes, so the counter is authoritative only when enabled. Disabled writes
-- avoid global row updates. No unacknowledged event is discarded for capacity.
CREATE FUNCTION cluster_db_plugin.sync_source_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM cluster_db_plugin.sync_capacity WHERE singleton AND hard_cap>0) THEN
  UPDATE cluster_db_plugin.sync_capacity SET occupied=occupied+1 WHERE singleton AND occupied<hard_cap;
  IF NOT FOUND THEN RAISE EXCEPTION 'SYNC_OUTBOX_CAPACITY' USING ERRCODE='P0001'; END IF;
 END IF;
 INSERT INTO cluster_db_plugin.sync_deliveries(consumer,event_id)
 SELECT consumer,NEW.event_id FROM cluster_db_plugin.sync_consumers;
 RETURN NEW;
END $$;
CREATE TRIGGER sync_source_insert AFTER INSERT ON cluster_db_plugin.state_outbox
FOR EACH ROW EXECUTE FUNCTION cluster_db_plugin.sync_source_insert();
CREATE FUNCTION cluster_db_plugin.sync_source_delete()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM cluster_db_plugin.sync_capacity WHERE singleton AND hard_cap>0) THEN
  UPDATE cluster_db_plugin.sync_capacity SET occupied=occupied-1 WHERE singleton;
 END IF;
 RETURN OLD;
END $$;
CREATE TRIGGER sync_source_delete AFTER DELETE ON cluster_db_plugin.state_outbox
FOR EACH ROW EXECUTE FUNCTION cluster_db_plugin.sync_source_delete();

-- Owner provisioning only: lock source writes while taking the initial backlog
-- snapshot, so no insert can fall between registration and trigger population.
-- Register during maintenance; large historical backlog requires capacity review.
CREATE FUNCTION cluster_db_plugin.sync_register_consumer(p_instance uuid,p_consumer text,p_retention_ms bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM cluster_db_plugin.assert_sync_source(p_instance);
 IF p_consumer IS NULL OR p_consumer NOT IN ('index','backup') OR p_retention_ms IS NULL OR p_retention_ms NOT BETWEEN 0 AND 31536000000
 THEN RAISE EXCEPTION 'SYNC_INPUT_INVALID'; END IF;
 LOCK TABLE cluster_db_plugin.state_outbox IN SHARE ROW EXCLUSIVE MODE;
 INSERT INTO cluster_db_plugin.sync_consumers(consumer,retention_ms) VALUES(p_consumer,p_retention_ms)
 ON CONFLICT(consumer) DO UPDATE SET retention_ms=excluded.retention_ms;
 INSERT INTO cluster_db_plugin.sync_deliveries(consumer,event_id)
 SELECT p_consumer,event_id FROM cluster_db_plugin.state_outbox ON CONFLICT DO NOTHING;
 RETURN true;
END $$;
CREATE FUNCTION cluster_db_plugin.sync_configure_capacity(p_instance uuid,p_cap integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM cluster_db_plugin.assert_sync_source(p_instance);
 IF p_cap IS NULL OR p_cap<0 THEN RAISE EXCEPTION 'SYNC_INPUT_INVALID'; END IF;
 LOCK TABLE cluster_db_plugin.state_outbox IN SHARE ROW EXCLUSIVE MODE;
 UPDATE cluster_db_plugin.sync_capacity SET hard_cap=p_cap,
 occupied=CASE WHEN p_cap=0 THEN 0 ELSE (SELECT count(*) FROM cluster_db_plugin.state_outbox) END WHERE singleton;
 RETURN true;
END $$;
CREATE FUNCTION cluster_db_plugin.sync_status(p_instance uuid,p_consumer text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE backlog integer; poison integer; claimed integer; acked integer; cap constant integer:=1000;
BEGIN
 PERFORM cluster_db_plugin.assert_sync_source(p_instance);
 IF NOT EXISTS(SELECT 1 FROM cluster_db_plugin.sync_consumers WHERE consumer=p_consumer)
 THEN RAISE EXCEPTION 'SYNC_CONSUMER_UNREGISTERED'; END IF;
 -- Bounded index scans: values are exact up to 1000, otherwise a
 -- documented lower bound. No full-delivery count on every claim.
 SELECT count(*) INTO backlog FROM (SELECT 1 FROM cluster_db_plugin.sync_deliveries WHERE consumer=p_consumer AND status<>'ack' LIMIT cap+1) q;
 SELECT count(*) INTO poison FROM (SELECT 1 FROM cluster_db_plugin.sync_deliveries WHERE consumer=p_consumer AND status='poison' LIMIT cap+1) q;
 SELECT count(*) INTO claimed FROM (SELECT 1 FROM cluster_db_plugin.sync_deliveries WHERE consumer=p_consumer AND status='claimed' LIMIT cap+1) q;
 SELECT count(*) INTO acked FROM (SELECT 1 FROM cluster_db_plugin.sync_deliveries WHERE consumer=p_consumer AND status='ack' LIMIT cap+1) q;
 RETURN jsonb_build_object('backlog',least(backlog,cap),'poison',least(poison,cap),'claimed',least(claimed,cap),'acked',least(acked,cap),
 'backlogLowerBound',backlog>cap,'poisonLowerBound',poison>cap,'claimedLowerBound',claimed>cap,'ackedLowerBound',acked>cap);
END $$;
CREATE FUNCTION cluster_db_plugin.sync_claim(p_instance uuid,p_consumer text,p_owner uuid,p_limit integer,p_ttl_ms integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE items jsonb; t timestamptz:=clock_timestamp();
BEGIN
 PERFORM cluster_db_plugin.assert_sync_source(p_instance);
 IF NOT EXISTS(SELECT 1 FROM cluster_db_plugin.sync_consumers WHERE consumer=p_consumer)
 THEN RAISE EXCEPTION 'SYNC_CONSUMER_UNREGISTERED'; END IF;
 IF p_owner IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_ttl_ms IS NULL OR p_ttl_ms NOT BETWEEN 100 AND 60000
 THEN RAISE EXCEPTION 'SYNC_INPUT_INVALID'; END IF;
 -- Exhausted abandoned leases are moved to durable poison, not silently lost.
 WITH exhausted AS (SELECT event_id FROM cluster_db_plugin.sync_deliveries WHERE consumer=p_consumer AND
 status='claimed' AND lease_until<=t AND attempts>=8 ORDER BY lease_until LIMIT p_limit FOR UPDATE SKIP LOCKED)
 UPDATE cluster_db_plugin.sync_deliveries d SET status='poison',last_result='poison',last_error='LEASE_EXHAUSTED',lease_until=NULL
 FROM exhausted e WHERE d.consumer=p_consumer AND d.event_id=e.event_id;
 WITH picked AS (
 SELECT d.event_id FROM cluster_db_plugin.sync_deliveries d
 WHERE d.consumer=p_consumer AND d.attempts<8 AND
 ((d.status='pending' AND d.available_at<=t) OR (d.status='claimed' AND d.lease_until<=t))
 ORDER BY d.available_at,d.event_id LIMIT p_limit FOR UPDATE SKIP LOCKED
 ), claimed AS (
 UPDATE cluster_db_plugin.sync_deliveries d SET status='claimed',attempts=attempts+1,owner_id=p_owner,
 token=gen_random_uuid(),lease_until=t+p_ttl_ms*interval '1 millisecond',last_result=NULL
 FROM picked p WHERE d.consumer=p_consumer AND d.event_id=p.event_id RETURNING d.event_id,d.token
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('source','DB02','sourceInstance',p_instance,'eventId',o.event_id,
 'tenantId',o.tenant_id,'operationId',o.operation_id,'kind','state','entryId',o.state_id,'version',o.version::text,
 'epoch',o.authority_epoch::text,'action',o.action,'payload',jsonb_build_object('stateKind',o.kind),'token',c.token)),'[]'::jsonb)
 INTO items FROM claimed c JOIN cluster_db_plugin.state_outbox o USING(event_id);
 RETURN jsonb_build_object('items',items)||cluster_db_plugin.sync_status(p_instance,p_consumer);
END $$;
CREATE FUNCTION cluster_db_plugin.sync_finish(p_instance uuid,p_consumer text,p_owner uuid,p_event uuid,p_token uuid,p_result text,p_delay_ms integer,p_error text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d cluster_db_plugin.sync_deliveries%ROWTYPE; t timestamptz:=clock_timestamp(); outcome text;
BEGIN
 PERFORM cluster_db_plugin.assert_sync_source(p_instance);
 IF p_owner IS NULL OR p_event IS NULL OR p_token IS NULL OR p_result IS NULL OR p_result NOT IN ('ack','retry','poison') OR
 p_delay_ms IS NULL OR p_delay_ms NOT BETWEEN 0 AND 3600000 OR (p_error IS NOT NULL AND p_error !~ '^[A-Z][A-Z0-9_]{0,63}$')
 THEN RAISE EXCEPTION 'SYNC_INPUT_INVALID'; END IF;
 SELECT * INTO d FROM cluster_db_plugin.sync_deliveries WHERE consumer=p_consumer AND event_id=p_event FOR UPDATE;
 IF NOT FOUND OR d.owner_id IS DISTINCT FROM p_owner OR d.token IS DISTINCT FROM p_token THEN RETURN false; END IF;
 t:=clock_timestamp();
 IF d.last_result=p_result AND d.status<>'claimed' THEN RETURN true; END IF;
 IF d.status<>'claimed' OR d.lease_until<=t THEN RETURN false; END IF;
 outcome:=CASE WHEN p_result='ack' THEN 'ack' WHEN p_result='poison' OR d.attempts>=8 THEN 'poison' ELSE 'pending' END;
 UPDATE cluster_db_plugin.sync_deliveries SET status=outcome,last_result=p_result,last_error=p_error,
 lease_until=NULL,available_at=t+greatest(p_delay_ms,100)*interval '1 millisecond',
 acked_at=CASE WHEN outcome='ack' THEN t ELSE NULL END WHERE consumer=p_consumer AND event_id=p_event;
 RETURN true;
END $$;
CREATE FUNCTION cluster_db_plugin.sync_replay(p_instance uuid,p_consumer text,p_event uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM cluster_db_plugin.assert_sync_source(p_instance);
 UPDATE cluster_db_plugin.sync_deliveries SET status='pending',available_at=clock_timestamp(),attempts=0,
 token=NULL,owner_id=NULL,lease_until=NULL,last_result=NULL,last_error=NULL WHERE consumer=p_consumer AND event_id=p_event AND status='poison';
 RETURN FOUND;
END $$;
CREATE FUNCTION cluster_db_plugin.sync_cleanup(p_instance uuid,p_limit integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE removed integer;
BEGIN
 PERFORM cluster_db_plugin.assert_sync_source(p_instance);
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'SYNC_INPUT_INVALID'; END IF;
 -- No administrative cleanup until both fixed consumers explicitly required.
 -- Synchronize with owner registration/retention changes.
 LOCK TABLE cluster_db_plugin.state_outbox IN ROW EXCLUSIVE MODE;
 LOCK TABLE cluster_db_plugin.sync_consumers IN SHARE MODE;
 IF (SELECT count(*) FROM cluster_db_plugin.sync_consumers)<>2 THEN RETURN 0; END IF;
 WITH eligible AS (
 SELECT o.event_id FROM cluster_db_plugin.state_outbox o
 WHERE NOT EXISTS(SELECT 1 FROM cluster_db_plugin.sync_consumers c
 LEFT JOIN cluster_db_plugin.sync_deliveries d ON d.consumer=c.consumer AND d.event_id=o.event_id
 WHERE d.status IS DISTINCT FROM 'ack' OR d.acked_at IS NULL OR
 d.acked_at+c.retention_ms*interval '1 millisecond'>clock_timestamp())
 ORDER BY o.created_at,o.event_id LIMIT p_limit FOR UPDATE OF o SKIP LOCKED
 )
 DELETE FROM cluster_db_plugin.state_outbox o USING eligible e WHERE o.event_id=e.event_id;
 GET DIAGNOSTICS removed=ROW_COUNT;RETURN removed;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cluster_db_plugin FROM PUBLIC;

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
 payload_hash text NOT NULL CHECK(payload_hash ~ '^[0-9a-f]{64}$'),
 applied_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(source,event_id), UNIQUE(source,tenant_id,operation_id),
 UNIQUE(source,tenant_id,kind,state_kind,entry_id,source_version),
 FOREIGN KEY(tenant_id,source) REFERENCES cluster_db_plugin.sync_tenants(tenant_id,source)
);
-- Typed private validator and atomic ledger insertion. Store only canonical
-- SHA-256 + identifiers in DB02 (not resource title or full payload). Identity
-- assumes SHA-256 collision resistance; conflicting hashes/keys fail closed.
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
 INSERT INTO cluster_db_plugin.sync_target_ledger(source,source_instance,event_id,tenant_id,operation_id,kind,state_kind,entry_id,source_version,authority_epoch,payload_hash)
 VALUES(src,inst,eid,tenant,op,typ,sk,sid,ver,ep,h) ON CONFLICT DO NOTHING;
 IF FOUND THEN RETURN true; END IF;
 SELECT * INTO prior FROM cluster_db_plugin.sync_target_ledger l WHERE l.source=src AND l.event_id=eid;
 IF NOT FOUND OR prior.payload_hash IS DISTINCT FROM h
 THEN RAISE EXCEPTION 'SYNC_EVENT_CONFLICT' USING ERRCODE='P0001'; END IF;
 RETURN false;
END $$;
-- Typed state IDs may overlap. Deterministic projection ID and reverse map
-- detect hash collisions rather than merging distinct state entries.
CREATE FUNCTION cluster_db_plugin.sync_state_index_id(p_kind text,p_entry uuid)
RETURNS uuid LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT substring(encode(sha256(convert_to('state:'||p_kind||':'||p_entry::text,'UTF8')),'hex'),1,32)::uuid
$$;
CREATE TABLE cluster_db_plugin.sync_state_index_keys (
 tenant_id uuid NOT NULL, state_kind text NOT NULL CHECK(state_kind IN ('session','credential','task')),
 entry_id uuid NOT NULL, projection_id uuid NOT NULL,
 PRIMARY KEY(tenant_id,state_kind,entry_id), UNIQUE(tenant_id,projection_id)
);
CREATE FUNCTION cluster_db_plugin.sync_apply(p_instance uuid,p_event jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE fresh boolean; tenant uuid; typ text; entry uuid; projected uuid; ver bigint; act text; st text; sk text;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 fresh:=cluster_db_plugin.sync_record(p_event);
 IF NOT fresh THEN RETURN jsonb_build_object('status','duplicate','eventId',p_event->>'eventId'); END IF;
 tenant:=(p_event->>'tenantId')::uuid; typ:=p_event->>'kind'; entry:=(p_event->>'entryId')::uuid;
 ver:=(p_event->>'version')::bigint; act:=p_event->>'action'; projected:=entry;
 IF typ='state' THEN
   sk:=p_event->'payload'->>'stateKind'; projected:=cluster_db_plugin.sync_state_index_id(sk,entry);
   INSERT INTO cluster_db_plugin.sync_state_index_keys VALUES(tenant,sk,entry,projected) ON CONFLICT DO NOTHING;
   IF NOT EXISTS(SELECT 1 FROM cluster_db_plugin.sync_state_index_keys k WHERE k.tenant_id=tenant AND k.state_kind=sk AND k.entry_id=entry AND k.projection_id=projected)
   THEN RAISE EXCEPTION 'SYNC_INDEX_ID_CONFLICT' USING ERRCODE='P0001'; END IF;
   -- Last recorded state ACTION, not authority status or credential details.
   st:=act;
 ELSE st:=CASE WHEN act='delete' THEN 'deleted' ELSE 'live' END;
 END IF;
 -- Index update and receipt commit or roll back in this one transaction.
 PERFORM cluster_db_plugin.index_apply(p_instance,tenant,typ,projected,ver,st,typ='resource' AND act='delete');
 RETURN jsonb_build_object('status','applied','eventId',p_event->>'eventId');
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cluster_db_plugin FROM PUBLIC;

REVOKE ALL ON ALL TABLES IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cluster_db_plugin FROM PUBLIC;
