-- V10 additive migration. Apply before deploying the V10 worker.
BEGIN;
ALTER TABLE cluster_o2_agent.sessions ADD COLUMN IF NOT EXISTS device_id uuid;
ALTER TABLE cluster_o2_agent.sessions ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;
ALTER TABLE cluster_o2_agent.oauth_codes ADD COLUMN IF NOT EXISTS device_id uuid;
CREATE INDEX IF NOT EXISTS agent_device_lookup ON cluster_o2_agent.sessions(actor_id,device_id);
CREATE INDEX IF NOT EXISTS agent_code_device_lookup ON cluster_o2_agent.oauth_codes(actor_id,device_id);
-- Lock session rows before inspecting tasks. Claim locks the same row, so
-- either claim wins (revoke fails without changes), or revoke wins.
-- The actor lock also serializes consent/code exchange and account reset.
CREATE OR REPLACE FUNCTION cluster_o2_agent.revoke_device(o text,a uuid,d uuid,known uuid[],target uuid,reset boolean)
RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE ids uuid[];
BEGIN
 IF NOT cluster_o2_agent.owner_active(o,a) THEN RETURN 'AUTH_REQUIRED'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text, 71410));
 SELECT coalesce(array_agg(id),ARRAY[]::uuid[]) INTO ids FROM (
  SELECT s.id FROM cluster_o2_agent.sessions s
  WHERE s.actor_id=a AND (reset OR s.device_id=d OR (s.device_id IS NULL AND s.owner_digest=o AND s.channel=ANY(known)))
  AND (target IS NULL OR s.id=target)
  ORDER BY s.id FOR UPDATE
 ) locked;
 IF target IS NOT NULL AND NOT target=ANY(ids) THEN RETURN 'AGENT_NOT_FOUND'; END IF;
 IF EXISTS (SELECT 1 FROM cluster_o2_agent.tasks WHERE session_id=ANY(ids) AND state='CLAIMED' AND expires_at>now()) THEN RETURN 'TASK_ALREADY_CLAIMED'; END IF;
 DELETE FROM cluster_o2_agent.oauth_codes c WHERE c.actor_id=a AND
 (reset OR c.device_id=d OR (c.device_id IS NULL AND c.owner_digest=o AND c.channel=ANY(known)))
 AND (target IS NULL OR EXISTS(SELECT 1 FROM cluster_o2_agent.sessions s WHERE s.id=target AND s.channel=c.channel AND s.owner_digest=c.owner_digest));
 DELETE FROM cluster_o2_agent.sessions WHERE id=ANY(ids);
 IF reset THEN DELETE FROM cluster_o2_agent.settings WHERE actor_id=a; END IF;
 RETURN 'OK';
END $$;
-- Use these wrappers so authorization code issuance/exchange and reset have
-- a fresh statement snapshot under the same actor lock.
CREATE OR REPLACE FUNCTION cluster_o2_agent.issue_device_code(h text,c uuid,u text,ch text,o text,a uuid,channel_id uuid,d uuid)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text,71410));
 IF NOT cluster_o2_agent.owner_active(o,a) THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
 INSERT INTO cluster_o2_agent.oauth_codes(digest,client_id,redirect_uri,challenge,owner_digest,actor_id,channel,device_id,expires_at)
 VALUES(h,c,u,ch,o,a,channel_id,d,now()+interval '2 minutes');
END $$;
CREATE OR REPLACE FUNCTION cluster_o2_agent.exchange_device_code(h text,cid uuid,u text,ch text,sid uuid,access_hash text,refresh_hash text)
RETURNS TABLE(seconds int) LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE a uuid;
BEGIN
 SELECT actor_id INTO a FROM cluster_o2_agent.oauth_codes WHERE digest=h;
 IF a IS NULL THEN RETURN; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text,71410));
 RETURN QUERY WITH c AS (
  DELETE FROM cluster_o2_agent.oauth_codes WHERE digest=h AND client_id=cid AND redirect_uri=u AND challenge=ch
  AND expires_at>now() AND cluster_o2_agent.owner_active(owner_digest,actor_id) RETURNING *
 ), grant_row AS (
 INSERT INTO cluster_o2_agent.sessions(id,token_digest,owner_digest,actor_id,channel,device_id,expires_at,oauth_client,refresh_digest,refresh_expires_at)
 SELECT sid,access_hash,c.owner_digest,c.actor_id,c.channel,c.device_id,now()+make_interval(mins=>coalesce(p.session_minutes,60)),c.client_id,refresh_hash,now()+interval '30 days'
 FROM c LEFT JOIN cluster_o2_agent.settings p USING(actor_id)
 ON CONFLICT(owner_digest,channel) DO UPDATE SET token_digest=excluded.token_digest,refresh_digest=excluded.refresh_digest,expires_at=excluded.expires_at,refresh_expires_at=excluded.refresh_expires_at,device_id=coalesce(sessions.device_id,excluded.device_id)
 WHERE sessions.oauth_client=excluded.oauth_client AND sessions.actor_id=excluded.actor_id AND (sessions.device_id IS NULL OR sessions.device_id=excluded.device_id OR excluded.device_id IS NULL)
 RETURNING expires_at)
 SELECT floor(extract(epoch FROM expires_at-now()))::int FROM grant_row;
END $$;
REVOKE ALL ON FUNCTION cluster_o2_agent.revoke_device(text,uuid,uuid,uuid[],uuid,boolean),cluster_o2_agent.issue_device_code(text,uuid,text,text,text,uuid,uuid,uuid),cluster_o2_agent.exchange_device_code(text,uuid,text,text,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cluster_o2_agent.revoke_device(text,uuid,uuid,uuid[],uuid,boolean),cluster_o2_agent.issue_device_code(text,uuid,text,text,text,uuid,uuid,uuid),cluster_o2_agent.exchange_device_code(text,uuid,text,text,uuid,text,text) TO cluster_o2_google_worker;
COMMIT;
