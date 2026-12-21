// Internal staging only: no filesystem mutation or new public authority.
// Authorize is a trusted port that checks the current mount, command policy,
// RWXD, resource identity and lease on EVERY invocation. A model cannot supply it.
import * as index from '../../modules/collab/workspace-index.mjs';
const fail=code=>Object.assign(Error(code),{code});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const resourceId=/^[A-Za-z0-9_-]{1,128}$/;
export function createStagingService({store,workspace,manifests,authorize,observe,clock=Date.now}){
 if(!store?.read||!store?.commit||!workspace?.snapshot||!workspace?.read||!manifests?.pin||!manifests?.get||
    typeof authorize!=='function'||typeof observe!=='function')throw fail('COLLAB_WORKSPACE_PORT_REQUIRED');
 function checked(state,scope){
  if(!state||state.mode==='READ_ONLY'||state.actorId!==scope.actorId||state.id!==scope.treeId||state.deadline<=clock())throw fail('COLLAB_WORKSPACE_DENIED');
  const agent=state.agents.find(a=>a.id===scope.agentId),task=state.tasks.find(t=>t.id===scope.taskId);
  if(!agent||agent.state==='TERMINATED'||agent.generation!==scope.generation||!task||task.agentId!==agent.id||
    task.state!=='RUNNING'||task.fence!==scope.fence||task.expiresAt<=clock())throw fail('STALE_FENCING_TOKEN');
  return agent;
 }
 async function guard(scope,resource,right){
  const state=await store.read(),agent=checked(state,scope);
  if(!agent.capabilities.includes(right==='R'?'read':'write'))throw fail('COLLAB_WORKSPACE_DENIED');
  const canonical=await authorize(Object.freeze({...scope}),resource,right);
  if(typeof canonical!=='string'||!resourceId.test(canonical))throw fail('COLLAB_RESOURCE_UNVERIFIED');
  return canonical;
 }
 function entry(state,scope){
  return state.workspaces?.find(w=>w.taskId===scope.taskId&&w.fence===scope.fence&&w.generation===scope.generation);
 }
 async function edit(scope,transition,verify){
  for(let retry=0;retry<16;retry++){
   await verify();
   const state=await store.read();checked(state,scope);
   const prior=entry(state,scope),base=prior?.index??index.newWorkspaceIndex(scope);
   const next=transition(base);
   if(!next.event)return next;
   const updated=structuredClone(state);updated.workspaces??=[];
   if(!prior){if(updated.workspaces.length>=256)throw fail('COLLAB_WORKSPACE_LIMIT');
    updated.workspaces.push({taskId:scope.taskId,fence:scope.fence,generation:scope.generation,index:next.state});
   }else entry(updated,scope).index=next.state;
   updated.revision=state.revision+1;
   await verify();
   const status=await store.commit(state.revision,updated,next.event);
   if(status==='COMMITTED')return next;
   if(status!=='STATE_CONFLICT')throw fail(status);
  }
  throw fail('COLLAB_STATE_CONFLICT');
 }
 async function save(blob,snapshotId,verify){
  const manifest=await workspace.snapshot(blob,{guard:verify});
  await verify();await manifests.pin(snapshotId,manifest);
  return {snapshotId,hash:manifest.hash,size:manifest.size};
 }
 async function verifier(scope,resource,right,policyGuard=async()=>{}){
  await policyGuard();
  const canonical=await guard(scope,resource,right);
  return {canonical,verify:async()=>{await policyGuard();if(await guard(scope,resource,right)!==canonical)throw fail('COLLAB_RESOURCE_UNVERIFIED')}};
 }
 async function attach(scope,resource,{guard:policyGuard}={}){
  const {canonical,verify}=await verifier(scope,resource,'R',policyGuard);
  const state=await store.read();checked(state,scope);
  const prior=entry(state,scope)?.index;
  if(prior&&index.inspect(prior,canonical)){await verify();return index.inspect(prior,canonical)}
  const blob=await observe(Object.freeze({...scope}),resource,canonical);
  await verify();
  if(blob!==null&&!(blob instanceof Blob))throw fail('COLLAB_RESOURCE_UNVERIFIED');
  const base=blob===null?null:await save(blob,crypto.randomUUID(),verify);
  return (await edit(scope,s=>index.attach(s,{expected:s.revision,resource:canonical,base}),verify)).state.entries.find(e=>e.resource===canonical);
 }
 async function stage(scope,{resource,operationId,kind,before,blob,expected,guard:policyGuard}){
  if(!uuid.test(operationId||'')||!['CREATE','UPDATE','DELETE'].includes(kind)||!Number.isSafeInteger(expected)||
     (kind==='DELETE'?blob!==null:!(blob instanceof Blob)))throw fail('COLLAB_WORKSPACE_INVALID');
  const {canonical,verify}=await verifier(scope,resource,kind==='DELETE'?'D':kind==='CREATE'?'WX':'W',policyGuard);
  const state=await store.read();checked(state,scope);
  if(!entry(state,scope)?.index.entries.some(e=>e.resource===canonical))throw fail('COLLAB_WORKSPACE_NOT_ATTACHED');
  // The operation UUID is also its immutable snapshot ID. A retry is safe;
  // changed bytes under the same UUID fail pinning rather than overwrite it.
  const after=kind==='DELETE'?null:await save(blob,operationId,verify);
  const next=await edit(scope,s=>index.stage(s,{expected,operationId,resource:canonical,kind,before,after}),verify);
  return next.receipt;
 }
 async function* read(scope,resource,{guard:policyGuard,version}={}){
  const {canonical,verify}=await verifier(scope,resource,'R',policyGuard);
  const state=await store.read();checked(state,scope);
  const current=entry(state,scope)?.index.entries.find(e=>e.resource===canonical)?.current;
  if(!current)throw fail('COLLAB_WORKSPACE_NOT_FOUND');
  if(version!==undefined&&current.hash!==version)throw fail('COLLAB_WORKSPACE_VERSION_CONFLICT');
  const manifest=await manifests.get(current.snapshotId);
  if(!manifest||manifest.hash!==current.hash||manifest.size!==current.size)throw fail('COLLAB_CONTENT_CORRUPT');
  yield* workspace.read(manifest,{guard:verify});
 }
 async function inspect(scope,resource,{guard:policyGuard}={}){
  const {canonical,verify}=await verifier(scope,resource,'R',policyGuard);
  const state=await store.read();checked(state,scope);await verify();
  const w=entry(state,scope)?.index;
  return {revision:w?.revision??0,entry:w?index.inspect(w,canonical):null};
 }
 return Object.freeze({attach,stage,read,inspect});
}
