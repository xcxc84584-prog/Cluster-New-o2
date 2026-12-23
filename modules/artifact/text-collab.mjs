// Text Plugin Collab & Free-Plan Runtime Optimization primitives (S6 & S7: PRD-31..35, 38, 39)
// Ensures Text bodies never enter Collab Runtime Snapshots (900,000-byte limit),
// edits flow through immutable settlements with CAS merge & fencing tokens, and
// lease renewals are separated from full-state commits.
import {TEXT_PLUGIN_POLICY,COLLAB_FACTOR} from '../core/ai-main-core.mjs';
import {createLocatedError} from './text-security.mjs';
const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const nonnegative=v=>Number.isSafeInteger(v)&&v>=0;

/**
 * Check a lease / fencing token before accepting any collaborative mutation (PRD-34).
 */
export function verifyLeaseFence({lease,currentFence,now=Date.now()}={}){
 if(!lease||!validId(lease.agentId)||!Number.isSafeInteger(lease.fence)||lease.fence<1||!Number.isSafeInteger(currentFence)||currentFence<1||!Number.isSafeInteger(now)||!Number.isSafeInteger(lease.expiresAt)){
  throw createLocatedError('COLLAB_LEASE_INVALID','modules/artifact/text-collab.mjs:verifyLeaseFence','Invalid lease or fencing token');
 }
 if(lease.revoked===true){
  throw createLocatedError('COLLAB_LEASE_REVOKED','modules/artifact/text-collab.mjs:verifyLeaseFence','Lease has been revoked');
 }
 if(lease.expiresAt<=now){
  throw createLocatedError('COLLAB_LEASE_EXPIRED','modules/artifact/text-collab.mjs:verifyLeaseFence','Lease expired; renew before committing');
 }
 if(lease.fence!==currentFence){
  throw createLocatedError('COLLAB_FENCE_STALE','modules/artifact/text-collab.mjs:verifyLeaseFence',`Stale fencing token ${lease.fence} != current ${currentFence}`);
 }
 return true;
}

/**
 * Separate lightweight Lease Renewal from heavy full-state snapshot commits (PRD-38).
 */
export function renewLeaseLightweight(lease,{ttlMs=60000,now=Date.now()}={}){
 const {min,max}=COLLAB_FACTOR.leaseSeconds;
 if(!Number.isSafeInteger(ttlMs)||ttlMs<min*1000||ttlMs>max*1000)throw createLocatedError('COLLAB_LEASE_INVALID','modules/artifact/text-collab.mjs:renewLeaseLightweight','Invalid lease duration');
 if(!lease||lease.revoked===true){
  throw createLocatedError('COLLAB_LEASE_REVOKED','modules/artifact/text-collab.mjs:renewLeaseLightweight','Cannot renew revoked lease');
 }
 if(lease.expiresAt<=now){
  throw createLocatedError('COLLAB_LEASE_EXPIRED','modules/artifact/text-collab.mjs:renewLeaseLightweight','Cannot renew expired lease without re-acquiring fence');
 }
 verifyLeaseFence({lease,currentFence:lease.fence,now});
 return Object.freeze({
  ...lease,
  renewedAt:now,
  expiresAt:now+ttlMs,
  renewalCount:(lease.renewalCount??0)+1,
 });
}

/**
 * Create an immutable Settlement record for a Text byte-range edit (PRD-31).
 * Stores references/hashes only — large content lives in Artifact Chunk Store.
 */
export function createTextSettlement({
 artifactId,
 baseRevision,
 agentId,
 fence,
 offset,
 deleteLength,
 insertRef,
 insertLength,
 operationId=crypto.randomUUID(),
 now=Date.now(),
}){
 if(!validId(artifactId)||!validId(agentId)||!validId(operationId)||!nonnegative(baseRevision)||!nonnegative(fence)||fence<1||!nonnegative(offset)||!nonnegative(deleteLength)||!nonnegative(insertLength)||offset+deleteLength>TEXT_PLUGIN_POLICY.maxFileBytes||insertLength>TEXT_PLUGIN_POLICY.maxFileBytes||(insertLength>0?!validId(insertRef):insertRef!=null)){
  throw createLocatedError('COLLAB_INVALID_SETTLEMENT','modules/artifact/text-collab.mjs:createTextSettlement','Invalid settlement fields');
 }
 return Object.freeze({
  schema:1,
  settlement_id:'stl_'+crypto.randomUUID().replaceAll('-',''),
  operation_id:operationId,
  artifact_id:artifactId,
  base_revision:baseRevision,
  agent_id:agentId,
  fence,
  range:Object.freeze({offset,delete_length:deleteLength,insert_length:insertLength}),
  insert_ref:insertRef||null,
  status:'PENDING',
  created_at:new Date(now).toISOString(),
 });
}

// Shared interval planner. Input ranges are against one verified baseline;
// insertion occupies its anchor, deletion its half-open range. Native WPS merge
// can discard byte-identical changes, but distinct competing insertions conflict.
export function compactTextRanges(edits,{identical=()=>false}={}){
 const ordered=[...edits].sort((a,b)=>a.range.offset-b.range.offset||b.range.delete_length-a.range.delete_length);
 const accepted=[],conflicts=[];
 for(const edit of ordered){
  const prev=accepted.at(-1);
  if(prev){
   const a=prev.range,b=edit.range;
   const overlaps=a.offset===b.offset||a.offset+Math.max(1,a.delete_length)>b.offset;
   if(overlaps){if(!identical(prev,edit))conflicts.push({prior:prev,edit});continue}
  }
  accepted.push(edit);
 }
 return {accepted,conflicts};
}

/** Compaction is not authority. A caller must supply the verified artifact,
 * revision and current fence; future/stale fences and changed replay IDs fail. */
export function compactSettlements(settlements,{artifactId=settlements?.[0]?.artifact_id,currentRevision,currentFence,now=Date.now()}={}){
 if(!Array.isArray(settlements)||settlements.length>1024||!validId(artifactId)||!nonnegative(currentRevision)||!nonnegative(currentFence)||currentFence<1)
  throw createLocatedError('COLLAB_INVALID_SETTLEMENT','modules/artifact/text-collab.mjs:compactSettlements','Invalid transaction scope');
 const seenOps=new Map(),eligible=[],conflicts=[];
 const conflict=(s,code,reason)=>conflicts.push(Object.freeze({settlement_id:s?.settlement_id??null,code,reason}));
 for(const stl of settlements){
  const r=stl?.range;
  if(stl?.schema!==1||stl.status!=='PENDING'||!validId(stl.operation_id)||!validId(stl.settlement_id)||!validId(stl.agent_id)||!r||
     !nonnegative(r.offset)||!nonnegative(r.delete_length)||!nonnegative(r.insert_length)||r.offset+r.delete_length>TEXT_PLUGIN_POLICY.maxFileBytes||r.insert_length>TEXT_PLUGIN_POLICY.maxFileBytes||
     (r.insert_length>0?!validId(stl.insert_ref):stl.insert_ref!==null)){
   conflict(stl,'COLLAB_INVALID_SETTLEMENT','Malformed immutable settlement');continue;
  }
  if(stl.artifact_id!==artifactId){conflict(stl,'COLLAB_ARTIFACT_SCOPE_MISMATCH','Settlement belongs to a different artifact');continue;}
  const fingerprint=JSON.stringify([stl.artifact_id,stl.base_revision,stl.agent_id,stl.fence,r.offset,r.delete_length,r.insert_length,stl.insert_ref]);
  if(seenOps.has(stl.operation_id)){if(seenOps.get(stl.operation_id)!==fingerprint)conflict(stl,'IDEMPOTENCY_CONFLICT','Operation ID reused with changed content');continue}
  seenOps.set(stl.operation_id,fingerprint);
  if(stl.base_revision!==currentRevision){conflict(stl,'ARTIFACT_REVISION_CONFLICT','Settlement baseline changed');continue;}
  if(stl.fence!==currentFence){conflict(stl,'COLLAB_FENCE_STALE','Settlement fence does not match authority');continue;}
  eligible.push(stl);
 }
 const planned=compactTextRanges(eligible);
 for(const {prior,edit} of planned.conflicts)conflict(edit,'COLLAB_RANGE_CONFLICT','Overlaps settlement '+prior.settlement_id);
 const ordered=planned.accepted.reverse();
 return Object.freeze({
  transaction_id:'tx_'+crypto.randomUUID().replaceAll('-',''),artifact_id:artifactId,
  base_revision:currentRevision,next_revision:conflicts.length===0&&ordered.length>0?currentRevision+1:currentRevision,
  status:conflicts.length>0?'CONFLICT':ordered.length>0?'READY':'NOOP',
  operations:Object.freeze(ordered.map(s=>s.operation_id)),settlements:Object.freeze(ordered),conflicts:Object.freeze(conflicts),
  created_at:new Date(now).toISOString(),
 });
}

// Runtime model context is a separate bounded domain. Artifact/workspace
// transaction metadata must contain only references, not plaintext or bytes.
// Enforce at both actual runtime store ports before encryption or SQL.
export function assertRuntimeReferencePayload(state){
 if(!state||typeof state!=='object'||Array.isArray(state))throw createLocatedError('COLLAB_INVALID_RUNTIME','modules/artifact/text-collab.mjs:assertRuntimeReferencePayload','Runtime state must be an object');
 const forbidden=new Set(['text','content','chunks','blob','bytes','data','textChunks','draft','base64','insertBytes']);
 const reject=()=>{throw createLocatedError('COLLAB_SNAPSHOT_FORBIDDEN_PAYLOAD','modules/artifact/text-collab.mjs:assertRuntimeReferencePayload','Artifact payload must remain in content storage')};
 for(const key of forbidden)if(Object.hasOwn(state,key)&&state[key]!==undefined)reject();
 const stack=['artifact','artifacts','workspaces','settlements','transactions','events_delta'].filter(k=>state[k]!==undefined).map(k=>state[k]);
 const seen=new WeakSet();
 while(stack.length){
  const obj=stack.pop();if(obj===null||typeof obj!=='object')continue;
  if(seen.has(obj))continue;seen.add(obj);
  if(obj instanceof ArrayBuffer||ArrayBuffer.isView(obj)||obj instanceof Blob)reject();
  for(const [key,v] of Object.entries(obj)){if(forbidden.has(key)&&v!==undefined)reject();if(v!==null&&typeof v==='object')stack.push(v)}
 }
 return true;
}

/**
 * Standard/PRD-39 — Enforce bounded Collab Runtime Snapshot with reference-only
 * policy (never embeds Text content or large chunk maps inside the 900,000-byte snapshot).
 */
export function buildBoundedRuntimeSnapshot(state,{events=[],maxBytes=TEXT_PLUGIN_POLICY.collabSnapshotMaxBytes}={}){
 assertRuntimeReferencePayload(state);
 const sanitized={...state,events_delta:events.slice(-64)};
 assertRuntimeReferencePayload(sanitized);
 const encoded=new TextEncoder().encode(JSON.stringify(sanitized));
 if(encoded.byteLength>maxBytes){
  throw createLocatedError('COLLAB_SNAPSHOT_LIMIT','modules/artifact/text-collab.mjs:buildBoundedRuntimeSnapshot',`Snapshot size ${encoded.byteLength} exceeds ceiling ${maxBytes}`);
 }
 return Object.freeze({snapshot:sanitized,size_bytes:encoded.byteLength,max_bytes:maxBytes});
}
