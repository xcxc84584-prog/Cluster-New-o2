// Trusted internal port only. Distinct from the V41 authority and never exposed
// to HTTP/MCP. Only the schema owner can use migration 016.
import {digest} from '../../modules/stream/core.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id=/^[A-Za-z0-9_-]{1,128}$/;
const fail=code=>Object.assign(Error(code),{code});
export function createRuntimeStore({query,verifiedActorId,treeId}){
 if(typeof query!=='function'||!uuid.test(verifiedActorId||'')||!id.test(treeId||''))throw fail('COLLAB_AUTHORITY_REQUIRED');
 const actorId=verifiedActorId.toLowerCase();
 return Object.freeze({
  async read(){const [row]=await query('SELECT state FROM cluster_o2_collab_runtime.runtime_state WHERE actor_id=$1::uuid AND tree_id=$2',[actorId,treeId]);return row?.state??null;},
  async commit(expected,state,event,operationId=crypto.randomUUID()){
   if(state.actorId!==actorId||state.id!==treeId||state.revision!==expected+1||!uuid.test(operationId)||!/^[A-Z_]{1,64}$/.test(event?.type||''))throw fail('COLLAB_INVALID_RUNTIME');
   const payload=JSON.stringify(state);
   if(new TextEncoder().encode(payload).length>900000)throw fail('COLLAB_SNAPSHOT_LIMIT');
   const fingerprint=digest(JSON.stringify([expected,event.type,payload]));
   const [row]=await query('SELECT cluster_o2_collab_runtime.commit_runtime($1::uuid,$2,$3::int,$4::uuid,$5,$6::jsonb,$7) AS status',[actorId,treeId,expected,operationId,fingerprint,payload,event.type]);
   if(!['COMMITTED','REPLAYED','STATE_CONFLICT','IDEMPOTENCY_CONFLICT'].includes(row?.status))throw fail('COLLAB_COMMIT_UNKNOWN');
   return row.status;
  }
 });
}

// The production read-only route uses only session-bound SECURITY DEFINER
// functions; it does not receive direct table or owner-function access.
export function createSessionRuntimeStore({query,sessionHash,verifiedActorId,treeId,encryptionKey}){
 if(typeof query!=='function'||!uuid.test(verifiedActorId||'')||!id.test(treeId||'')||!/^[0-9a-f]{64}$/.test(sessionHash||'')||!/^[0-9a-f]{64}$/.test(encryptionKey||''))throw fail('COLLAB_AUTHORITY_REQUIRED');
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
  async read(){const [row]=await query('SELECT cluster_o2_collab_runtime.read_session_tree($1,$2) AS state',[sessionHash,treeId]);return row?.state?transform(row.state,false):null},
  async commit(expected,state,event,operationId=crypto.randomUUID()){
   if(state.mode!=='READ_ONLY'||state.actorId!==actorId||state.id!==treeId||state.revision!==expected+1||!uuid.test(operationId)||!/^[A-Z_]{1,64}$/.test(event?.type||''))throw fail('COLLAB_INVALID_RUNTIME');
   const payload=JSON.stringify(await transform(state,true));
   if(encoder.encode(payload).length>900000)throw fail('COLLAB_SNAPSHOT_LIMIT');
   const fp=encode(await crypto.subtle.sign('HMAC',await fingerprintKey,encoder.encode(JSON.stringify([expected,event.type,state]))));
   const [row]=await query('SELECT cluster_o2_collab_runtime.commit_session_tree($1,$2,$3::int,$4::uuid,$5,$6::jsonb,$7) AS status',[sessionHash,treeId,expected,operationId,fp,payload,event.type]);
   if(typeof row?.status!=='string')throw fail('COLLAB_COMMIT_UNKNOWN');
   return row.status;
  }
 });
}
