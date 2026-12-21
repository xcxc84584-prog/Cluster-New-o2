// Deterministic staging metadata only. The trusted host supplies canonical
// resource IDs and verified baseline snapshots, persists via CAS and pins
// content before committing. This module never authorizes or performs I/O.
import {digest} from '../stream/core.mjs';
import {netOperations} from './clearing.mjs';
const fail=code=>{throw Object.assign(Error(code),{code})};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const ref=x=>x&&id(x.snapshotId)&&hash(x.hash)&&Number.isSafeInteger(x.size)&&x.size>=0;
const same=(a,b)=>a===null||b===null?a===b:a.snapshotId===b.snapshotId&&a.hash===b.hash&&a.size===b.size;
function snapshot(value){
 if(value===null)return null;
 if(!ref(value))fail('COLLAB_MANIFEST_INVALID');
 return {snapshotId:value.snapshotId,hash:value.hash,size:value.size};
}
function lookup(s,resource){
 if(!id(resource))fail('COLLAB_RESOURCE_UNVERIFIED');
 return s.entries.find(e=>e.resource===resource);
}
export function newWorkspaceIndex({actorId,treeId,agentId}){
 if(!id(actorId)||!id(treeId)||!id(agentId))fail('COLLAB_WORKSPACE_INVALID');
 return {schema:1,actorId,treeId,agentId,revision:0,entries:[],operations:[]};
}
export function inspect(state,resource){
 const entry=lookup(state,resource);
 return entry?structuredClone(entry):null;
}
export function list(state,{includeDeleted=false}={}){
 return structuredClone(state.entries.filter(e=>includeDeleted||e.current!==null));
}
// An attach records the original observation once (null is absence, not an
// empty file). Re-attaching cannot reset a pending workspace version.
export function attach(state,{expected,resource,base}){
 if(state.revision!==expected)fail('COLLAB_STATE_CONFLICT');
 const value=snapshot(base),prior=lookup(state,resource);
 if(prior){
  if(!same(prior.base,value))fail('COLLAB_WORKSPACE_BASE_CONFLICT');
  return {state:structuredClone(state),event:null};
 }
 if(state.entries.length>=256)fail('COLLAB_WORKSPACE_LIMIT');
 const s=structuredClone(state);
 s.entries.push({resource,base:value,current:value,lastOperation:null});
 s.revision++;
 return {state:s,event:{type:'WORKSPACE_ATTACHED',resource,revision:s.revision}};
}
// Operation IDs are stable across retries; expected revision prevents lost
// updates while the before hash prevents conflicting writes to one resource.
export function stage(state,{expected,operationId,resource,kind,before,after}){
 if(!id(operationId)||!id(resource)||!['CREATE','UPDATE','DELETE'].includes(kind))fail('COLLAB_WORKSPACE_INVALID');
 if(kind==='CREATE'?before!==null:!hash(before))fail('COLLAB_MANIFEST_INVALID');
 const next=snapshot(after);
 if(kind==='DELETE'?next!==null:next===null)fail('COLLAB_MANIFEST_INVALID');
 const fingerprint=digest(JSON.stringify({resource,kind,before,after:next}));
 const replay=state.operations.find(o=>o.id===operationId);
 if(replay){
  if(replay.fingerprint!==fingerprint)fail('IDEMPOTENCY_CONFLICT');
  return {state:structuredClone(state),event:null,receipt:structuredClone(replay.receipt)};
 }
 if(state.revision!==expected)fail('COLLAB_STATE_CONFLICT');
 if(state.operations.length>=1024)fail('COLLAB_WORKSPACE_LIMIT');
 const entry=lookup(state,resource);
 if(!entry)fail('COLLAB_WORKSPACE_NOT_ATTACHED');
 if((entry.current?.hash??null)!==before)fail('COLLAB_WORKSPACE_VERSION_CONFLICT');
 const s=structuredClone(state),mutable=lookup(s,resource);
 const operation={id:operationId,resource,kind,before,after:next?.hash??null,
  ...(mutable.lastOperation?{predecessor:mutable.lastOperation}:{})};
 const receipt={operationId,resource,kind,revision:s.revision+1,hash:operation.after};
 s.operations.push({...operation,fingerprint,receipt,snapshot:next});
 mutable.current=next;mutable.lastOperation=operationId;s.revision++;
 return {state:s,event:{type:'WORKSPACE_'+kind,resource,operationId,revision:s.revision},receipt};
}
// No snapshot identifiers or internal receipts escape into Clearing's strict
// operation schema. The immutable snapshots remain pinned by the host.
export function clearingPlan(state,{protectedInputs=[]}={}){
 const lineage=state.operations.map(({fingerprint,receipt,snapshot,...operation})=>operation);
 return netOperations(lineage,{protectedInputs});
}
