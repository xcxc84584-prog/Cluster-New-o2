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
