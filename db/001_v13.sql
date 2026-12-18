-- Run explicitly on the dedicated Cluster New-o2 Neon database. Not a local sync migration.
BEGIN;
CREATE SCHEMA IF NOT EXISTS cluster_o2_auth;
REVOKE ALL ON SCHEMA cluster_o2_auth FROM PUBLIC;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='cluster_o2_worker') THEN
    CREATE ROLE cluster_o2_worker NOLOGIN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_extension e JOIN pg_namespace n ON e.extnamespace=n.oid
    WHERE e.extname='pgcrypto' AND n.nspname='public'
  ) THEN
    RAISE EXCEPTION 'The dedicated database must have pgcrypto in public';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS cluster_o2_auth.accounts (
  id uuid PRIMARY KEY,
  login text UNIQUE NOT NULL CHECK (login ~ '^[a-z0-9][a-z0-9_.-]{2,31}$'),
  verifier text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cluster_o2_auth.sessions (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  account_id uuid NOT NULL REFERENCES cluster_o2_auth.accounts(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS v13_session_expiry ON cluster_o2_auth.sessions(expires_at);
CREATE TABLE IF NOT EXISTS cluster_o2_auth.attempts (
  key_hash text NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  window_id bigint NOT NULL,
  attempts int NOT NULL,
  PRIMARY KEY(key_hash,window_id)
);
CREATE INDEX IF NOT EXISTS v13_attempt_expiry ON cluster_o2_auth.attempts(window_id);
CREATE TABLE IF NOT EXISTS cluster_o2_auth.metadata (
  version int PRIMARY KEY,
  fake_verifier text NOT NULL
);

-- One permanent dummy hash does the same work for unknown names and bad passwords.
INSERT INTO cluster_o2_auth.metadata
VALUES (1,public.crypt(encode(public.gen_random_bytes(32),'hex'),public.gen_salt('bf',12)))
ON CONFLICT DO NOTHING;

REVOKE ALL ON ALL TABLES IN SCHEMA cluster_o2_auth FROM PUBLIC;
GRANT USAGE ON SCHEMA cluster_o2_auth TO cluster_o2_worker;
GRANT SELECT,INSERT ON cluster_o2_auth.accounts TO cluster_o2_worker;
GRANT SELECT,INSERT,DELETE ON cluster_o2_auth.sessions TO cluster_o2_worker;
GRANT SELECT,INSERT,UPDATE ON cluster_o2_auth.attempts TO cluster_o2_worker;
GRANT SELECT ON cluster_o2_auth.metadata TO cluster_o2_worker;

-- Operator uses these fixed retention predicates; the Worker cannot remove rate limits.
-- DELETE FROM cluster_o2_auth.attempts WHERE window_id < floor(extract(epoch FROM now())/300)-288;
-- DELETE FROM cluster_o2_auth.sessions WHERE expires_at <= now();
COMMIT;
