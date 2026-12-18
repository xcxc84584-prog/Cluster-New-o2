-- Apply as schema owner after 003_management.sql. No existing rows are deleted.
BEGIN;
ALTER TABLE cluster_o2_visitor.slots ADD COLUMN IF NOT EXISTS device_digest text;
ALTER TABLE cluster_o2_visitor.slots ALTER COLUMN digest DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS o2_visitor_device_unique ON cluster_o2_visitor.slots(device_digest);

-- A device credential is separate from the current revocable Session.
CREATE OR REPLACE FUNCTION cluster_o2_visitor.allocate_device(g uuid,h text,d text,life integer)
RETURNS TABLE(id uuid,name text,kind text,visitor_id bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE slot cluster_o2_visitor.slots%ROWTYPE;
BEGIN
  IF life IS DISTINCT FROM 604800 OR h IS NULL OR h !~ '^[0-9a-f]{64}$'
    OR (d IS NOT NULL AND d !~ '^[0-9a-f]{64}$') THEN
    RAISE EXCEPTION 'Invalid visitor credentials';
  END IF;
  PERFORM pg_advisory_xact_lock(842291,1);
  SELECT * INTO slot FROM cluster_o2_visitor.slots s
    WHERE s.device_digest=d AND s.expires_at>now() FOR UPDATE;
  IF FOUND THEN
    UPDATE cluster_o2_visitor.slots s SET digest=h,expires_at=now()+make_interval(secs=>life)
      WHERE s.visitor_id=slot.visitor_id;
    PERFORM cluster_o2_log.append_lifecycle(slot.generation,'VISITOR_SIGN_IN');
    RETURN QUERY SELECT slot.generation,'visitor('||slot.visitor_id||')','visitor'::text,slot.visitor_id;
    RETURN;
  END IF;
  -- Expired credentials cannot recover a previous generation.
  UPDATE cluster_o2_visitor.slots s SET device_digest=NULL
    WHERE s.device_digest=d AND s.expires_at<=now();
  SELECT * INTO slot FROM cluster_o2_visitor.slots s
    WHERE s.expires_at<=now() ORDER BY s.visitor_id LIMIT 1 FOR UPDATE;
  IF FOUND THEN
    PERFORM cluster_o2_log.append_lifecycle(slot.generation,'VISITOR_ID_RELEASED');
    UPDATE cluster_o2_visitor.slots s SET generation=g,digest=h,device_digest=d,
      expires_at=now()+make_interval(secs=>life) WHERE s.visitor_id=slot.visitor_id;
  ELSE
    INSERT INTO cluster_o2_visitor.slots(generation,digest,device_digest,expires_at)
      VALUES(g,h,d,now()+make_interval(secs=>life)) RETURNING * INTO slot;
  END IF;
  PERFORM cluster_o2_log.append_lifecycle(g,'VISITOR_SIGN_IN');
  RETURN QUERY SELECT g,'visitor('||slot.visitor_id||')','visitor'::text,slot.visitor_id;
END $$;

-- Keep the existing Worker-compatible API safe during migration/rollback.
CREATE OR REPLACE FUNCTION cluster_o2_visitor.allocate(g uuid,h text,life integer)
RETURNS TABLE(id uuid,name text,kind text,visitor_id bigint)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT * FROM cluster_o2_visitor.allocate_device(g,h,NULL::text,life)
$$;

-- Adopt a currently authenticated legacy session without trusting a numeric ID.
CREATE OR REPLACE FUNCTION cluster_o2_visitor.bind_device(h text,d text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF d IS NULL OR d !~ '^[0-9a-f]{64}$' THEN RETURN false; END IF;
  -- Fast path for normal renewals (no data write or allocation lock).
  IF EXISTS (SELECT 1 FROM cluster_o2_visitor.slots s
    WHERE s.digest=h AND s.device_digest=d AND s.expires_at>now()) THEN RETURN true; END IF;
  PERFORM pg_advisory_xact_lock(842291,1);
  UPDATE cluster_o2_visitor.slots s SET device_digest=d
    WHERE s.digest=h AND s.expires_at>now()
      AND NOT EXISTS (SELECT 1 FROM cluster_o2_visitor.slots x WHERE x.device_digest=d AND x.visitor_id<>s.visitor_id);
  RETURN FOUND;
END $$;

CREATE OR REPLACE FUNCTION cluster_o2_visitor.logout(h text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE g uuid;
BEGIN
  UPDATE cluster_o2_visitor.slots SET digest=NULL,
    expires_at=CASE WHEN device_digest IS NULL THEN now() ELSE now()+interval '7 days' END
    WHERE digest=h AND expires_at>now() RETURNING generation INTO g;
  IF FOUND THEN PERFORM cluster_o2_log.append_lifecycle(g,'VISITOR_SIGN_OUT'); END IF;
END $$;

REVOKE ALL ON FUNCTION cluster_o2_visitor.allocate_device(uuid,text,text,integer),
  cluster_o2_visitor.bind_device(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cluster_o2_visitor.allocate_device(uuid,text,text,integer),
  cluster_o2_visitor.bind_device(text,text) TO cluster_o2_google_worker;
COMMIT;
