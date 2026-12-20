-- Additive, run as schema owner. Existing raw events and compressed occurrences remain intact.
BEGIN;
CREATE SCHEMA IF NOT EXISTS cluster_o2_admin;
REVOKE ALL ON SCHEMA cluster_o2_admin FROM PUBLIC;
CREATE TABLE IF NOT EXISTS cluster_o2_admin.sessions (
 digest text PRIMARY KEY CHECK(digest ~ '^[0-9a-f]{64}$'),
 expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS o2_admin_expiry ON cluster_o2_admin.sessions(expires_at);
CREATE TABLE IF NOT EXISTS cluster_o2_admin.login_budget (
 bucket bigint NOT NULL, subject text NOT NULL, attempts integer NOT NULL,
 PRIMARY KEY(bucket,subject)
);
-- Receipt ordering includes late-arriving events; old rows use original occurrence time.
ALTER TABLE cluster_o2_log.events ADD COLUMN IF NOT EXISTS received_at timestamptz;
ALTER TABLE cluster_o2_log.events ALTER COLUMN received_at SET DEFAULT clock_timestamp();
ALTER TABLE cluster_o2_log.occurrences ADD COLUMN IF NOT EXISTS received_at timestamptz;
ALTER TABLE cluster_o2_log.occurrences ALTER COLUMN received_at SET DEFAULT clock_timestamp();
CREATE INDEX IF NOT EXISTS o2_admin_raw_cursor ON cluster_o2_log.events((coalesce(received_at,occurred_at)) DESC,event_id DESC);
CREATE INDEX IF NOT EXISTS o2_admin_compact_cursor ON cluster_o2_log.occurrences((coalesce(received_at,occurred_at)) DESC,event_id DESC);
CREATE INDEX IF NOT EXISTS o2_admin_raw_chain ON cluster_o2_log.events((envelope->>'chain_run_id'),(coalesce(received_at,occurred_at)) DESC,event_id DESC);
CREATE INDEX IF NOT EXISTS o2_admin_compact_chain ON cluster_o2_log.occurrences((extra->>'chain_run_id'),(coalesce(received_at,occurred_at)) DESC,event_id DESC);
CREATE INDEX IF NOT EXISTS o2_admin_compact_actor ON cluster_o2_log.occurrences(actor_id,(coalesce(received_at,occurred_at)) DESC,event_id DESC);

CREATE OR REPLACE FUNCTION cluster_o2_admin.admit(subject_hash text,window_seconds integer,per_subject integer,global_max integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b bigint; n integer;
BEGIN
 IF subject_hash !~ '^[0-9a-f]{64}$' OR window_seconds NOT BETWEEN 60 AND 3600 OR per_subject NOT BETWEEN 1 AND 10 OR global_max NOT BETWEEN 1 AND 100 THEN RETURN false; END IF;
 b:=floor(extract(epoch FROM clock_timestamp())/window_seconds);
 -- Global gate also bounds storage from rotating clients. Admission is atomic.
 INSERT INTO cluster_o2_admin.login_budget AS x VALUES(b,'global',1)
 ON CONFLICT(bucket,subject) DO UPDATE SET attempts=x.attempts+1 WHERE x.attempts<global_max RETURNING attempts INTO n;
 IF n IS NULL THEN RETURN false; END IF;
 n:=NULL;
 INSERT INTO cluster_o2_admin.login_budget AS x VALUES(b,subject_hash,1)
 ON CONFLICT(bucket,subject) DO UPDATE SET attempts=x.attempts+1 WHERE x.attempts<per_subject RETURNING attempts INTO n;
 DELETE FROM cluster_o2_admin.login_budget WHERE bucket<b-1;
 RETURN n IS NOT NULL;
END $$;
CREATE OR REPLACE FUNCTION cluster_o2_admin.issue(h text,life integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF h !~ '^[0-9a-f]{64}$' OR life NOT BETWEEN 60 AND 3600 THEN RETURN false; END IF;
 DELETE FROM cluster_o2_admin.sessions WHERE expires_at<=now();
 INSERT INTO cluster_o2_admin.sessions VALUES(h,now()+make_interval(secs=>life));
 RETURN true;
END $$;
CREATE OR REPLACE FUNCTION cluster_o2_admin.valid(h text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM cluster_o2_admin.sessions WHERE digest=h AND expires_at>now())
$$;
CREATE OR REPLACE FUNCTION cluster_o2_admin.revoke(h text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM cluster_o2_admin.sessions WHERE digest=h
$$;

-- Reuse the existing dictionary rather than a second event store. No occurrence aggregation/drop.
CREATE OR REPLACE FUNCTION cluster_o2_log.append_system_events(items jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE raw jsonb; payload jsonb; extra jsonb; k bigint;
 keys text[]:=ARRAY['event_id','timestamp_utc','actor_id','chain_run_id','trace_id','span_id','parent_span_id','execution_id','operation_id','session_id','duration_ms'];
BEGIN
 IF jsonb_typeof(items)<>'array' OR jsonb_array_length(items)>250 THEN RAISE EXCEPTION 'Invalid event batch'; END IF;
 FOR raw IN SELECT value FROM jsonb_array_elements(items) LOOP
   IF NOT (raw @> '{"schema_version":1,"project_id":"cluster-new-o2"}'::jsonb)
      OR NOT (raw ?& ARRAY['event_id','timestamp_utc','actor_id','event_type','category','message','status','attributes'])
      THEN RAISE EXCEPTION 'Invalid system event'; END IF;
   payload:=raw-keys;
   SELECT coalesce(jsonb_object_agg(key,value),'{}'::jsonb) INTO extra FROM jsonb_each(raw)
     WHERE key=ANY(keys) AND key NOT IN ('event_id','timestamp_utc','actor_id');
   INSERT INTO cluster_o2_log.bodies(body) VALUES(payload) ON CONFLICT(body) DO NOTHING;
   SELECT body_id INTO k FROM cluster_o2_log.bodies WHERE body=payload;
   INSERT INTO cluster_o2_log.occurrences(event_id,occurred_at,actor_id,body_id,extra)
     VALUES((raw->>'event_id')::uuid,(raw->>'timestamp_utc')::timestamptz,(raw->>'actor_id')::uuid,k,extra);
 END LOOP;
END $$;
-- Unified logical records; only definer functions can read them.
CREATE OR REPLACE VIEW cluster_o2_admin.records AS
 SELECT e.envelope,e.occurred_at,e.event_id,coalesce(e.received_at,e.occurred_at) AS received,e.envelope->>'chain_run_id' AS chain_key
 FROM cluster_o2_log.events e
 UNION ALL
 SELECT b.body||o.extra||jsonb_build_object('event_id',o.event_id,'timestamp_utc',o.occurred_at,'actor_id',o.actor_id),
 o.occurred_at,o.event_id,coalesce(o.received_at,o.occurred_at),o.extra->>'chain_run_id'
 FROM cluster_o2_log.occurrences o JOIN cluster_o2_log.bodies b USING(body_id);

-- Same search registry as shared Log UI. Literal substring, no SQL interpolation or regex.
CREATE OR REPLACE FUNCTION cluster_o2_admin.matches(e jsonb,t timestamptz,f jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN f ? 'hour' THEN extract(hour FROM t AT TIME ZONE 'Asia/Taipei')=(f->>'hour')::integer
 ELSE strpos(lower(coalesce(CASE f->>'type'
  WHEN 'Type' THEN concat_ws('|',CASE WHEN e->>'severity'='ERROR' OR nullif(e->>'error_code','') IS NOT NULL OR e->>'status' IN ('ERROR','UNKNOWN_OUTCOME','DENIED','REJECTED') THEN 'ERROR Log' END,CASE WHEN e->>'category'='HTTP' THEN 'HTTP Log' END)
  WHEN 'ALL' THEN e::text
  WHEN 'HTTP' THEN CASE WHEN e->>'category'='HTTP' THEN concat_ws(' ',e#>>'{attributes,method}',e#>>'{attributes,status_code}',e#>>'{attributes,route}') END
  WHEN 'TIME' THEN to_char(t AT TIME ZONE 'Asia/Taipei','YYYY-MM-DD"T"HH24:MI:SS')
  WHEN 'USER ID' THEN e->>'actor_id' WHEN 'Category' THEN e->>'category'
  WHEN 'Plugin' THEN e->>'plugin_id' WHEN 'Task' THEN e->>'task_id'
  WHEN 'Error Code' THEN e->>'error_code' WHEN 'Chain Run ID' THEN e->>'chain_run_id'
  WHEN 'Severity' THEN e->>'severity' WHEN 'Trace ID' THEN e->>'trace_id' WHEN 'Operation ID' THEN e->>'operation_id'
 END,'')),lower(f->>'q'))>0 END
$$;
CREATE OR REPLACE FUNCTION cluster_o2_admin.matches_set(e jsonb,t timestamptz,fs jsonb,all_mode boolean)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(CASE WHEN all_mode THEN bool_and(cluster_o2_admin.matches(e,t,f)) ELSE bool_or(cluster_o2_admin.matches(e,t,f)) END,true)
 FROM jsonb_array_elements(fs) f
$$;
-- Index-backed per-source cursors: join/decode at most 2*n candidates per call.
CREATE OR REPLACE FUNCTION cluster_o2_admin.scan_candidates(
 before_at timestamptz,before_id uuid,after_at timestamptz,after_id uuid,since_at timestamptz,n integer,exact_chain text,reverse_order boolean)
RETURNS TABLE(envelope jsonb,occurred_at timestamptz,event_id uuid,received timestamptz)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF reverse_order THEN
 RETURN QUERY WITH raw_rows AS MATERIALIZED (
  SELECT e.envelope,e.occurred_at,e.event_id,coalesce(e.received_at,e.occurred_at) AS received
  FROM cluster_o2_log.events e
  WHERE (before_at IS NULL OR (coalesce(e.received_at,e.occurred_at),e.event_id)<(before_at,before_id))
   AND (after_at IS NULL OR (coalesce(e.received_at,e.occurred_at),e.event_id)>(after_at,after_id))
   AND (since_at IS NULL OR coalesce(e.received_at,e.occurred_at)>=since_at)
   AND (exact_chain IS NULL OR e.envelope->>'chain_run_id'=exact_chain)
  ORDER BY coalesce(e.received_at,e.occurred_at) ASC,e.event_id ASC LIMIT n
 ), compact_rows AS MATERIALIZED (
  SELECT o.*,coalesce(o.received_at,o.occurred_at) AS received
  FROM cluster_o2_log.occurrences o
  WHERE (before_at IS NULL OR (coalesce(o.received_at,o.occurred_at),o.event_id)<(before_at,before_id))
   AND (after_at IS NULL OR (coalesce(o.received_at,o.occurred_at),o.event_id)>(after_at,after_id))
   AND (since_at IS NULL OR coalesce(o.received_at,o.occurred_at)>=since_at)
   AND (exact_chain IS NULL OR o.extra->>'chain_run_id'=exact_chain)
  ORDER BY coalesce(o.received_at,o.occurred_at) ASC,o.event_id ASC LIMIT n
 ), combined AS (
  SELECT r.envelope,r.occurred_at,r.event_id,r.received FROM raw_rows r
  UNION ALL
  SELECT b.body||o.extra||jsonb_build_object('event_id',o.event_id,'timestamp_utc',o.occurred_at,'actor_id',o.actor_id),
   o.occurred_at,o.event_id,o.received FROM compact_rows o JOIN cluster_o2_log.bodies b USING(body_id)
 ) SELECT c.envelope,c.occurred_at,c.event_id,c.received FROM combined c
 ORDER BY c.received ASC,c.event_id ASC LIMIT n;
 ELSE
 RETURN QUERY WITH raw_rows AS MATERIALIZED (
  SELECT e.envelope,e.occurred_at,e.event_id,coalesce(e.received_at,e.occurred_at) AS received
  FROM cluster_o2_log.events e
  WHERE (before_at IS NULL OR (coalesce(e.received_at,e.occurred_at),e.event_id)<(before_at,before_id))
   AND (after_at IS NULL OR (coalesce(e.received_at,e.occurred_at),e.event_id)>(after_at,after_id))
   AND (since_at IS NULL OR coalesce(e.received_at,e.occurred_at)>=since_at)
   AND (exact_chain IS NULL OR e.envelope->>'chain_run_id'=exact_chain)
  ORDER BY coalesce(e.received_at,e.occurred_at) DESC,e.event_id DESC LIMIT n
 ), compact_rows AS MATERIALIZED (
  SELECT o.*,coalesce(o.received_at,o.occurred_at) AS received
  FROM cluster_o2_log.occurrences o
  WHERE (before_at IS NULL OR (coalesce(o.received_at,o.occurred_at),o.event_id)<(before_at,before_id))
   AND (after_at IS NULL OR (coalesce(o.received_at,o.occurred_at),o.event_id)>(after_at,after_id))
   AND (since_at IS NULL OR coalesce(o.received_at,o.occurred_at)>=since_at)
   AND (exact_chain IS NULL OR o.extra->>'chain_run_id'=exact_chain)
  ORDER BY coalesce(o.received_at,o.occurred_at) DESC,o.event_id DESC LIMIT n
 ), combined AS (
  SELECT r.envelope,r.occurred_at,r.event_id,r.received FROM raw_rows r
  UNION ALL
  SELECT b.body||o.extra||jsonb_build_object('event_id',o.event_id,'timestamp_utc',o.occurred_at,'actor_id',o.actor_id),
   o.occurred_at,o.event_id,o.received FROM compact_rows o JOIN cluster_o2_log.bodies b USING(body_id)
 ) SELECT c.envelope,c.occurred_at,c.event_id,c.received FROM combined c
 ORDER BY c.received DESC,c.event_id DESC LIMIT n;
 END IF;
END $$;
CREATE OR REPLACE FUNCTION cluster_o2_admin.page(h text,fs jsonb,all_mode boolean,
 before_at timestamptz,before_id uuid,after_at timestamptz,after_id uuid,max_rows integer,max_scan integer,exact_chain text DEFAULT NULL,reverse_order boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb; scan_size integer;
BEGIN
 IF NOT cluster_o2_admin.valid(h) THEN RAISE EXCEPTION 'ADMIN_AUTH_REQUIRED' USING ERRCODE='28000'; END IF;
 IF jsonb_typeof(fs)<>'array' OR jsonb_array_length(fs)>16 OR max_rows NOT BETWEEN 1 AND 101 OR max_scan NOT BETWEEN 101 AND 5000 THEN RAISE EXCEPTION 'Invalid query'; END IF;
 scan_size:=CASE WHEN jsonb_array_length(fs)=0 THEN max_rows ELSE max_scan END;
 IF reverse_order THEN
 WITH scanned AS MATERIALIZED (
   SELECT r.* FROM cluster_o2_admin.scan_candidates(before_at,before_id,after_at,after_id,NULL,scan_size+1,exact_chain,reverse_order) r
 ), bounded AS MATERIALIZED (
   SELECT * FROM scanned ORDER BY received ASC,event_id ASC LIMIT scan_size
 ), matched AS (
   SELECT * FROM bounded r WHERE jsonb_array_length(fs)=0 OR cluster_o2_admin.matches_set(r.envelope,r.occurred_at,fs,all_mode)
   ORDER BY received ASC,event_id ASC LIMIT max_rows
 )
 SELECT jsonb_build_object('rows',coalesce((SELECT jsonb_agg(jsonb_build_object('envelope',envelope,'received',received::text,'event_id',event_id) ORDER BY received ASC,event_id ASC) FROM matched),'[]'::jsonb),
 'scanMore',(SELECT count(*)>scan_size FROM scanned),
 'scanHead',(SELECT jsonb_build_object('at',received::text,'id',event_id) FROM bounded ORDER BY received ASC,event_id ASC LIMIT 1),
 'scanTail',(SELECT jsonb_build_object('at',received::text,'id',event_id) FROM bounded ORDER BY received DESC,event_id DESC LIMIT 1))
 INTO result;
 ELSE
 WITH scanned AS MATERIALIZED (
   SELECT r.* FROM cluster_o2_admin.scan_candidates(before_at,before_id,after_at,after_id,NULL,scan_size+1,exact_chain,reverse_order) r
 ), bounded AS MATERIALIZED (
   SELECT * FROM scanned ORDER BY received DESC,event_id DESC LIMIT scan_size
 ), matched AS (
   SELECT * FROM bounded r WHERE jsonb_array_length(fs)=0 OR cluster_o2_admin.matches_set(r.envelope,r.occurred_at,fs,all_mode)
   ORDER BY received DESC,event_id DESC LIMIT max_rows
 )
 SELECT jsonb_build_object('rows',coalesce((SELECT jsonb_agg(jsonb_build_object('envelope',envelope,'received',received::text,'event_id',event_id) ORDER BY received DESC,event_id DESC) FROM matched),'[]'::jsonb),
 'scanMore',(SELECT count(*)>scan_size FROM scanned),
 'scanHead',(SELECT jsonb_build_object('at',received::text,'id',event_id) FROM bounded ORDER BY received DESC,event_id DESC LIMIT 1),
 'scanTail',(SELECT jsonb_build_object('at',received::text,'id',event_id) FROM bounded ORDER BY received ASC,event_id ASC LIMIT 1))
 INTO result;
 END IF;
 RETURN result;
END $$;
-- Statistics deliberately cover a bounded recent arrival window, independently of global search.
CREATE OR REPLACE FUNCTION cluster_o2_admin.summary(h text,fs jsonb,all_mode boolean,marks jsonb,window_hours integer,max_scan integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF NOT cluster_o2_admin.valid(h) THEN RAISE EXCEPTION 'ADMIN_AUTH_REQUIRED' USING ERRCODE='28000'; END IF;
 IF window_hours NOT BETWEEN 1 AND 168 OR max_scan NOT BETWEEN 1 AND 20000 OR jsonb_array_length(fs)>16 OR jsonb_array_length(marks)>16 THEN RAISE EXCEPTION 'Invalid query'; END IF;
 WITH recent AS MATERIALIZED (
   SELECT * FROM cluster_o2_admin.scan_candidates(NULL,NULL,NULL,NULL,now()-make_interval(hours=>window_hours),max_scan+1,NULL,false)
 ), chosen AS MATERIALIZED (
   SELECT * FROM recent ORDER BY received DESC,event_id DESC LIMIT max_scan
 ), matched AS MATERIALIZED (
   SELECT * FROM chosen r WHERE cluster_o2_admin.matches_set(r.envelope,r.occurred_at,fs,all_mode)
 ), bins AS (
  SELECT extract(hour FROM occurred_at AT TIME ZONE 'Asia/Taipei')::integer AS hour,
   coalesce((SELECT (ordinality-1)::text FROM jsonb_array_elements(marks) WITH ORDINALITY m(f,ordinality) WHERE cluster_o2_admin.matches(r.envelope,r.occurred_at,m.f) ORDER BY ordinality LIMIT 1),'other') AS label,
   count(*) AS n FROM matched r GROUP BY 1,2
 )
 SELECT jsonb_build_object('total',count(*),'http',count(*) FILTER(WHERE envelope->>'category'='HTTP'),
 'errors',count(*) FILTER(WHERE envelope->>'severity'='ERROR'),'runs',count(DISTINCT nullif(envelope->>'chain_run_id','')),
 'truncated',(SELECT count(*)>max_scan FROM recent),'bins',coalesce((SELECT jsonb_agg(to_jsonb(bins)) FROM bins),'[]'::jsonb))
 INTO result FROM matched;
 RETURN result;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA cluster_o2_admin FROM PUBLIC,cluster_o2_google_worker;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cluster_o2_admin FROM PUBLIC;
REVOKE ALL ON FUNCTION cluster_o2_log.append_system_events(jsonb) FROM PUBLIC;
GRANT USAGE ON SCHEMA cluster_o2_admin TO cluster_o2_google_worker;
GRANT EXECUTE ON FUNCTION cluster_o2_admin.admit(text,integer,integer,integer),cluster_o2_admin.issue(text,integer),
 cluster_o2_admin.valid(text),cluster_o2_admin.revoke(text),
 cluster_o2_admin.page(text,jsonb,boolean,timestamptz,uuid,timestamptz,uuid,integer,integer,text,boolean),
 cluster_o2_admin.summary(text,jsonb,boolean,jsonb,integer,integer),
 cluster_o2_log.append_system_events(jsonb) TO cluster_o2_google_worker;
COMMIT;
