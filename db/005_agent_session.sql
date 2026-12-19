-- V4 additive migration; run as schema owner after 004.
BEGIN;
CREATE SCHEMA IF NOT EXISTS cluster_o2_agent;
REVOKE ALL ON SCHEMA cluster_o2_agent FROM PUBLIC;
GRANT USAGE ON SCHEMA cluster_o2_agent TO cluster_o2_google_worker;
CREATE TABLE IF NOT EXISTS cluster_o2_agent.sessions(
 id uuid PRIMARY KEY, token_digest text UNIQUE NOT NULL, owner_digest text NOT NULL,
 actor_id uuid NOT NULL, channel uuid NOT NULL, expires_at timestamptz NOT NULL,
 UNIQUE(owner_digest,channel)
);
CREATE TABLE IF NOT EXISTS cluster_o2_agent.tasks(
 id uuid PRIMARY KEY, session_id uuid NOT NULL REFERENCES cluster_o2_agent.sessions(id) ON DELETE CASCADE,
 request_cipher text NOT NULL, result_cipher text, state text NOT NULL CHECK(state IN ('QUEUED','CLAIMED','DONE')),
 created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_one_active ON cluster_o2_agent.tasks(session_id) WHERE state IN ('QUEUED','CLAIMED');
CREATE OR REPLACE FUNCTION cluster_o2_agent.owner_active(h text,a uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM cluster_o2_google.sessions WHERE digest=h AND account_id=a AND expires_at>now())
 OR EXISTS(SELECT 1 FROM cluster_o2_visitor.slots WHERE digest=h AND generation=a AND expires_at>now())
$$;
REVOKE ALL ON FUNCTION cluster_o2_agent.owner_active(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cluster_o2_agent.owner_active(text,uuid) TO cluster_o2_google_worker;
REVOKE ALL ON ALL TABLES IN SCHEMA cluster_o2_agent FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE,DELETE ON cluster_o2_agent.sessions,cluster_o2_agent.tasks TO cluster_o2_google_worker;
COMMIT;
