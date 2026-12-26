-- DB01 only; typed foundation resource catalog, not a generic business JSON table.
-- Old DB01 versions 1 and 2 remain byte-identical.
CREATE TABLE cluster_db_plugin.resource_catalog (
 tenant_id uuid NOT NULL,
 resource_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind ~ '^[a-z][a-z0-9._-]{0,63}$'),
 title text NOT NULL CHECK(char_length(title) BETWEEN 1 AND 256 AND octet_length(title)<=1024 AND btrim(title)<>''),
 version bigint NOT NULL CHECK(version>0),
 deleted boolean NOT NULL DEFAULT false,
 PRIMARY KEY(tenant_id,resource_id)
);
CREATE INDEX resource_catalog_live_cursor ON cluster_db_plugin.resource_catalog(tenant_id,resource_id) WHERE NOT deleted;

CREATE TABLE cluster_db_plugin.operation_ledger (
 tenant_id uuid NOT NULL,
 operation_id uuid NOT NULL,
 payload_hash text NOT NULL CHECK(payload_hash ~ '^[0-9a-f]{64}$'),
 receipt jsonb NOT NULL,
 committed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,operation_id)
);

CREATE TABLE cluster_db_plugin.outbox (
 event_id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL,
 operation_id uuid NOT NULL,
 namespace text NOT NULL CHECK(namespace='database.resource'),
 partition_key text NOT NULL CHECK(partition_key=tenant_id::text),
 resource_id uuid NOT NULL,
 resource_version bigint NOT NULL CHECK(resource_version>0),
 authority_epoch bigint NOT NULL CHECK(authority_epoch>0),
 event_type text NOT NULL CHECK(event_type IN ('create','update','delete')),
 payload jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(tenant_id,operation_id),
 UNIQUE(tenant_id,resource_id,resource_version),
 FOREIGN KEY(tenant_id,operation_id) REFERENCES cluster_db_plugin.operation_ledger(tenant_id,operation_id)
);
-- This index is only a candidate scan order, not a commit-order watermark.
CREATE INDEX outbox_candidates ON cluster_db_plugin.outbox(created_at,event_id);

-- Never grant this helper to the runtime. Each typed operation validates its
-- own target inside the statement/transaction, not via a separate preflight.
CREATE FUNCTION cluster_db_plugin.assert_resource_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(
   SELECT 1 FROM cluster_db_plugin.identity() n
   WHERE n.cluster_id='DB01' AND n.node_id='DB01-01' AND n.instance_id=p_instance AND n.schema_version=3
 ) THEN RAISE EXCEPTION 'RESOURCE_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;

CREATE FUNCTION cluster_db_plugin.assert_resource_read(p_instance uuid,p_tenant uuid,p_epoch bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a cluster_db_plugin.partition_authority%ROWTYPE;
BEGIN
 PERFORM cluster_db_plugin.assert_resource_target(p_instance);
 IF p_tenant IS NULL OR p_epoch IS NULL THEN RAISE EXCEPTION 'RESOURCE_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 SELECT * INTO a FROM cluster_db_plugin.partition_authority
 WHERE namespace='database.resource' AND partition_key=p_tenant::text FOR SHARE;
 IF NOT FOUND OR NOT a.enabled OR a.epoch IS DISTINCT FROM p_epoch
 THEN RAISE EXCEPTION 'FENCE_REJECTED' USING ERRCODE='P0001'; END IF;
END $$;

CREATE FUNCTION cluster_db_plugin.resource_json(a cluster_db_plugin.resource_catalog)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('resourceId',a.resource_id,'kind',a.kind,'title',a.title,
   'version',a.version::text,'deleted',a.deleted)
$$;

-- All mutations, receipt and outbox event commit or roll back together.
-- The receipt is checked before fencing to permit same-payload replay of a
-- confirmed operation even after its original lease expires; replay cannot write.
CREATE FUNCTION cluster_db_plugin.resource_mutate(
 p_instance uuid,p_tenant uuid,p_epoch bigint,p_owner uuid,p_token bigint,p_operation uuid,
 p_action text,p_resource uuid,p_expected bigint,p_kind text,p_title text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE hash text; saved cluster_db_plugin.operation_ledger%ROWTYPE;
 a cluster_db_plugin.resource_catalog%ROWTYPE; event uuid; result jsonb; item jsonb;
BEGIN
 PERFORM cluster_db_plugin.assert_resource_target(p_instance);
 IF p_tenant IS NULL OR p_operation IS NULL OR p_resource IS NULL OR p_epoch IS NULL OR p_epoch<=0 OR p_owner IS NULL OR p_token IS NULL OR p_token<=0
  OR p_action IS NULL OR p_action NOT IN ('create','update','delete')
  OR (p_action='create' AND p_expected IS NOT NULL)
  OR (p_action IN ('update','delete') AND (p_expected IS NULL OR p_expected<=0))
  OR (p_action='delete' AND (p_kind IS NOT NULL OR p_title IS NOT NULL))
  OR (p_action IN ('create','update') AND (p_kind IS NULL OR p_kind !~ '^[a-z][a-z0-9._-]{0,63}$'
      OR p_title IS NULL OR char_length(p_title) NOT BETWEEN 1 AND 256 OR octet_length(p_title)>1024 OR btrim(p_title)=''))
 THEN RAISE EXCEPTION 'RESOURCE_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 hash:=encode(sha256(convert_to(jsonb_build_array(p_tenant,p_action,p_resource,p_expected,p_kind,p_title)::text,'UTF8')),'hex');
 SELECT * INTO saved FROM cluster_db_plugin.operation_ledger WHERE tenant_id=p_tenant AND operation_id=p_operation;
 IF FOUND THEN
   IF saved.payload_hash<>hash THEN RAISE EXCEPTION 'OPERATION_PAYLOAD_CONFLICT' USING ERRCODE='P0001'; END IF;
   RETURN saved.receipt;
 END IF;
 -- Fencing is inside the mutating statement. The lock is held to commit.
 PERFORM cluster_db_plugin.assert_fence('database.resource',p_tenant::text,p_epoch,p_owner,p_token);
 -- Reconcile the race where a peer committed the same operation while waiting.
 SELECT * INTO saved FROM cluster_db_plugin.operation_ledger WHERE tenant_id=p_tenant AND operation_id=p_operation;
 IF FOUND THEN
   IF saved.payload_hash<>hash THEN RAISE EXCEPTION 'OPERATION_PAYLOAD_CONFLICT' USING ERRCODE='P0001'; END IF;
   RETURN saved.receipt;
 END IF;
 IF p_action='create' THEN
   INSERT INTO cluster_db_plugin.resource_catalog(tenant_id,resource_id,kind,title,version)
     VALUES(p_tenant,p_resource,p_kind,p_title,1) ON CONFLICT DO NOTHING RETURNING * INTO a;
 ELSE
   UPDATE cluster_db_plugin.resource_catalog r SET version=r.version+1,
     deleted=(p_action='delete'),kind=CASE WHEN p_action='delete' THEN r.kind ELSE p_kind END,
     title=CASE WHEN p_action='delete' THEN r.title ELSE p_title END
   WHERE r.tenant_id=p_tenant AND r.resource_id=p_resource AND NOT r.deleted AND r.version=p_expected
   RETURNING * INTO a;
 END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'RESOURCE_VERSION_CONFLICT' USING ERRCODE='P0001'; END IF;
 item:=cluster_db_plugin.resource_json(a);
 event:=gen_random_uuid();
 result:=jsonb_build_object('operationId',p_operation,'eventId',event,'resource',item);
 INSERT INTO cluster_db_plugin.operation_ledger(tenant_id,operation_id,payload_hash,receipt)
 VALUES(p_tenant,p_operation,hash,result);
 INSERT INTO cluster_db_plugin.outbox(event_id,tenant_id,operation_id,namespace,partition_key,resource_id,resource_version,authority_epoch,event_type,payload)
 VALUES(event,p_tenant,p_operation,'database.resource',p_tenant::text,p_resource,a.version,p_epoch,p_action,
   CASE WHEN p_action='delete' THEN jsonb_build_object('resourceId',p_resource,'version',a.version::text,'deleted',true) ELSE item END);
 RETURN result;
END $$;

CREATE FUNCTION cluster_db_plugin.resource_read(p_instance uuid,p_tenant uuid,p_epoch bigint,p_resource uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 PERFORM cluster_db_plugin.assert_resource_read(p_instance,p_tenant,p_epoch);
 IF p_resource IS NULL THEN RAISE EXCEPTION 'RESOURCE_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 SELECT cluster_db_plugin.resource_json(r) INTO result FROM cluster_db_plugin.resource_catalog r
 WHERE r.tenant_id=p_tenant AND r.resource_id=p_resource AND NOT r.deleted;
 RETURN result;
END $$;

CREATE FUNCTION cluster_db_plugin.resource_list(p_instance uuid,p_tenant uuid,p_epoch bigint,p_after uuid,p_limit integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 PERFORM cluster_db_plugin.assert_resource_read(p_instance,p_tenant,p_epoch);
 -- Hard response-size ceiling; the caller chooses a bounded page size.
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'RESOURCE_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 WITH candidates AS MATERIALIZED (
  SELECT r.* FROM cluster_db_plugin.resource_catalog r WHERE r.tenant_id=p_tenant AND NOT r.deleted
   AND (p_after IS NULL OR r.resource_id>p_after) ORDER BY r.resource_id LIMIT p_limit+1
 ), page AS (
  SELECT * FROM candidates ORDER BY resource_id LIMIT p_limit
 )
 SELECT jsonb_build_object('items',coalesce((SELECT jsonb_agg(cluster_db_plugin.resource_json(p) ORDER BY p.resource_id) FROM page p),'[]'::jsonb),
  'nextCursor',CASE WHEN (SELECT count(*) FROM candidates)>p_limit THEN (SELECT resource_id FROM page ORDER BY resource_id DESC LIMIT 1) ELSE NULL END)
 INTO result;
 RETURN result;
END $$;

-- A missing receipt means unknown/not observed at query time; it is not proof
-- of rollback. Tenant and target identity are required even without a lease.
CREATE FUNCTION cluster_db_plugin.resource_operation(p_instance uuid,p_tenant uuid,p_operation uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 PERFORM cluster_db_plugin.assert_resource_target(p_instance);
 IF p_tenant IS NULL OR p_operation IS NULL THEN RAISE EXCEPTION 'RESOURCE_INPUT_INVALID' USING ERRCODE='P0001'; END IF;
 SELECT receipt INTO result FROM cluster_db_plugin.operation_ledger WHERE tenant_id=p_tenant AND operation_id=p_operation;
 RETURN result;
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA cluster_db_plugin FROM PUBLIC;
