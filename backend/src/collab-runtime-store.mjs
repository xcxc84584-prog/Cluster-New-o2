// Trusted internal port only. Distinct from the V41 authority and never exposed
// to HTTP/MCP. Only the schema owner can use migration 016.
import {digest} from '../../modules/stream/core.mjs';
import {COLLAB_FACTOR,TEXT_PLUGIN_POLICY as textPolicy} from '../../modules/core/ai-main-core.mjs';
import {assertRuntimeReferencePayload} from '../../modules/artifact/text-collab.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id=/^[A-Za-z0-9_-]{1,128}$/;
const fail=code=>Object.assign(Error(code),{code});
export function createRuntimeStore({query,verifiedActorId,treeId}){
 if(typeof query!=='function'||!uuid.test(verifiedActorId||'')||!id.test(treeId||''))throw fail('COLLAB_AUTHORITY_REQUIRED');
 const actorId=verifiedActorId.toLowerCase();
 return Object.freeze({
  async read(){const [row]=await query('SELECT state FROM cluster_o2_collab_runtime.runtime_state WHERE actor_id=$1::uuid AND tree_id=$2',[actorId,treeId]);return row?.state??null;},
  // Staging owner port only: use the same advisory lock and receipt/CAS as
  // commit_runtime. The full state never crosses the Worker/SQL boundary.
  // We still update a JSONB snapshot in PostgreSQL; this is not a separate
  // persisted lease table or an assertion of reduced PostgreSQL write I/O.
  async renew({taskId,agentId,fence,generation},operationId=crypto.randomUUID()){
   if(!id.test(taskId||'')||!id.test(agentId||'')||!Number.isSafeInteger(fence)||fence<1||
    !Number.isSafeInteger(generation)||generation<1||!uuid.test(operationId))throw fail('COLLAB_INVALID_RUNTIME');
   const fingerprint=digest(JSON.stringify(['TASK_LEASE_RENEWED',actorId,treeId,taskId,agentId,fence,generation]));
   const sql=`WITH lock AS MATERIALIZED (
    SELECT pg_advisory_xact_lock(hashtextextended('o2-runtime:'||$1::uuid::text||':'||$2,0))
   ), current_state AS MATERIALIZED (
    SELECT r.revision,r.state,floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS instant
    FROM lock CROSS JOIN cluster_o2_collab_runtime.runtime_state r
    WHERE r.actor_id=$1::uuid AND r.tree_id=$2
   ), eligible AS MATERIALIZED (
    SELECT s.*,t.ordinality-1 AS task_index,
     least((s.state->>'deadline')::bigint,s.instant+(s.state->'limits'->>'leaseSeconds')::bigint*1000) AS expiry
    FROM current_state s CROSS JOIN LATERAL jsonb_array_elements(s.state->'tasks') WITH ORDINALITY t(task,ordinality)
    CROSS JOIN LATERAL jsonb_array_elements(s.state->'agents') a(agent)
    WHERE s.revision<2147483647 AND s.state->>'mode' IS DISTINCT FROM 'READ_ONLY'
     AND (s.state->>'deadline')::bigint>s.instant AND (s.state->'limits'->>'leaseSeconds')::bigint BETWEEN $7::int AND $8::int
     AND t.task->>'id'=$3 AND t.task->>'agentId'=$4 AND t.task->>'state'='RUNNING'
     AND (t.task->>'fence')::bigint=$5::bigint AND (t.task->>'expiresAt')::bigint>s.instant
     AND a.agent->>'id'=$4 AND a.agent->>'state'<>'TERMINATED' AND (a.agent->>'generation')::bigint=$6::bigint
   ), prepared AS MATERIALIZED (
    SELECT revision,jsonb_set(jsonb_set(state,ARRAY['tasks',task_index::text,'expiresAt'],to_jsonb(expiry),false),
      ARRAY['revision'],to_jsonb(revision+1),false) AS state FROM eligible
   ) SELECT COALESCE((SELECT CASE WHEN octet_length(state::text)>$11::int THEN 'COLLAB_SNAPSHOT_LIMIT'
     ELSE cluster_o2_collab_runtime.commit_runtime($1::uuid,$2,revision,$9::uuid,$10,state,'TASK_LEASE_RENEWED') END
     FROM prepared),'STALE_FENCING_TOKEN') AS status`;
   const {min,max}=COLLAB_FACTOR.leaseSeconds;
   for(let retry=0;retry<16;retry++){
    const [row]=await query(sql,[actorId,treeId,taskId,agentId,String(fence),String(generation),min,max,operationId,fingerprint,textPolicy.collabSnapshotMaxBytes]);
    if(['COMMITTED','REPLAYED'].includes(row?.status))return row.status;
    if(row?.status==='STATE_CONFLICT')continue;
    throw fail(['STALE_FENCING_TOKEN','COLLAB_SNAPSHOT_LIMIT','IDEMPOTENCY_CONFLICT'].includes(row?.status)?row.status:'COLLAB_COMMIT_UNKNOWN');
   }
   throw fail('COLLAB_STATE_CONFLICT');
  },
  async commit(expected,state,event,operationId=crypto.randomUUID()){
   if(state.actorId!==actorId||state.id!==treeId||state.revision!==expected+1||!uuid.test(operationId)||!/^[A-Z_]{1,64}$/.test(event?.type||''))throw fail('COLLAB_INVALID_RUNTIME');
   assertRuntimeReferencePayload(state);
   const payload=JSON.stringify(state);
   if(new TextEncoder().encode(payload).length>textPolicy.collabSnapshotMaxBytes)throw fail('COLLAB_SNAPSHOT_LIMIT');
   const fingerprint=digest(JSON.stringify([expected,event.type,payload]));
   const [row]=await query('SELECT cluster_o2_collab_runtime.commit_runtime($1::uuid,$2,$3::int,$4::uuid,$5,$6::jsonb,$7) AS status',[actorId,treeId,expected,operationId,fingerprint,payload,event.type]);
   if(!['COMMITTED','REPLAYED','STATE_CONFLICT','IDEMPOTENCY_CONFLICT'].includes(row?.status))throw fail('COLLAB_COMMIT_UNKNOWN');
   return row.status;
  }
 });
}

// The production read-only route uses only session-bound SECURITY DEFINER
// functions; it does not receive direct table or owner-function access.
export function createSessionRuntimeStore({query,sessionHash,verifiedActorId,treeId,encryptionKey,remoteSessionId,remoteTaskId}){
 if(typeof query!=='function'||!uuid.test(verifiedActorId||'')||!id.test(treeId||'')||!/^[0-9a-f]{64}$/.test(sessionHash||'')||!/^[0-9a-f]{64}$/.test(encryptionKey||''))throw fail('COLLAB_AUTHORITY_REQUIRED');
 const remote=remoteSessionId!==undefined||remoteTaskId!==undefined;
 if(remote&&(!uuid.test(remoteSessionId||'')||!uuid.test(remoteTaskId||'')))throw fail('COLLAB_REMOTE_DENIED');
 // Single-statement claim/commit: hold SHARE locks across the session-tree
 // function so queue/session revocation cannot race a separate check and CAS.
 const claim=(actorIndex,sessionIndex,taskIndex)=>`WITH claim AS MATERIALIZED (
  SELECT t.id FROM cluster_o2_agent.tasks t JOIN cluster_o2_agent.sessions s ON s.id=t.session_id
  WHERE s.actor_id=$${actorIndex}::uuid AND s.id=$${sessionIndex}::uuid AND t.id=$${taskIndex}::uuid
   AND s.owner_digest=$1 AND t.state='CLAIMED' AND t.expires_at>clock_timestamp() AND s.expires_at>clock_timestamp()
   AND s.oauth_client IS NOT NULL AND cluster_o2_agent.owner_active(s.owner_digest,s.actor_id)
  FOR SHARE OF s,t
 ) `;
 const actorId=verifiedActorId.toLowerCase(),encoder=new TextEncoder(),decoder=new TextDecoder();
 const hex=s=>Uint8Array.from(s.match(/../g)||[],x=>parseInt(x,16));
 const encode=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');
 // Derive a dedicated AES key, distinct from the existing OAuth and MCP uses.
 const key=crypto.subtle.digest('SHA-256',encoder.encode('cluster-o2:collab-state:v1:'+encryptionKey)).then(raw=>crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']));
 const fingerprintKey=crypto.subtle.digest('SHA-256',encoder.encode('cluster-o2:collab-receipt:v1:'+encryptionKey)).then(raw=>crypto.subtle.importKey('raw',raw,{name:'HMAC',hash:'SHA-256'},false,['sign']));
 const aad=(task,field)=>encoder.encode(JSON.stringify([actorId,treeId,task.id,field]));
 async function transform(state,encrypt){
  const s=structuredClone(state);
  for(const task of s.tasks)for(const field of ['prompt','result']){
   if(encrypt&&typeof task[field]==='string'){
    const nonce=crypto.getRandomValues(new Uint8Array(12));
    const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData:aad(task,field)},await key,encoder.encode(task[field]));
    task[field+'Cipher']=encode(nonce)+':'+encode(cipher);delete task[field];
   }else if(!encrypt&&typeof task[field+'Cipher']==='string'){
    const [nonce,cipher]=task[field+'Cipher'].split(':');
    task[field]=decoder.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:hex(nonce),additionalData:aad(task,field)},await key,hex(cipher)));
    delete task[field+'Cipher'];
   }else if(!encrypt&&typeof task[field]==='string')throw fail('COLLAB_UNENCRYPTED_STATE');
  }
  return s;
 }
 return Object.freeze({
  async read(){
   const fn='cluster_o2_collab_runtime.read_session_tree($1,$2)';
   const [row]=await query(remote?claim(3,4,5)+`SELECT CASE WHEN EXISTS(SELECT 1 FROM claim) THEN ${fn} ELSE NULL END AS state, EXISTS(SELECT 1 FROM claim) AS claimed`:`SELECT ${fn} AS state`,
    [sessionHash,treeId,...(remote?[actorId,remoteSessionId,remoteTaskId]:[])]);
   if(remote&&(!row?.claimed||row.state&&row.state.remoteSessionId!==remoteSessionId))throw fail('COLLAB_REMOTE_DENIED');
   return row?.state?transform(row.state,false):null
  },
  async commit(expected,state,event,operationId=crypto.randomUUID()){
   if(state.mode!=='READ_ONLY'||state.actorId!==actorId||state.id!==treeId||state.revision!==expected+1||!uuid.test(operationId)||!/^[A-Z_]{1,64}$/.test(event?.type||''))throw fail('COLLAB_INVALID_RUNTIME');
   if(remote&&state.remoteSessionId!==remoteSessionId)throw fail('COLLAB_REMOTE_DENIED');
   assertRuntimeReferencePayload(state);
   const payload=JSON.stringify(await transform(state,true));
   if(encoder.encode(payload).length>textPolicy.collabSnapshotMaxBytes)throw fail('COLLAB_SNAPSHOT_LIMIT');
   const fp=encode(await crypto.subtle.sign('HMAC',await fingerprintKey,encoder.encode(JSON.stringify([expected,event.type,state]))));
   const fn='cluster_o2_collab_runtime.commit_session_tree($1,$2,$3::int,$4::uuid,$5,$6::jsonb,$7)';
   const [row]=await query(remote?claim(8,9,10)+`SELECT CASE WHEN EXISTS(SELECT 1 FROM claim) THEN ${fn} ELSE 'COLLAB_REMOTE_DENIED' END AS status`:`SELECT ${fn} AS status`,
    [sessionHash,treeId,expected,operationId,fp,payload,event.type,...(remote?[actorId,remoteSessionId,remoteTaskId]:[])]);
   if(typeof row?.status!=='string')throw fail('COLLAB_COMMIT_UNKNOWN');
   return row.status;
  }
 });
}
