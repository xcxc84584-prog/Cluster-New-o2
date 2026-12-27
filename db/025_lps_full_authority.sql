-- Explicit owner permission for existing paired LPS execution devices.
-- The generation fences full-authority tasks at admission and daemon claim.
BEGIN;
CREATE TABLE IF NOT EXISTS cluster_o2_lps.full_authorities(
 actor_id uuid PRIMARY KEY,
 generation uuid NOT NULL,
 device_ids uuid[] NOT NULL DEFAULT '{}',
 updated_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON cluster_o2_lps.full_authorities FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE,DELETE ON cluster_o2_lps.full_authorities TO cluster_o2_google_worker;
COMMIT;
