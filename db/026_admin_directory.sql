BEGIN;
-- Directory exposes only public display identity, never OAuth subjects or digests.
CREATE OR REPLACE FUNCTION cluster_o2_admin.account_directory(p_hash text,p_after uuid,p_count integer)
RETURNS TABLE(id uuid,name text,kind text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT cluster_o2_admin.valid(p_hash) THEN RAISE EXCEPTION 'ADMIN_AUTH_REQUIRED' USING ERRCODE='28000'; END IF;
 RETURN QUERY SELECT d.id,d.name,d.kind FROM (
  SELECT a.id,a.display_name AS name,'user'::text AS kind FROM cluster_o2_google.accounts a
  UNION ALL SELECT s.generation,'visitor('||s.visitor_id||')','visitor'::text
   FROM cluster_o2_visitor.slots s WHERE s.expires_at>now()
 ) d WHERE p_after IS NULL OR d.id>p_after ORDER BY d.id LIMIT greatest(1,least(p_count,2001));
END $$;
REVOKE ALL ON FUNCTION cluster_o2_admin.account_directory(text,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cluster_o2_admin.account_directory(text,uuid,integer) TO cluster_o2_google_worker;
COMMIT;
