-- Dedicated Cluster New-o2 database. Does not migrate or read any passwords.
BEGIN;
CREATE SCHEMA IF NOT EXISTS cluster_o2_google;
REVOKE ALL ON SCHEMA cluster_o2_google FROM PUBLIC;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cluster_o2_google_worker') THEN
   CREATE ROLE cluster_o2_google_worker NOLOGIN;
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS cluster_o2_google.accounts (
  id uuid PRIMARY KEY,
  google_sub text UNIQUE NOT NULL CHECK (length(google_sub) BETWEEN 1 AND 255),
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cluster_o2_google.sessions (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  account_id uuid NOT NULL REFERENCES cluster_o2_google.accounts(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS o2_google_session_expiry ON cluster_o2_google.sessions(expires_at);
CREATE TABLE IF NOT EXISTS cluster_o2_google.metadata (version integer PRIMARY KEY);
INSERT INTO cluster_o2_google.metadata VALUES (1) ON CONFLICT DO NOTHING;
REVOKE ALL ON ALL TABLES IN SCHEMA cluster_o2_google FROM PUBLIC;
GRANT USAGE ON SCHEMA cluster_o2_google TO cluster_o2_google_worker;
GRANT SELECT,INSERT ON cluster_o2_google.accounts TO cluster_o2_google_worker;
GRANT UPDATE (display_name) ON cluster_o2_google.accounts TO cluster_o2_google_worker;
GRANT SELECT,INSERT,DELETE ON cluster_o2_google.sessions TO cluster_o2_google_worker;
GRANT SELECT ON cluster_o2_google.metadata TO cluster_o2_google_worker;
COMMIT;
