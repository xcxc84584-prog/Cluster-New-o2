// Worker-internal staging port. Neither the Worker router nor MCP imports it.
// The verified actor is supplied by a trusted caller, never by a command.
import {COLLAB_AUTHORITY_POLICY as policy,COLLAB_FACTOR} from '../../modules/core/ai-main-core.mjs';
import {createTask,newTree} from '../../modules/runtime/tree.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const safeId=/^[A-Za-z0-9_-]{1,128}$/;
const validId=v=>typeof v==='string'&&safeId.test(v);
const validUuid=v=>typeof v==='string'&&uuid.test(v);
const fail=code=>Object.assign(Error(code),{code});
const enc=new TextEncoder();
const defaults=Object.fromEntries(Object.entries(COLLAB_FACTOR).map(([k,v])=>[k,v.default]));
const hex=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(JSON.stringify(value)))),v=>v.toString(16).padStart(2,'0')).join('');
export function createCollabAuthority({query,verifiedActorId}){
 if(typeof query!=='function'||!validUuid(verifiedActorId))throw fail('COLLAB_AUTHORITY_REQUIRED');
 const actor=verifiedActorId.toLowerCase();
 function identity(treeId,operationId){
  if(!validId(treeId)||!validUuid(operationId))throw fail('COLLAB_INVALID_OPERATION');
 }
 async function read(treeId){
  if(!validId(treeId))throw fail('COLLAB_INVALID_OPERATION');
  const [row]=await query(
   'SELECT snapshot FROM cluster_o2_collab.tree_state WHERE actor_id=$1::uuid AND tree_id=$2',
   [actor,treeId]);
  return row?.snapshot??null;
 }
 async function replay(treeId,op,digest){
  const [r]=await query('SELECT revision,event_type AS event,subject_id AS subject,intent_digest FROM cluster_o2_collab.tree_outbox WHERE actor_id=$1::uuid AND tree_id=$2 AND operation_id=$3::uuid',[actor,treeId,op]);
  if(!r)return null;
  if(r.intent_digest!==digest)return {status:'IDEMPOTENCY_CONFLICT'};
  return {status:'REPLAYED',revision:r.revision,event:r.event,subject:r.subject};
 }
 async function commit(treeId,expected,op,digest,state,event,subject){
  const snapshot=JSON.stringify(state);
  if(enc.encode(snapshot).length>policy.maxSnapshotBytes)throw fail('COLLAB_SNAPSHOT_LIMIT');
  const [row]=await query('SELECT cluster_o2_collab.commit_tree($1::uuid,$2,$3::int,$4::uuid,$5,$6::jsonb,$7,$8) AS receipt',
   [actor,treeId,expected,op,digest,snapshot,event,subject]);
  if(!['COMMITTED','REPLAYED','STATE_CONFLICT','IDEMPOTENCY_CONFLICT','TREE_EXPIRED'].includes(row?.receipt?.status))throw fail('COLLAB_COMMIT_UNKNOWN');
  return row.receipt;
 }
 async function dbNow(){
  const [r]=await query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS now',[]);
  const now=Number(r?.now);if(!Number.isSafeInteger(now)||now<=0)throw fail('COLLAB_CLOCK_UNAVAILABLE');
  return now;
 }
 return Object.freeze({read,async create({treeId,rootId,operationId,tokenBudget,lifetimeMs}){
  identity(treeId,operationId);
  if(!validId(rootId)||!Number.isSafeInteger(tokenBudget)||tokenBudget<1||tokenBudget>defaults.treeTokenBudget||
   !Number.isSafeInteger(lifetimeMs)||lifetimeMs<1||lifetimeMs>policy.maxLifetimeMs)throw fail('COLLAB_INVALID_TREE');
  const digest=await hex(['TREE_CREATED',rootId,tokenBudget,lifetimeMs]);
  const prior=await replay(treeId,operationId,digest);
  if(prior)return prior;
  const now=await dbNow(),state=newTree({treeId,rootId,actorId:actor,values:defaults,tokenBudget,
   capabilities:[],deadline:now+lifetimeMs,now});
  return commit(treeId,-1,operationId,digest,state,'TREE_CREATED',rootId);
 },async enqueue({treeId,expected,operationId,taskId,depends=[]}){
  identity(treeId,operationId);
  if(!Number.isInteger(expected)||expected<0||expected>=2147483647||!validId(taskId)||
   !Array.isArray(depends)||depends.length>policy.maxDependencies||depends.some(id=>!validId(id)))throw fail('COLLAB_INVALID_TASK');
  const deps=[...depends],digest=await hex(['TASK_CREATED',expected,taskId,deps]);
  const prior=await replay(treeId,operationId,digest);
  if(prior)return prior;
  const state=await read(treeId);
  if(!state||state.revision!==expected){
   // The original request may have committed after the first lookup.
   return await replay(treeId,operationId,digest)??{status:'STATE_CONFLICT'};
  }
  if(state.tasks.length>=policy.maxTasksPerTree)throw fail('COLLAB_TASK_COUNT_LIMIT');
  const now=await dbNow();
  const next=createTask(state,{expected,agentId:state.agents[0].id,taskId,depends:deps,now}).state;
  return commit(treeId,expected,operationId,digest,next,'TASK_CREATED',taskId);
 }});
}
