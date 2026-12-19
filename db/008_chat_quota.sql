BEGIN;
CREATE SCHEMA IF NOT EXISTS cluster_o2_chat;
REVOKE ALL ON SCHEMA cluster_o2_chat FROM PUBLIC;
GRANT USAGE ON SCHEMA cluster_o2_chat TO cluster_o2_google_worker;
CREATE TABLE IF NOT EXISTS cluster_o2_chat.daily (
 actor uuid NOT NULL, day date NOT NULL, used bigint NOT NULL DEFAULT 0 CHECK(used>=0), PRIMARY KEY(actor,day)
);
CREATE TABLE IF NOT EXISTS cluster_o2_chat.requests (
 actor uuid NOT NULL, id uuid NOT NULL, day date NOT NULL, reserved bigint NOT NULL, actual bigint, PRIMARY KEY(actor,id)
);
CREATE OR REPLACE FUNCTION cluster_o2_chat.reserve(p_actor uuid,p_id uuid,p_reserve bigint,p_limit bigint)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,cluster_o2_chat AS $$
DECLARE d date := (now() AT TIME ZONE 'UTC')::date; n bigint;
BEGIN
 IF p_reserve<0 OR p_limit<0 THEN RETURN 'INVALID'; END IF;
 INSERT INTO cluster_o2_chat.daily(actor,day) VALUES(p_actor,d) ON CONFLICT DO NOTHING;
 SELECT used INTO n FROM cluster_o2_chat.daily WHERE actor=p_actor AND day=d FOR UPDATE;
 IF EXISTS(SELECT 1 FROM cluster_o2_chat.requests WHERE actor=p_actor AND id=p_id) THEN RETURN 'DUPLICATE'; END IF;
 IF p_limit>0 AND n+p_reserve>p_limit THEN RETURN 'QUOTA'; END IF;
 INSERT INTO cluster_o2_chat.requests(actor,id,day,reserved) VALUES(p_actor,p_id,d,p_reserve);
 UPDATE cluster_o2_chat.daily SET used=used+p_reserve WHERE actor=p_actor AND day=d;
 RETURN 'OK';
END $$;
CREATE OR REPLACE FUNCTION cluster_o2_chat.settle(p_actor uuid,p_id uuid,p_actual bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,cluster_o2_chat AS $$
DECLARE r cluster_o2_chat.requests%ROWTYPE;
BEGIN
 IF p_actual<0 THEN RETURN; END IF;
 SELECT * INTO r FROM cluster_o2_chat.requests WHERE actor=p_actor AND id=p_id FOR UPDATE;
 IF NOT FOUND OR r.actual IS NOT NULL THEN RETURN; END IF;
 UPDATE cluster_o2_chat.daily SET used=used-r.reserved+p_actual WHERE actor=p_actor AND day=r.day;
 UPDATE cluster_o2_chat.requests SET actual=p_actual WHERE actor=p_actor AND id=p_id;
END $$;
CREATE OR REPLACE FUNCTION cluster_o2_chat.usage(p_actor uuid)
RETURNS bigint LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,cluster_o2_chat AS $$
 SELECT coalesce((SELECT used FROM cluster_o2_chat.daily WHERE actor=p_actor AND day=(now() AT TIME ZONE 'UTC')::date),0)
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cluster_o2_chat FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cluster_o2_chat.reserve(uuid,uuid,bigint,bigint),cluster_o2_chat.settle(uuid,uuid,bigint),cluster_o2_chat.usage(uuid) TO cluster_o2_google_worker;
COMMIT;
