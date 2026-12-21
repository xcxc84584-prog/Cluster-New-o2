-- Internal-only storage, no public or Worker privileges. Apply after 016.
BEGIN;
CREATE TABLE IF NOT EXISTS cluster_o2_collab_runtime.runtime_domain (
 actor_id uuid NOT NULL, domain text NOT NULL CHECK(domain IN ('resources','ledger')),
 scope text NOT NULL, revision integer NOT NULL CHECK(revision>=0),
 state jsonb NOT NULL CHECK(jsonb_typeof(state)='object' AND octet_length(state::text)<=4194304),
 PRIMARY KEY(actor_id,domain,scope),
 CHECK((state->>'revision'=revision::text) IS TRUE)
);
CREATE TABLE IF NOT EXISTS cluster_o2_collab_runtime.content_chunk (
 actor_id uuid NOT NULL, hash text NOT NULL CHECK(hash ~ '^[0-9a-f]{64}$'),
 bytes bytea NOT NULL CHECK(octet_length(bytes)<=1048576),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(actor_id,hash)
);
CREATE TABLE IF NOT EXISTS cluster_o2_collab_runtime.content_manifest (
 actor_id uuid NOT NULL, snapshot_id uuid NOT NULL, manifest jsonb NOT NULL,
 PRIMARY KEY(actor_id,snapshot_id),
 CHECK(jsonb_typeof(manifest)='object' AND octet_length(manifest::text)<=131072)
);
CREATE TABLE IF NOT EXISTS cluster_o2_collab_runtime.content_reference (
 actor_id uuid NOT NULL, snapshot_id uuid NOT NULL, hash text NOT NULL,
 PRIMARY KEY(actor_id,snapshot_id,hash),
 FOREIGN KEY(actor_id,snapshot_id) REFERENCES cluster_o2_collab_runtime.content_manifest(actor_id,snapshot_id) ON DELETE CASCADE,
 FOREIGN KEY(actor_id,hash) REFERENCES cluster_o2_collab_runtime.content_chunk(actor_id,hash)
);
CREATE TABLE IF NOT EXISTS cluster_o2_collab_runtime.merge_journal (
 actor_id uuid NOT NULL, operation_id uuid NOT NULL,
 fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
 status text NOT NULL CHECK(status IN ('PENDING','FAILED','UNKNOWN_OUTCOME','COMMITTED')),
 PRIMARY KEY(actor_id,operation_id)
);
REVOKE ALL ON cluster_o2_collab_runtime.runtime_domain,cluster_o2_collab_runtime.content_chunk,cluster_o2_collab_runtime.merge_journal,cluster_o2_collab_runtime.content_manifest,cluster_o2_collab_runtime.content_reference FROM PUBLIC;
COMMIT;
