-- V5: account-bound OAuth authorization codes and rotating refresh credentials.
BEGIN;
CREATE TABLE IF NOT EXISTS cluster_o2_agent.oauth_clients(
 id uuid PRIMARY KEY, name text NOT NULL, redirect_uris text[] NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cluster_o2_agent.oauth_codes(
 digest text PRIMARY KEY, client_id uuid NOT NULL REFERENCES cluster_o2_agent.oauth_clients(id),
 redirect_uri text NOT NULL, challenge text NOT NULL, owner_digest text NOT NULL,
 actor_id uuid NOT NULL, channel uuid NOT NULL, expires_at timestamptz NOT NULL
);
ALTER TABLE cluster_o2_agent.sessions ADD COLUMN IF NOT EXISTS oauth_client uuid REFERENCES cluster_o2_agent.oauth_clients(id);
ALTER TABLE cluster_o2_agent.sessions ADD COLUMN IF NOT EXISTS refresh_digest text UNIQUE;
ALTER TABLE cluster_o2_agent.sessions ADD COLUMN IF NOT EXISTS refresh_expires_at timestamptz;
CREATE TABLE IF NOT EXISTS cluster_o2_agent.settings(
 actor_id uuid PRIMARY KEY, session_minutes int NOT NULL DEFAULT 60 CHECK(session_minutes BETWEEN 5 AND 1440),
 task_seconds int NOT NULL DEFAULT 360 CHECK(task_seconds BETWEEN 30 AND 1800),
 json_mib int NOT NULL DEFAULT 8 CHECK(json_mib BETWEEN 1 AND 8)
);
REVOKE ALL ON cluster_o2_agent.oauth_clients,cluster_o2_agent.oauth_codes,cluster_o2_agent.settings FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE,DELETE ON cluster_o2_agent.oauth_clients,cluster_o2_agent.oauth_codes,cluster_o2_agent.settings TO cluster_o2_google_worker;
COMMIT;
