-- LPS V1 additive idempotent migration; run as schema owner after 018.
BEGIN;
CREATE SCHEMA IF NOT EXISTS cluster_o2_lps;
REVOKE ALL ON SCHEMA cluster_o2_lps FROM PUBLIC;
GRANT USAGE ON SCHEMA cluster_o2_lps TO cluster_o2_google_worker;

CREATE TABLE IF NOT EXISTS cluster_o2_lps.pairings(
 id uuid PRIMARY KEY,
 actor_id uuid NOT NULL,
 token_digest text UNIQUE NOT NULL,
 name text NOT NULL DEFAULT 'Windows Device',
 local_port integer NOT NULL CHECK(local_port BETWEEN 1024 AND 65535),
 duration_minutes integer NOT NULL CHECK(duration_minutes BETWEEN 1 AND 1440),
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 used_at timestamptz,
 revoked_at timestamptz
);

CREATE TABLE IF NOT EXISTS cluster_o2_lps.devices(
 id uuid PRIMARY KEY,
 actor_id uuid NOT NULL,
 name text NOT NULL DEFAULT 'Windows Device',
 auth_digest text UNIQUE NOT NULL,
 protocol_version text NOT NULL DEFAULT '1.0',
 local_port integer NOT NULL DEFAULT 8765 CHECK(local_port BETWEEN 1024 AND 65535),
 max_sessions integer NOT NULL DEFAULT 8 CHECK(max_sessions BETWEEN 1 AND 16),
 active_sessions integer NOT NULL DEFAULT 0 CHECK(active_sessions >= 0),
 capabilities jsonb NOT NULL DEFAULT '["powershell"]'::jsonb,
 status text NOT NULL CHECK(status IN ('ONLINE','OFFLINE','STOPPED','EXPIRED','UNBOUND')),
 started_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 last_seen_at timestamptz NOT NULL DEFAULT now(),
 revoked_at timestamptz
);

-- Multi-session tasks: intentionally NO unique single-active-task index per device.
CREATE TABLE IF NOT EXISTS cluster_o2_lps.tasks(
 id uuid PRIMARY KEY,
 actor_id uuid NOT NULL,
 device_id uuid NOT NULL REFERENCES cluster_o2_lps.devices(id) ON DELETE CASCADE,
 operation_id text NOT NULL,
 command_id text NOT NULL,
 request_cipher text NOT NULL,
 result_cipher text,
 state text NOT NULL CHECK(state IN ('QUEUED','CLAIMED','RUNNING','STREAMING','COMPLETED','FAILED','CANCELLED','EXPIRED','UNKNOWN_OUTCOME')),
 non_idempotent boolean NOT NULL DEFAULT false,
 session_id text,
 signature_id text,
 exit_code integer,
 error_code text,
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 finished_at timestamptz
);

CREATE INDEX IF NOT EXISTS lps_pairings_actor_idx ON cluster_o2_lps.pairings(actor_id,expires_at);
CREATE INDEX IF NOT EXISTS lps_devices_actor_idx ON cluster_o2_lps.devices(actor_id,status);
CREATE INDEX IF NOT EXISTS lps_tasks_device_state_idx ON cluster_o2_lps.tasks(device_id,state,created_at);
CREATE INDEX IF NOT EXISTS lps_tasks_actor_created_idx ON cluster_o2_lps.tasks(actor_id,created_at DESC);

REVOKE ALL ON ALL TABLES IN SCHEMA cluster_o2_lps FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE,DELETE ON cluster_o2_lps.pairings,cluster_o2_lps.devices,cluster_o2_lps.tasks TO cluster_o2_google_worker;
COMMIT;
