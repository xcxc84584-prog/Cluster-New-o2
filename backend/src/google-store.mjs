import {createSessionRuntimeStore} from './collab-runtime-store.mjs';
import {queryObservations} from './observations.mjs';
import {databaseAdminStore} from './plugins/database-admin-store.mjs';
import {agentStore} from './agent-store.mjs';
import {lpsStore} from './lps-store.mjs';
import {neon} from '@neondatabase/serverless';
import {POLICY,CHAT_POLICY} from './core/main-core.mjs';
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
export const storeFor = env => makeStore(neon(env.O2_DATABASE_URL),env.O2_FLOW_KEY,queryObservations(env));

export function makeStore(sql,runtimeKey,observations=null) {
  const execute=(text,values=[])=>sql.query(text,values,{fetchOptions:{signal:AbortSignal.timeout(6000)}});
  const query = (text, values = []) => {
    const run=()=>execute(text,values);
    return observations?observations.observe('DB00-01',text,values,run):run();
  };
  const compactAvailable=async()=> (await query("SELECT to_regprocedure('cluster_o2_log.append_auth_events(jsonb,uuid)') IS NOT NULL AS enabled"))[0]?.enabled;
  let systemDictionaryReady=false;
  const recordSystemEvents=async events=>{
    if(!systemDictionaryReady)systemDictionaryReady=(await execute("SELECT to_regprocedure('cluster_o2_log.append_system_events(jsonb)') IS NOT NULL AS enabled"))[0]?.enabled===true;
    if(systemDictionaryReady){
      // Chunk within one SQL statement/transaction rather than dropping a large audit batch.
      return execute("SELECT cluster_o2_log.append_system_events(jsonb_agg(value ORDER BY ordinality)) FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS e(value,ordinality) GROUP BY (ordinality-1)/$2::int ORDER BY (ordinality-1)/$2::int",[JSON.stringify(events),POLICY.logWriteBatch]);
    }
    return execute("INSERT INTO cluster_o2_log.events(event_id,occurred_at,envelope) SELECT (raw->>'event_id')::uuid,(raw->>'timestamp_utc')::timestamptz,raw FROM jsonb_array_elements($1::jsonb) AS payload(raw)",[JSON.stringify(events)]);};
  const recordSystemEvent=event=>recordSystemEvents([event]);
  return {
    async collabReady(){
      if(!/^[0-9a-f]{64}$/.test(runtimeKey||''))return false;
      const [r]=await query("SELECT COALESCE(has_function_privilege(current_user,to_regprocedure('cluster_o2_collab_runtime.read_session_tree(text,text)'),'EXECUTE'),false) AND COALESCE(has_function_privilege(current_user,to_regprocedure('cluster_o2_collab_runtime.commit_session_tree(text,text,integer,uuid,text,jsonb,text)'),'EXECUTE'),false) AS ready");
      return r?.ready===true;
    },
    async collabAutonomousReady(){
      const [r]=await query("SELECT COALESCE(has_function_privilege(current_user,to_regprocedure('cluster_o2_collab_runtime.renew_session_tree(text,text,text,text,bigint,bigint,uuid,text)'),'EXECUTE'),false) AS ready");
      return r?.ready===true;
    },
    async collabRenewableReady(){
      const [r]=await query("SELECT COALESCE(has_function_privilege(current_user,to_regprocedure('cluster_o2_collab_runtime.renewable_time_version()'),'EXECUTE'),false) AS ready");
      return r?.ready===true;
    },
    async collabRepairReady(){
      const [r]=await query("SELECT COALESCE(has_function_privilege(current_user,to_regprocedure('cluster_o2_collab_runtime.repair_version()'),'EXECUTE'),false) AS ready");
      return r?.ready===true;
    },
    async renewCollabChatWork({sessionHash,treeId,scope,body}){
      const [r]=await query('SELECT cluster_o2_collab_runtime.renew_session_chat_work($1,$2,$3,$4,$5::bigint,$6::bigint,$7::uuid,$8::uuid,$9::integer) AS renewed',
        [sessionHash,treeId,scope.taskId,scope.agentId,String(scope.fence),String(scope.generation),body.taskId,body.requestId,body.round]);
      return r?.renewed===true;
    },
    async settleCollabReadyChatWork({sessionHash,treeId,scope,modelRunId,expectedRound,targetState}){
      try{
        const [r]=await query('SELECT cluster_o2_collab_runtime.settle_ready_chat_work($1,$2,$3,$4,$5::bigint,$6::bigint,$7::uuid,$8::integer,$9) AS settled',
          [sessionHash,treeId,scope.taskId,scope.agentId,String(scope.fence),String(scope.generation),modelRunId,expectedRound,targetState]);
        return r?.settled===true;
      }catch(err){
        // Graceful fallback before DB022 is applied; never call unguarded cancel_ai_task.
        if(err?.code==='42883'||/settle_ready_chat_work/i.test(String(err?.message||'')))return false;
        throw err;
      }
    },
    collabRuntime:spec=>createSessionRuntimeStore({query,...spec,encryptionKey:runtimeKey}),
    admin:databaseAdminStore(query),
    agent:agentStore(query,recordSystemEvents),
    lps:lpsStore(query),
    recordSystemEvent,recordSystemEvents,
    async reserveChat(actor,id,reserved,limit){return (await query("SELECT cluster_o2_chat.reserve($1,$2,$3,$4) AS decision",[actor,id,reserved,limit]))[0]?.decision},
    async settleChat(actor,id,actual){await query("SELECT cluster_o2_chat.settle($1,$2,$3)",[actor,id,actual])},
    async beginChatRound({actor,task,room,request,round,snapshot,prior,usedTools,bytes,reserved,quota,maxActive=CHAT_POLICY.taskActivePerActor}){
      const cap=Number.isSafeInteger(maxActive)?Math.max(1,Math.min(CHAT_POLICY.taskActivePerActor,maxActive)):CHAT_POLICY.taskActivePerActor;
      return (await query("SELECT cluster_o2_chat.begin_ai_round($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12) AS result",[actor,task,room,request,round,JSON.stringify(snapshot),prior,usedTools,bytes,reserved,quota,cap]))[0]?.result;
    },
    async finishChatRound({actor,task,request,round,outcome,calls=0,next=null,usage=null,actual=null}){
      return (await query("SELECT cluster_o2_chat.finish_ai_round($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) AS done",[actor,task,request,round,outcome,calls,next,JSON.stringify(usage),actual]))[0]?.done===true;
    },
    async cancelChatTask(actor,task,room){return (await query("SELECT cluster_o2_chat.cancel_ai_task($1,$2,$3) AS cancelled",[actor,task,room]))[0]?.cancelled===true;},
    async sweepChatTasks(){if((await query("SELECT to_regprocedure('cluster_o2_chat.sweep_ai_tasks(bigint)') IS NOT NULL AS available"))[0]?.available)await query("SELECT cluster_o2_chat.sweep_ai_tasks($1)",[CHAT_POLICY.taskRetentionMs]);},
    async chatUsage(actor){return (await query("SELECT cluster_o2_chat.usage($1) AS used",[actor]))[0]?.used},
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
      const compact=await compactAvailable();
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
      )
      ${compact?'SELECT account_id,cluster_o2_log.append_auth_events($7::jsonb,account_id),cluster_o2_visitor.logout($5) FROM issued':`, audited AS (${insertAuthEvents('$7','issued','issued.account_id')}) SELECT account_id FROM issued`}`,[id,subject,name,tokenHash,previous,audit.run,JSON.stringify(audit.events)]);
      if (!row?.account_id) throw Error('session not persisted');
      return row.account_id;
    },
    async recordRejectedSignIn({run,events}) {
      await query(`WITH claimed AS (${claimAuthRun('$1')})
        ${await compactAvailable()?'SELECT cluster_o2_log.append_auth_events($2::jsonb,NULL::uuid) FROM claimed':insertAuthEvents('$2','claimed','NULL::uuid')}`,[run,JSON.stringify(events)]);
    },
    async session(digest) {
      const [row] = await query(`SELECT a.id,a.display_name AS name
        FROM cluster_o2_google.sessions s JOIN cluster_o2_google.accounts a ON a.id=s.account_id
        WHERE s.digest=$1 AND s.expires_at>now()`, [digest]);
      if(row) return row;
      // Keep Google sign-in compatible before the additive migration is installed.
      const [available]=await query("SELECT to_regprocedure('cluster_o2_visitor.touch(text,integer)') IS NOT NULL AS enabled");
      if(!available?.enabled) return null;
      const [visitor]=await query('SELECT * FROM cluster_o2_visitor.touch($1,$2)',[digest,POLICY.visitorSeconds]);
      return visitor ? {...visitor,visitor_id:String(visitor.visitor_id)} : null;
    },
    async createVisitor(id,digest,life,device) {
      const [row]=await query('SELECT * FROM cluster_o2_visitor.allocate_device($1,$2,$3,$4)',[id,digest,device,life]);
      if(!row) throw Error('Visitor allocation failed');
      return {...row,visitor_id:String(row.visitor_id)};
    },
    async bindVisitorDevice(session,device) {
      const [row]=await query('SELECT cluster_o2_visitor.bind_device($1,$2) AS bound',[session,device]);
      return row?.bound===true;
    },
    async systemLogs(digest) {
      return (await query('SELECT * FROM cluster_o2_log.mine($1,$2)',[digest,POLICY.logLimit])).map(r=>r.envelope);
    },
    async logout(digest) {
      await query("DELETE FROM cluster_o2_google.sessions WHERE digest=$1",[digest]);
      const [available]=await query("SELECT to_regprocedure('cluster_o2_visitor.logout(text)') IS NOT NULL AS enabled");
      if(available?.enabled) await query('SELECT cluster_o2_visitor.logout($1)',[digest]);
    }
  };
}

