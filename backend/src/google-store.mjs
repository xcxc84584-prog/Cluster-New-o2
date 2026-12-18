import {neon} from '@neondatabase/serverless';

export function configured(env) {
  if (env.O2_ENABLED !== '1' || !/^[0-9a-f]{64}$/.test(env.O2_FLOW_KEY || '') ||
      !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(env.O2_GOOGLE_CLIENT_ID || '') ||
      typeof env.O2_GOOGLE_CLIENT_SECRET !== 'string' || !env.O2_GOOGLE_CLIENT_SECRET.length) return false;
  try {
    const origin = new URL(env.O2_ORIGIN);
    const db = new URL(env.O2_DATABASE_URL);
    return origin.protocol === 'https:' && origin.origin === env.O2_ORIGIN &&
      db.protocol === 'postgresql:' && db.hostname.endsWith('.neon.tech') && !!db.username &&
      !!db.password && !!db.pathname.slice(1);
  } catch { return false; }
}
export const storeFor = env => makeStore(neon(env.O2_DATABASE_URL));

export function makeStore(sql) {
  const query = (text, values = []) => sql.query(text,values,{fetchOptions:{signal:AbortSignal.timeout(6000)}});
  return {
    async ready() {
      const [row] = await query(`SELECT EXISTS (
        SELECT 1 FROM cluster_o2_google.metadata WHERE version=1
      ) AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls)
        AND pg_has_role(current_user,'cluster_o2_google_worker','USAGE')
        AND NOT has_schema_privilege(current_user,'cluster_o2_google','CREATE') AS ready
        FROM pg_roles r WHERE r.rolname=current_user`);
      return row?.ready === true;
    },
    async signIn({id, subject, name, tokenHash, previous}) {
      // Google sub is the stable identity. Exactly one account persists under
      // simultaneous first sign-ins; the ID does not depend on email/name.
      const [row] = await query(`WITH account AS (
        INSERT INTO cluster_o2_google.accounts(id,google_sub,display_name) VALUES($1,$2,$3)
        ON CONFLICT(google_sub) DO UPDATE SET display_name=excluded.display_name
        RETURNING id
      ), revoked AS (
        DELETE FROM cluster_o2_google.sessions WHERE digest=$5 AND EXISTS (SELECT 1 FROM account)
      )
      INSERT INTO cluster_o2_google.sessions(digest,account_id,expires_at)
      SELECT $4,id,now()+interval '30 days' FROM account RETURNING account_id`,
      [id,subject,name,tokenHash,previous]);
      if (!row?.account_id) throw Error('session not persisted');
      return row.account_id;
    },
    async session(digest) {
      const [row] = await query(`SELECT a.id,a.display_name AS name
        FROM cluster_o2_google.sessions s JOIN cluster_o2_google.accounts a ON a.id=s.account_id
        WHERE s.digest=$1 AND s.expires_at>now()`, [digest]);
      return row || null;
    },
    async logout(digest) { await query("DELETE FROM cluster_o2_google.sessions WHERE digest=$1",[digest]); }
  };
}
