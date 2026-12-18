import {neon} from '@neondatabase/serverless';

export function configured(env) {
  if (env.O2_ENABLED !== '1' || !/^[0-9a-f]{64}$/.test(env.O2_PEPPER || '')) return false;
  try {
    const origin = new URL(env.O2_ORIGIN);
    const db = new URL(env.O2_DATABASE_URL);
    return origin.protocol === 'https:' && origin.origin === env.O2_ORIGIN &&
      db.protocol === 'postgresql:' && db.hostname.endsWith('.neon.tech') &&
      !!db.username && !!db.password && !!db.pathname.slice(1);
  } catch {
    return false;
  }
}

export function storeFor(env) {
  return makeStore(neon(env.O2_DATABASE_URL));
}

export function makeStore(sql) {
  const fetchOptions = () => ({fetchOptions: {signal: AbortSignal.timeout(6000)}});
  const query = (text, args = []) => sql.query(text, args, fetchOptions());
  const issue = (digest, id) => sql.query(
    "INSERT INTO cluster_o2_auth.sessions(digest,account_id,expires_at) VALUES($1,$2,now()+interval '30 days')",
    [digest,id]
  );
  const revoke = digest => sql.query("DELETE FROM cluster_o2_auth.sessions WHERE digest=$1",[digest]);
  return {
    async ready() {
      const [row] = await query(`SELECT EXISTS (
        SELECT 1 FROM cluster_o2_auth.metadata WHERE version=1
      ) AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls)
        AND pg_has_role(current_user,'cluster_o2_worker','USAGE')
        AND NOT has_schema_privilege(current_user,'cluster_o2_auth','CREATE') AS ready
        FROM pg_roles r WHERE r.rolname=current_user`);
      return row?.ready === true;
    },
    async limit(network, account, action) {
      // Keep lock order stable, count atomically with expiry computed by PostgreSQL.
      const keys = [network, account].sort();
      const rows = await query(`INSERT INTO cluster_o2_auth.attempts(key_hash,window_id,attempts)
        SELECT k,floor(extract(epoch FROM now())/300)::bigint,1 FROM unnest($1::text[]) AS k ORDER BY k
        ON CONFLICT(key_hash,window_id) DO UPDATE
        SET attempts=least(cluster_o2_auth.attempts.attempts+1,1000000)
        RETURNING key_hash,attempts`, [keys]);
      const values = new Map(rows.map(row => [row.key_hash,Number(row.attempts)]));
      return values.get(network) <= (action === 'register' ? 10 : 30) &&
        values.get(account) <= (action === 'register' ? 5 : 8);
    },
    async registerAndRotate(id, login, prehash, next, previous) {
      return (await query(`WITH account AS (
        INSERT INTO cluster_o2_auth.accounts(id,login,verifier)
        VALUES($1,$2,public.crypt($3,public.gen_salt('bf',12))) ON CONFLICT(login) DO NOTHING RETURNING id
      ), revoked AS (
        DELETE FROM cluster_o2_auth.sessions WHERE digest=$5 AND EXISTS (SELECT 1 FROM account)
      )
      INSERT INTO cluster_o2_auth.sessions(digest,account_id,expires_at)
        SELECT $4,id,now()+interval '30 days' FROM account RETURNING account_id`,
      [id,login,prehash,next,previous])).length === 1;
    },
    async verify(login, prehash) {
      const [row] = await query(`SELECT id,coalesce(public.crypt($2,coalesce(a.verifier,m.fake_verifier))
        = a.verifier,false) AS verified FROM cluster_o2_auth.metadata m
        LEFT JOIN cluster_o2_auth.accounts a ON a.login=$1 WHERE m.version=1`,[login,prehash]);
      if (!row) throw Error('missing cloud auth migration');
      return row.verified === true ? row.id : null;
    },
    async rotate(digest, id, previous) {
      // The previous session is invalidated only if the new session commits.
      await sql.transaction(previous ? [revoke(previous),issue(digest,id)] : [issue(digest,id)], fetchOptions());
    },
    async session(digest) {
      const [row] = await query(`SELECT a.id,a.login FROM cluster_o2_auth.sessions s
        JOIN cluster_o2_auth.accounts a ON a.id=s.account_id
        WHERE s.digest=$1 AND s.expires_at>now()`,[digest]);
      return row || null;
    },
    async logout(digest) {
      await query("DELETE FROM cluster_o2_auth.sessions WHERE digest=$1",[digest]);
    }
  };
}
