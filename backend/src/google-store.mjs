import {neon} from '@neondatabase/serverless';
import {claimAuthRun,insertAuthEvents} from './log-store.mjs';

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
        AND NOT has_schema_privilege(current_user,'cluster_o2_google','CREATE')
        AND NOT has_schema_privilege(current_user,'cluster_o2_log','CREATE')
        AND has_table_privilege(current_user,'cluster_o2_log.events','INSERT')
        AND NOT (has_table_privilege(current_user,'cluster_o2_log.events','SELECT')
          OR has_table_privilege(current_user,'cluster_o2_log.events','UPDATE')
          OR has_table_privilege(current_user,'cluster_o2_log.events','DELETE')
          OR has_table_privilege(current_user,'cluster_o2_log.events','TRUNCATE')) AS ready
        FROM pg_roles r WHERE r.rolname=current_user`);
      return row?.ready === true;
    },
    async signIn({id,subject,name,tokenHash,previous,audit}) {
      // One DB statement: claim distinct OAuth flow, resolve account, rotate
      // Session and append audit. Any audit write failure rolls back all changes.
      const [row] = await query(`WITH claimed AS (${claimAuthRun('$6')}), account AS (
        INSERT INTO cluster_o2_google.accounts(id,google_sub,display_name)
        SELECT $1,$2,$3 FROM claimed
        ON CONFLICT(google_sub) DO UPDATE SET display_name=excluded.display_name
        RETURNING id
      ), revoked AS (
        DELETE FROM cluster_o2_google.sessions WHERE digest=$5 AND EXISTS (SELECT 1 FROM account)
      ), issued AS (
        INSERT INTO cluster_o2_google.sessions(digest,account_id,expires_at)
        SELECT $4,id,now()+interval '30 days' FROM account RETURNING account_id
      ), audited AS (${insertAuthEvents('$7','issued','issued.account_id')})
      SELECT account_id FROM issued`,[id,subject,name,tokenHash,previous,audit.run,JSON.stringify(audit.events)]);
      if (!row?.account_id) throw Error('session not persisted');
      return row.account_id;
    },
    async recordRejectedSignIn({run,events}) {
      await query(`WITH claimed AS (${claimAuthRun('$1')})
        ${insertAuthEvents('$2','claimed','NULL::uuid')}`,[run,JSON.stringify(events)]);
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
