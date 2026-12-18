-- Additive to 001_google.sql. Writes only to the dedicated Cluster New-o2 DB.
BEGIN;
CREATE SCHEMA IF NOT EXISTS cluster_o2_log;
REVOKE ALL ON SCHEMA cluster_o2_log FROM PUBLIC;
CREATE TABLE IF NOT EXISTS cluster_o2_log.auth_runs (
  chain_run_id uuid PRIMARY KEY,
  committed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cluster_o2_log.events (
  event_id uuid PRIMARY KEY,
  occurred_at timestamptz NOT NULL,
  envelope jsonb NOT NULL CHECK (
    jsonb_typeof(envelope)='object' AND envelope @> '{"schema_version":1}'::jsonb
    AND envelope ?& ARRAY['event_id','timestamp_utc','severity','category','project_id',
      'plugin_id','task_id','event_type','chain_id','chain_run_id','trace_id','span_id',
      'status','message','attributes']
    AND COALESCE(envelope->>'event_id'=event_id::text,false)
  )
);
CREATE INDEX IF NOT EXISTS o2_log_time ON cluster_o2_log.events(occurred_at DESC,event_id);
CREATE INDEX IF NOT EXISTS o2_log_chain ON cluster_o2_log.events((envelope->>'chain_run_id'),occurred_at,event_id);
CREATE INDEX IF NOT EXISTS o2_log_filter ON cluster_o2_log.events((envelope->>'category'),(envelope->>'plugin_id'),occurred_at DESC);
REVOKE ALL ON ALL TABLES IN SCHEMA cluster_o2_log FROM PUBLIC;
GRANT USAGE ON SCHEMA cluster_o2_log TO cluster_o2_google_worker;
GRANT INSERT ON cluster_o2_log.auth_runs,cluster_o2_log.events TO cluster_o2_google_worker;
-- RETURNING chain_run_id is needed for the atomic deduplication gate only.
GRANT SELECT (chain_run_id) ON cluster_o2_log.auth_runs TO cluster_o2_google_worker;
COMMIT;
