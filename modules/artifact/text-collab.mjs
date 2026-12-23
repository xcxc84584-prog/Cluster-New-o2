// Text Plugin Collab & Free-Plan Runtime Optimization primitives (S6 & S7: PRD-31..35, 38, 39)
// Ensures Text bodies never enter Collab Runtime Snapshots (900,000-byte limit),
// edits flow through immutable settlements with CAS merge & fencing tokens, and
// lease renewals are separated from full-state commits.
import {TEXT_PLUGIN_POLICY} from '../core/ai-main-core.mjs';
import {createLocatedError} from './text-security.mjs';

/**
 * Check a lease / fencing token before accepting any collaborative mutation (PRD-34).
 */
export function verifyLeaseFence({lease,currentFence=0,now=Date.now()}={}){
 if(!lease||typeof lease.agentId!=='string'||!Number.isSafeInteger(lease.fence)||!Number.isSafeInteger(lease.expiresAt)){
  throw createLocatedError('COLLAB_LEASE_INVALID','modules/artifact/text-collab.mjs:verifyLeaseFence','Invalid lease or fencing token');
 }
 if(lease.revoked===true){
  throw createLocatedError('COLLAB_LEASE_REVOKED','modules/artifact/text-collab.mjs:verifyLeaseFence','Lease has been revoked');
 }
 if(lease.expiresAt<=now){
  throw createLocatedError('COLLAB_LEASE_EXPIRED','modules/artifact/text-collab.mjs:verifyLeaseFence','Lease expired; renew before committing');
 }
 if(lease.fence<currentFence){
  throw createLocatedError('COLLAB_FENCE_STALE','modules/artifact/text-collab.mjs:verifyLeaseFence',`Stale fencing token ${lease.fence} < current ${currentFence}`);
 }
 return true;
}

/**
 * Separate lightweight Lease Renewal from heavy full-state snapshot commits (PRD-38).
 */
export function renewLeaseLightweight(lease,{ttlMs=60000,now=Date.now()}={}){
 if(!lease||lease.revoked===true){
  throw createLocatedError('COLLAB_LEASE_REVOKED','modules/artifact/text-collab.mjs:renewLeaseLightweight','Cannot renew revoked lease');
 }
 if(lease.expiresAt<=now){
  throw createLocatedError('COLLAB_LEASE_EXPIRED','modules/artifact/text-collab.mjs:renewLeaseLightweight','Cannot renew expired lease without re-acquiring fence');
 }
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
 if(!artifactId||!Number.isSafeInteger(baseRevision)||baseRevision<0||!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(deleteLength)||deleteLength<0||!Number.isSafeInteger(insertLength)||insertLength<0){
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

function rangesOverlap(a,b){
 const aStart=a.offset,aEnd=a.offset+Math.max(1,a.delete_length);
 const bStart=b.offset,bEnd=b.offset+Math.max(1,b.delete_length);
 if(a.delete_length===0&&b.delete_length===0)return aStart===bStart;
 return aStart<bEnd&&bStart<aEnd;
}

/**
 * Compact multiple non-conflicting settlement records into one ordered transaction (PRD-32).
 * Deduplicates by operation_id (PRD-35) and rejects overlapping byte ranges (PRD-33).
 */
export function compactSettlements(settlements,{currentRevision,currentFence=0,now=Date.now()}={}){
 const seenOps=new Set();
 const accepted=[];
 const conflicts=[];
 for(const stl of settlements){
  if(seenOps.has(stl.operation_id))continue;
  seenOps.add(stl.operation_id);
  if(stl.base_revision!==currentRevision){
   conflicts.push(Object.freeze({settlement_id:stl.settlement_id,code:'ARTIFACT_REVISION_CONFLICT',reason:`base_revision ${stl.base_revision} != current ${currentRevision}`}));
   continue;
  }
  if(stl.fence<currentFence){
   conflicts.push(Object.freeze({settlement_id:stl.settlement_id,code:'COLLAB_FENCE_STALE',reason:`fence ${stl.fence} < current ${currentFence}`}));
   continue;
  }
  const overlaps=accepted.find(prev=>rangesOverlap(prev.range,stl.range));
  if(overlaps){
   conflicts.push(Object.freeze({settlement_id:stl.settlement_id,code:'COLLAB_RANGE_CONFLICT',reason:`Overlaps settlement ${overlaps.settlement_id}`}));
   continue;
  }
  accepted.push(stl);
 }
 // Preserve causal application order: descending offset so earlier offsets stay valid.
 const ordered=accepted.slice().sort((a,b)=>b.range.offset-a.range.offset);
 return Object.freeze({
  transaction_id:'tx_'+crypto.randomUUID().replaceAll('-',''),
  base_revision:currentRevision,
  next_revision:conflicts.length===0&&ordered.length>0?currentRevision+1:currentRevision,
  status:conflicts.length>0?'CONFLICT':ordered.length>0?'READY':'NOOP',
  operations:Object.freeze(ordered.map(s=>s.operation_id)),
  settlements:Object.freeze(ordered),
  conflicts:Object.freeze(conflicts),
  created_at:new Date(now).toISOString(),
 });
}

/**
 * Standard/PRD-39 — Enforce bounded Collab Runtime Snapshot with reference-only
 * policy (never embeds Text content or large chunk maps inside the 900,000-byte snapshot).
 */
export function buildBoundedRuntimeSnapshot(state,{events=[],maxBytes=TEXT_PLUGIN_POLICY.collabSnapshotMaxBytes}={}){
 if(!state||typeof state!=='object')throw createLocatedError('COLLAB_INVALID_RUNTIME','modules/artifact/text-collab.mjs:buildBoundedRuntimeSnapshot','Runtime state must be an object');
 const sanitized={...state,events_delta:events.slice(-64)};
 for(const forbidden of ['text','content','chunks','blob']){
  if(Object.hasOwn(sanitized,forbidden)&&sanitized[forbidden]!==undefined){
   throw createLocatedError('COLLAB_SNAPSHOT_FORBIDDEN_PAYLOAD','modules/artifact/text-collab.mjs:buildBoundedRuntimeSnapshot',`Text payload field "${forbidden}" must not be stored in Collab Runtime Snapshot`);
  }
 }
 const encoded=new TextEncoder().encode(JSON.stringify(sanitized));
 if(encoded.byteLength>maxBytes){
  throw createLocatedError('COLLAB_SNAPSHOT_LIMIT','modules/artifact/text-collab.mjs:buildBoundedRuntimeSnapshot',`Snapshot size ${encoded.byteLength} exceeds ceiling ${maxBytes}`);
 }
 return Object.freeze({snapshot:sanitized,size_bytes:encoded.byteLength,max_bytes:maxBytes});
}
