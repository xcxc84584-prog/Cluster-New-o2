-- DB03 only. Backup storage and quotas are independent of the sync journal.
CREATE TABLE cluster_db_plugin.backup_policies (
 source text PRIMARY KEY CHECK(source IN ('DB01','DB02')),
 source_instance uuid NOT NULL UNIQUE,
 max_bytes bigint NOT NULL CHECK(max_bytes>0),
 used_bytes bigint NOT NULL DEFAULT 0 CHECK(used_bytes>=0),
 max_chain integer NOT NULL CHECK(max_chain BETWEEN 1 AND 16),
 rpo_seconds integer NOT NULL CHECK(rpo_seconds BETWEEN 1 AND 31536000),
 retention interval NOT NULL CHECK(retention>=interval '0 seconds')
);
CREATE TABLE cluster_db_plugin.backup_versions (
 id uuid PRIMARY KEY,
 source text NOT NULL REFERENCES cluster_db_plugin.backup_policies(source),
 source_instance uuid NOT NULL,
 source_schema integer NOT NULL CHECK(source_schema>0),
 kind text NOT NULL CHECK(kind IN ('full','incremental','differential')),
 parent uuid REFERENCES cluster_db_plugin.backup_versions(id),
 depth integer NOT NULL CHECK(depth BETWEEN 0 AND 16),
 key_id text NOT NULL CHECK(key_id ~ '^[A-Za-z0-9._-]{1,64}$'),
 chunk_count integer NOT NULL DEFAULT 0 CHECK(chunk_count>=0),
 stored_bytes bigint NOT NULL DEFAULT 0 CHECK(stored_bytes>=0),
 manifest bytea CHECK(octet_length(manifest) BETWEEN 28 AND 16384),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 completed_at timestamptz,
 CHECK((kind='full')=(parent IS NULL)),
 CHECK(completed_at IS NULL OR manifest IS NOT NULL)
);
CREATE UNIQUE INDEX backup_versions_pending_source ON cluster_db_plugin.backup_versions(source) WHERE completed_at IS NULL;
CREATE INDEX backup_versions_source_completed ON cluster_db_plugin.backup_versions(source,completed_at DESC,id DESC);
CREATE INDEX backup_versions_parent ON cluster_db_plugin.backup_versions(parent);
CREATE TABLE cluster_db_plugin.backup_chunks (
 version uuid NOT NULL REFERENCES cluster_db_plugin.backup_versions(id) ON DELETE CASCADE,
 ordinal integer NOT NULL CHECK(ordinal>=0),
 envelope bytea NOT NULL CHECK(octet_length(envelope) BETWEEN 28 AND 1048604),
 PRIMARY KEY(version,ordinal)
);

CREATE FUNCTION cluster_db_plugin.backup_assert_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.identity() n WHERE
   n.cluster_id='DB03' AND n.node_id='DB03-01' AND n.instance_id=p_instance AND n.schema_version=4)
 THEN RAISE EXCEPTION 'BACKUP_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;

-- A caller may run this on existing maintenance ticks. No backup is started
-- before RPO requires it. Hold the same policy lock through the chosen run.
CREATE FUNCTION cluster_db_plugin.backup_next(p_instance uuid,p_source text,p_source_instance uuid,p_schema integer,p_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE policy cluster_db_plugin.backup_policies%ROWTYPE; latest cluster_db_plugin.backup_versions%ROWTYPE;
 baseline cluster_db_plugin.backup_versions%ROWTYPE; due timestamptz; planned text;
BEGIN
 PERFORM cluster_db_plugin.backup_assert_target(p_instance);
 SELECT * INTO policy FROM cluster_db_plugin.backup_policies WHERE source=p_source FOR UPDATE;
 IF NOT FOUND OR policy.source_instance IS DISTINCT FROM p_source_instance THEN RAISE EXCEPTION 'BACKUP_SOURCE_NOT_AUTHORIZED' USING ERRCODE='P0001'; END IF;
 IF EXISTS(SELECT 1 FROM cluster_db_plugin.backup_versions WHERE source=p_source AND completed_at IS NULL)
 THEN RAISE EXCEPTION 'BACKUP_RESUME_REQUIRED' USING ERRCODE='P0001'; END IF;
 SELECT * INTO latest FROM cluster_db_plugin.backup_versions WHERE source=p_source AND completed_at IS NOT NULL ORDER BY completed_at DESC,id DESC LIMIT 1;
 SELECT * INTO baseline FROM cluster_db_plugin.backup_versions WHERE source=p_source AND kind='full' AND completed_at IS NOT NULL ORDER BY completed_at DESC,id DESC LIMIT 1;
 due:=latest.created_at+make_interval(secs=>policy.rpo_seconds);
 IF latest.id IS NULL OR latest.source_schema IS DISTINCT FROM p_schema OR latest.key_id IS DISTINCT FROM p_key THEN planned:='full';
 ELSIF due>clock_timestamp() THEN RETURN jsonb_build_object('kind',NULL,'dueAt',due);
 ELSIF latest.depth>=policy.max_chain OR (latest.kind<>'full' AND latest.stored_bytes>=baseline.stored_bytes) THEN planned:='full';
 ELSE planned:='incremental'; END IF;
 RETURN jsonb_build_object('kind',planned,'dueAt',due);
END $$;

CREATE FUNCTION cluster_db_plugin.backup_begin(p_instance uuid,p_id uuid,p_source text,p_source_instance uuid,
 p_schema integer,p_kind text,p_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE policy cluster_db_plugin.backup_policies%ROWTYPE; base cluster_db_plugin.backup_versions%ROWTYPE; result jsonb;
BEGIN
 PERFORM cluster_db_plugin.backup_assert_target(p_instance);
 SELECT * INTO policy FROM cluster_db_plugin.backup_policies WHERE source=p_source FOR UPDATE;
 IF NOT FOUND OR policy.source_instance IS DISTINCT FROM p_source_instance THEN RAISE EXCEPTION 'BACKUP_SOURCE_NOT_AUTHORIZED' USING ERRCODE='P0001'; END IF;
 IF p_kind IS NULL OR p_kind NOT IN ('full','incremental','differential') THEN RAISE EXCEPTION 'BACKUP_KIND_INVALID' USING ERRCODE='P0001'; END IF;
 IF EXISTS(SELECT 1 FROM cluster_db_plugin.backup_versions WHERE source=p_source AND completed_at IS NULL)
 THEN RAISE EXCEPTION 'BACKUP_RESUME_REQUIRED' USING ERRCODE='P0001'; END IF;
 IF p_kind<>'full' THEN
  SELECT * INTO base FROM cluster_db_plugin.backup_versions WHERE source=p_source AND completed_at IS NOT NULL
    AND (p_kind='incremental' OR kind='full') ORDER BY completed_at DESC,id DESC LIMIT 1;
  IF NOT FOUND OR base.source_instance IS DISTINCT FROM p_source_instance OR base.source_schema IS DISTINCT FROM p_schema OR
     base.key_id IS DISTINCT FROM p_key OR base.depth>=policy.max_chain THEN RAISE EXCEPTION 'BACKUP_FULL_REQUIRED' USING ERRCODE='P0001'; END IF;
 END IF;
 INSERT INTO cluster_db_plugin.backup_versions(id,source,source_instance,source_schema,kind,parent,depth,key_id)
 VALUES(p_id,p_source,p_source_instance,p_schema,p_kind,base.id,coalesce(base.depth+1,0),p_key)
 RETURNING jsonb_build_object('parent',parent,'depth',depth) INTO result;
 RETURN result;
END $$;

CREATE FUNCTION cluster_db_plugin.backup_put(p_instance uuid,p_id uuid,p_ordinal integer,p_envelope bytea)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v cluster_db_plugin.backup_versions%ROWTYPE; size integer:=octet_length(p_envelope);
BEGIN
 PERFORM cluster_db_plugin.backup_assert_target(p_instance);
 SELECT * INTO v FROM cluster_db_plugin.backup_versions WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR v.manifest IS NOT NULL OR v.chunk_count IS DISTINCT FROM p_ordinal OR size IS NULL OR size NOT BETWEEN 28 AND 1048604
 THEN RAISE EXCEPTION 'BACKUP_CHUNK_INVALID' USING ERRCODE='P0001'; END IF;
 UPDATE cluster_db_plugin.backup_policies SET used_bytes=used_bytes+size WHERE source=v.source AND max_bytes-used_bytes>=size;
 IF NOT FOUND THEN RAISE EXCEPTION 'BACKUP_CAPACITY_EXCEEDED' USING ERRCODE='P0001'; END IF;
 INSERT INTO cluster_db_plugin.backup_chunks VALUES(p_id,p_ordinal,p_envelope);
 UPDATE cluster_db_plugin.backup_versions SET chunk_count=chunk_count+1,stored_bytes=stored_bytes+size WHERE id=p_id;
END $$;

CREATE FUNCTION cluster_db_plugin.backup_info(p_instance uuid,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 PERFORM cluster_db_plugin.backup_assert_target(p_instance);
 SELECT jsonb_build_object('id',id,'source',source,'sourceInstance',source_instance,'schema',source_schema,'kind',kind,
   'parent',parent,'depth',depth,'keyId',key_id,'count',chunk_count,'manifest',encode(manifest,'hex'),'completed',completed_at IS NOT NULL)
 INTO result FROM cluster_db_plugin.backup_versions WHERE id=p_id;
 RETURN result;
END $$;

CREATE FUNCTION cluster_db_plugin.backup_chunk(p_instance uuid,p_id uuid,p_ordinal integer)
RETURNS bytea LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result bytea;
BEGIN
 PERFORM cluster_db_plugin.backup_assert_target(p_instance);
 SELECT envelope INTO result FROM cluster_db_plugin.backup_chunks WHERE version=p_id AND ordinal=p_ordinal;
 RETURN result;
END $$;

CREATE FUNCTION cluster_db_plugin.backup_capture(p_instance uuid,p_id uuid,p_count integer,p_manifest bytea)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v cluster_db_plugin.backup_versions%ROWTYPE; size integer:=octet_length(p_manifest);
BEGIN
 PERFORM cluster_db_plugin.backup_assert_target(p_instance);
 SELECT * INTO v FROM cluster_db_plugin.backup_versions WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR v.manifest IS NOT NULL OR v.chunk_count IS DISTINCT FROM p_count OR size IS NULL OR size NOT BETWEEN 28 AND 16384
 THEN RAISE EXCEPTION 'BACKUP_MANIFEST_INVALID' USING ERRCODE='P0001'; END IF;
 UPDATE cluster_db_plugin.backup_policies SET used_bytes=used_bytes+size WHERE source=v.source AND max_bytes-used_bytes>=size;
 IF NOT FOUND THEN RAISE EXCEPTION 'BACKUP_CAPACITY_EXCEEDED' USING ERRCODE='P0001'; END IF;
 UPDATE cluster_db_plugin.backup_versions SET manifest=p_manifest,stored_bytes=stored_bytes+size WHERE id=p_id;
END $$;

CREATE FUNCTION cluster_db_plugin.backup_complete(p_instance uuid,p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM cluster_db_plugin.backup_assert_target(p_instance);
 UPDATE cluster_db_plugin.backup_versions SET completed_at=coalesce(completed_at,clock_timestamp())
 WHERE id=p_id AND manifest IS NOT NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'BACKUP_CAPTURE_REQUIRED' USING ERRCODE='P0001'; END IF;
END $$;

-- Owner-only. Prune obsolete delta leaves. Retain all full baselines until a
-- maintenance path can verify an independent survivor before deleting one.
CREATE FUNCTION cluster_db_plugin.backup_prune(p_instance uuid,p_source text,p_limit integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE policy cluster_db_plugin.backup_policies%ROWTYPE; removed integer; reclaimed bigint;
BEGIN
 PERFORM cluster_db_plugin.backup_assert_target(p_instance);
 SELECT * INTO policy FROM cluster_db_plugin.backup_policies WHERE source=p_source FOR UPDATE;
 IF NOT FOUND OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'BACKUP_PRUNE_INVALID' USING ERRCODE='P0001'; END IF;
 WITH deleted AS (
  DELETE FROM cluster_db_plugin.backup_versions v WHERE v.id IN (
    SELECT old.id FROM cluster_db_plugin.backup_versions old WHERE old.source=p_source AND old.kind<>'full'
     AND old.completed_at<clock_timestamp()-policy.retention
     AND NOT EXISTS(SELECT 1 FROM cluster_db_plugin.backup_versions child WHERE child.parent=old.id)
     AND old.id<>(SELECT id FROM cluster_db_plugin.backup_versions WHERE source=p_source AND completed_at IS NOT NULL ORDER BY completed_at DESC,id DESC LIMIT 1)
    ORDER BY old.completed_at,old.id LIMIT p_limit
  ) RETURNING stored_bytes
 ) SELECT count(*),coalesce(sum(stored_bytes),0) INTO removed,reclaimed FROM deleted;
 UPDATE cluster_db_plugin.backup_policies SET used_bytes=used_bytes-reclaimed WHERE source=p_source;
 RETURN removed;
END $$;

-- Owner-only recovery when a staged capture cannot be verified or resumed.
CREATE FUNCTION cluster_db_plugin.backup_discard_capture(p_instance uuid,p_source text,p_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE reclaimed bigint;
BEGIN
 PERFORM cluster_db_plugin.backup_assert_target(p_instance);
 PERFORM 1 FROM cluster_db_plugin.backup_policies WHERE source=p_source FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 DELETE FROM cluster_db_plugin.backup_versions WHERE source=p_source AND id=p_id AND completed_at IS NULL
 RETURNING stored_bytes INTO reclaimed;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE cluster_db_plugin.backup_policies SET used_bytes=used_bytes-reclaimed WHERE source=p_source;
 RETURN true;
END $$;

CREATE OR REPLACE FUNCTION cluster_db_plugin.sync_apply(p_instance uuid,p_event jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE fresh boolean;
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(SELECT 1 FROM cluster_db_plugin.identity() n WHERE
   n.cluster_id='DB03' AND n.node_id='DB03-01' AND n.instance_id=p_instance AND n.schema_version=4)
 THEN RAISE EXCEPTION 'SYNC_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
 fresh:=cluster_db_plugin.sync_record(p_event);
 RETURN jsonb_build_object('status',CASE WHEN fresh THEN 'applied' ELSE 'duplicate' END,'eventId',p_event->>'eventId');
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cluster_db_plugin FROM PUBLIC;
