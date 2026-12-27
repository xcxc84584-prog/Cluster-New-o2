-- Durable, owner-managed LPS relay command authority. No legacy browser
-- registration is automatically promoted. Apply before deploying the Worker.
BEGIN;
CREATE TABLE IF NOT EXISTS cluster_o2_lps.command_authorities(
 actor_id uuid NOT NULL,
 device_id uuid NOT NULL REFERENCES cluster_o2_lps.devices(id) ON DELETE CASCADE,
 command_id text NOT NULL,
 generation uuid NOT NULL,
 revision integer NOT NULL CHECK(revision>=1),
 permission text NOT NULL CHECK(permission IN ('AUTO','QUERY','DENY')),
 definition_cipher text NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(actor_id,device_id,command_id)
);
REVOKE ALL ON cluster_o2_lps.command_authorities FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE,DELETE ON cluster_o2_lps.command_authorities TO cluster_o2_google_worker;
CREATE TABLE IF NOT EXISTS cluster_o2_lps.command_approvals(
 actor_id uuid NOT NULL,
 device_id uuid NOT NULL REFERENCES cluster_o2_lps.devices(id) ON DELETE CASCADE,
 operation_id text NOT NULL,
 command_id text NOT NULL,
 generation uuid NOT NULL,
 plan_hash text NOT NULL,
 expires_at timestamptz NOT NULL,
 PRIMARY KEY(actor_id,device_id,operation_id)
);
CREATE INDEX IF NOT EXISTS lps_command_approvals_expiry_idx ON cluster_o2_lps.command_approvals(expires_at);
REVOKE ALL ON cluster_o2_lps.command_approvals FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE,DELETE ON cluster_o2_lps.command_approvals TO cluster_o2_google_worker;
COMMIT;
