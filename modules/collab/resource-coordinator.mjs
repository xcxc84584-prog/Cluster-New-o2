// Domain-only resource arbitration. physicalRoot must be resolved by a trusted
// mount identity resolver. This is NOT a browser file writer or a live lock.
const fail=code=>{throw Object.assign(Error(code),{code})};
const modes=new Set(['READ','PROTECTION','WRITE','MERGE']);
const id=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(x);
function normalize(resource){
 if(!resource||!id(resource.physicalRoot)||!Array.isArray(resource.path)||resource.path.some(p=>typeof p!=='string'||!p||p==='.'||p==='..'||/[\\/\u0000-\u001f]/.test(p)))fail('COLLAB_RESOURCE_UNVERIFIED');
 // Conservative for case/Unicode-insensitive devices. The trusted resolver
 // must additionally identify mount aliases and renamed physical roots.
 return {physicalRoot:resource.physicalRoot,path:resource.path.map(p=>p.normalize('NFC').toLowerCase())};
}
function overlaps(a,b){return a.physicalRoot===b.physicalRoot&&a.path.slice(0,Math.min(a.path.length,b.path.length)).every((p,i)=>p===b.path[i])}
const conflicts=(a,b)=>a==='MERGE'||b==='MERGE'||a==='WRITE'||b==='WRITE';
export const createResources=()=>({schema:1,revision:0,lastFence:0,locks:[]});
const edit=(s,revision)=>{if(s.revision!==revision)fail('COLLAB_STATE_CONFLICT');return structuredClone(s)};
function done(s,event){s.revision++;return {state:s,event:{...event,revision:s.revision}}}
export function acquire(state,{expected,lockId,ownerId,transactionId=null,mode,resources,now,leaseMs}){
 const s=edit(state,expected);
 if(!id(lockId)||!id(ownerId)||!modes.has(mode)||!Array.isArray(resources)||!resources.length||
    !Number.isSafeInteger(now)||!Number.isSafeInteger(leaseMs)||leaseMs<1||!Number.isSafeInteger(now+leaseMs)||
    (mode==='MERGE'&&!id(transactionId)))fail('COLLAB_LOCK_INVALID');
 if(s.locks.some(l=>l.id===lockId))fail('COLLAB_ID_CONFLICT');
 const wanted=resources.map(normalize);
 for(const existing of s.locks){
  if(!existing.resources.some(a=>wanted.some(b=>overlaps(a,b))))continue;
  if(existing.status==='UNKNOWN'||existing.expiresAt<=now)fail('COLLAB_RECOVERY_REQUIRED');
  // Only the same transaction's own protection may coexist with its merge.
  if(mode==='MERGE'&&existing.mode==='PROTECTION'&&existing.transactionId===transactionId&&existing.ownerId===ownerId)continue;
  if(conflicts(mode,existing.mode))fail('COLLAB_LOCK_BLOCKED');
 }
 if(s.lastFence===Number.MAX_SAFE_INTEGER)fail('COLLAB_FENCE_EXHAUSTED');
 const lock={id:lockId,ownerId,transactionId,mode,resources:wanted,expiresAt:now+leaseMs,fence:++s.lastFence,status:'ACTIVE'};
 s.locks.push(lock);return done(s,{type:'LOCK_ACQUIRED',lockId,fence:lock.fence,mode});
}
function holder(s,{lockId,ownerId,fence,now}){
 const lock=s.locks.find(l=>l.id===lockId);
 if(!lock||lock.ownerId!==ownerId||lock.fence!==fence||lock.expiresAt<=now||lock.status!=='ACTIVE')fail('STALE_FENCING_TOKEN');
 return lock;
}
export function validateWriter(state,certificate,resource){
 const l=holder(state,certificate),r=normalize(resource);
 if(!['WRITE','MERGE'].includes(l.mode)||!l.resources.some(x=>x.physicalRoot===r.physicalRoot&&x.path.length<=r.path.length&&x.path.every((p,i)=>p===r.path[i])))fail('COLLAB_WRITE_DENIED');
 return true;
}
export function renew(state,{expected,leaseMs,...certificate}){
 const s=edit(state,expected),l=holder(s,certificate);
 if(!Number.isSafeInteger(leaseMs)||leaseMs<1||!Number.isSafeInteger(certificate.now+leaseMs))fail('COLLAB_LOCK_INVALID');
 l.expiresAt=certificate.now+leaseMs;return done(s,{type:'LOCK_RENEWED',lockId:l.id});
}
export function release(state,{expected,writerStopped,...certificate}){
 const s=edit(state,expected),l=holder(s,certificate);
 if(['WRITE','MERGE'].includes(l.mode)&&writerStopped!==true)fail('COLLAB_RECOVERY_REQUIRED');
 s.locks=s.locks.filter(x=>x!==l);return done(s,{type:'LOCK_RELEASED',lockId:l.id});
}
export function recoverExpired(state,{expected,lockId,now,lifeCheckMissed,writerStopped,verifiedOutcome}){
 const s=edit(state,expected),l=s.locks.find(x=>x.id===lockId);
 if(!l)return {state:structuredClone(state),event:null};
 if(l.expiresAt>now||lifeCheckMissed!==true)fail('COLLAB_TAKEOVER_UNSAFE');
 if(['WRITE','MERGE'].includes(l.mode)&&!(writerStopped===true&&verifiedOutcome===true)){
  if(l.status==='UNKNOWN')return {state:structuredClone(state),event:null};
  l.status='UNKNOWN';return done(s,{type:'MERGE_RECOVERY_REQUIRED',lockId});
 }
 s.locks=s.locks.filter(x=>x!==l);return done(s,{type:'RESOURCE_RECLAIMED',lockId});
}
