-- DB01 and DB02 only. No authority tables are installed in DB03.
CREATE TABLE cluster_db_plugin.partition_authority (
  namespace text NOT NULL CHECK (length(namespace) BETWEEN 1 AND 128),
  partition_key text NOT NULL CHECK (length(partition_key) BETWEEN 1 AND 256),
  epoch bigint NOT NULL CHECK (epoch>0),
  enabled boolean NOT NULL,
  max_lease_ms integer NOT NULL CHECK (max_lease_ms>0),
  lease_owner uuid,
  lease_token bigint NOT NULL DEFAULT 0 CHECK (lease_token>=0),
  lease_until timestamptz,
  PRIMARY KEY(namespace,partition_key),
  CHECK ((lease_owner IS NULL)=(lease_until IS NULL)),
  CHECK (enabled OR lease_owner IS NULL)
);

-- Trusted deployment owner only. No automatic cross-node promotions.
CREATE FUNCTION cluster_db_plugin.register_partition(p_namespace text,p_partition text,p_max_lease_ms integer)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO cluster_db_plugin.partition_authority(namespace,partition_key,epoch,enabled,max_lease_ms)
 VALUES (p_namespace,p_partition,1,true,p_max_lease_ms);
 RETURN 1;
END $$;

-- Trusted deployment owner only. One-way fence until a future verified
-- migration/cutover protocol exists. Row lock serializes against writers.
CREATE FUNCTION cluster_db_plugin.fence_partition(p_namespace text,p_partition text,p_epoch bigint)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE next_epoch bigint;
BEGIN
 UPDATE cluster_db_plugin.partition_authority
 SET epoch=epoch+1,enabled=false,lease_owner=NULL,lease_until=NULL
 WHERE namespace=p_namespace AND partition_key=p_partition AND epoch=p_epoch AND enabled
 RETURNING epoch INTO next_epoch;
 IF NOT FOUND THEN RAISE EXCEPTION 'STALE_AUTHORITY' USING ERRCODE='P0001'; END IF;
 RETURN next_epoch;
END $$;

CREATE FUNCTION cluster_db_plugin.acquire_lease(p_namespace text,p_partition text,p_epoch bigint,p_owner uuid,p_ttl_ms integer)
RETURNS TABLE(epoch bigint,token bigint,expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a cluster_db_plugin.partition_authority%ROWTYPE; t timestamptz;
BEGIN
 SELECT * INTO a FROM cluster_db_plugin.partition_authority x
 WHERE x.namespace=p_namespace AND x.partition_key=p_partition FOR UPDATE;
 t:=clock_timestamp();
 IF NOT FOUND OR NOT a.enabled OR a.epoch IS DISTINCT FROM p_epoch OR p_owner IS NULL
   OR p_ttl_ms IS NULL OR p_ttl_ms<=0 OR p_ttl_ms>a.max_lease_ms
   OR (a.lease_until IS NOT NULL AND a.lease_until>t)
 THEN RAISE EXCEPTION 'LEASE_REJECTED' USING ERRCODE='P0001'; END IF;
 UPDATE cluster_db_plugin.partition_authority x SET lease_owner=p_owner,
   lease_token=a.lease_token+1,lease_until=t+p_ttl_ms*interval '1 millisecond'
 WHERE x.namespace=p_namespace AND x.partition_key=p_partition
 RETURNING x.epoch,x.lease_token,x.lease_until INTO epoch,token,expires_at;
 RETURN NEXT;
END $$;

CREATE FUNCTION cluster_db_plugin.renew_lease(p_namespace text,p_partition text,p_epoch bigint,p_owner uuid,p_token bigint,p_ttl_ms integer)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a cluster_db_plugin.partition_authority%ROWTYPE; t timestamptz; expires timestamptz;
BEGIN
 SELECT * INTO a FROM cluster_db_plugin.partition_authority x
 WHERE x.namespace=p_namespace AND x.partition_key=p_partition FOR UPDATE;
 t:=clock_timestamp();
 IF NOT FOUND OR NOT a.enabled OR a.epoch IS DISTINCT FROM p_epoch OR p_owner IS NULL
   OR a.lease_owner IS DISTINCT FROM p_owner OR a.lease_token IS DISTINCT FROM p_token
   OR a.lease_until IS NULL OR a.lease_until<=t OR p_ttl_ms IS NULL OR p_ttl_ms<=0 OR p_ttl_ms>a.max_lease_ms
 THEN RAISE EXCEPTION 'LEASE_REJECTED' USING ERRCODE='P0001'; END IF;
 UPDATE cluster_db_plugin.partition_authority x SET lease_until=t+p_ttl_ms*interval '1 millisecond'
 WHERE x.namespace=p_namespace AND x.partition_key=p_partition RETURNING x.lease_until INTO expires;
 RETURN expires;
END $$;

CREATE FUNCTION cluster_db_plugin.release_lease(p_namespace text,p_partition text,p_epoch bigint,p_owner uuid,p_token bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE cluster_db_plugin.partition_authority x SET lease_owner=NULL,lease_until=NULL
 WHERE x.namespace=p_namespace AND x.partition_key=p_partition AND x.enabled AND x.epoch=p_epoch
   AND x.lease_owner=p_owner AND x.lease_token=p_token AND x.lease_until>clock_timestamp();
 RETURN FOUND;
END $$;

-- Call only INSIDE the same target transaction as the protected mutation.
-- The row remains locked until transaction end. This is not a reusable
-- authorization receipt or a standalone HTTP preflight.
CREATE FUNCTION cluster_db_plugin.assert_fence(p_namespace text,p_partition text,p_epoch bigint,p_owner uuid,p_token bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a cluster_db_plugin.partition_authority%ROWTYPE;
BEGIN
 SELECT * INTO a FROM cluster_db_plugin.partition_authority x
 WHERE x.namespace=p_namespace AND x.partition_key=p_partition FOR UPDATE;
 IF NOT FOUND OR NOT a.enabled OR a.epoch IS DISTINCT FROM p_epoch OR p_owner IS NULL
   OR a.lease_owner IS DISTINCT FROM p_owner OR a.lease_token IS DISTINCT FROM p_token
   OR a.lease_until IS NULL OR a.lease_until<=clock_timestamp()
 THEN RAISE EXCEPTION 'FENCE_REJECTED' USING ERRCODE='P0001'; END IF;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA cluster_db_plugin FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cluster_db_plugin FROM PUBLIC;
