// Public registry / validation Task. SubCore callers import this API; all values
// come from MainCore. Provider/account restrictions can only lower these limits.
import {PROFILE_VERSION,PROFILE_LEVELS,DEFAULT_PROFILE,MODEL_MODES,CHAT_POLICY,PROFILE_PARAMETERS,PROFILE_ERRORS} from './ai-main-core.mjs';
import {capResource,resourceDomains} from './resource-policy-linker.mjs';
export {PROFILE_VERSION,PROFILE_LEVELS,DEFAULT_PROFILE,MODEL_MODES,CHAT_POLICY,PROFILE_PARAMETERS,PROFILE_ERRORS};
export const fault=code=>Object.assign(new Error(code),{code});
export const byteSize=value=>new TextEncoder().encode(typeof value==='string'?value:JSON.stringify(value)).byteLength;
export const validModelId=value=>typeof value==='string'&&value.length<=CHAT_POLICY.maxModelIdLength&&/^[A-Za-z0-9_.:-]+$/.test(value);
export const isByok=mode=>['luna','sol','custom'].includes(mode);
// One explicit authority decision for the composer. Having a stored key is
// never enough to turn Web or a paused/None model into a BYOK model.
export function attachmentSendMode(config,credential){
 if(config?.model==='none')return 'LOCAL_NONE';
 if(config?.model==='web')return 'LOCAL_WEB';
 if(!isByok(config?.model))throw fault(PROFILE_ERRORS.invalidModel);
 if(typeof credential!=='string'||!credential.trim())return 'REBIND';
 return 'BYOK';
}

export function resolveProfile(level=DEFAULT_PROFILE,{provider={},account={},storageFreeBytes}={}){
 const i=PROFILE_LEVELS.indexOf(level);
 if(i<0)throw fault(PROFILE_ERRORS.invalid);
 const limits={},clamps={};
 for(const d of PROFILE_PARAMETERS){
  const target=d.values[i], restrictions=Object.create(null);
  if(Object.hasOwn(provider,d.id))restrictions.PROVIDER_LIMIT=provider[d.id];
  if(Object.hasOwn(account,d.id))restrictions.ACCOUNT_LIMIT=account[d.id];
  const cap=capResource(target,d.hardLimit,restrictions);
  limits[d.id]=cap.effective;
  if(target===null||cap.effective<target)clamps[d.id]=Object.freeze({
   target,effective:cap.effective,reason:cap.effective<d.hardLimit?'PROVIDER_OR_ACCOUNT_LIMIT':'SYSTEM_LIMIT',bindings:cap.bindings});
 }
 return Object.freeze({level,version:PROFILE_VERSION,limits:Object.freeze(limits),clamps:Object.freeze(clamps),domains:resourceDomains(limits,{storageFreeBytes})});
}
// The room profile is the upper bound for an agent-created collaboration tree.
// Explicit narrower profiles remain valid; model-selected escalation does not.
export function resolveCollabRoomProfile(roomLevel,requested){
 const origin=PROFILE_LEVELS.indexOf(roomLevel);
 if(origin<0)throw fault(PROFILE_ERRORS.invalid);
 const level=requested??roomLevel,i=PROFILE_LEVELS.indexOf(level);
 if(i<0)throw fault(PROFILE_ERRORS.invalid);
 if(i>origin)throw fault('COLLAB_PROFILE_ESCALATION_DENIED');
 return level;
}
export function normalizeConfig(raw={}){
 const model=raw.model??CHAT_POLICY.defaultMode;
 if(!MODEL_MODES.includes(model))throw fault(PROFILE_ERRORS.invalidModel);
 if(raw.profileVersion!=null&&!['2',PROFILE_VERSION].includes(raw.profileVersion))throw fault(PROFILE_ERRORS.version);
 const profile=resolveProfile(raw.profileLevel??DEFAULT_PROFILE);
 // Preserve legacy explicit opt-out and its encrypted credential. Only the
 // dormant model metadata is kept in the ordinary encrypted room configuration.
 const paused=raw.replies===false&&model!=='none';
 const dormant=paused?model:raw.dormantModel;
 const mode=paused?'none':model;
 const modelId=mode==='custom'?raw.modelId??'':CHAT_POLICY.models[mode]??(mode==='web'?raw.modelId??'':'');
 if(mode==='custom'&&!validModelId(modelId))throw fault(PROFILE_ERRORS.invalidModel);
 return {model:mode,modelId,profileLevel:profile.level,profileVersion:profile.version,
  revision:Number.isSafeInteger(raw.revision)&&raw.revision>=0?raw.revision:0,
  updatedAt:typeof raw.updatedAt==='string'?raw.updatedAt:null,
  ...(mode==='none'&&MODEL_MODES.includes(dormant)&&dormant!=='none'?{dormantModel:dormant,dormantModelId:paused?raw.modelId??'':raw.dormantModelId??''}:{})};
}
export function profileSnapshot({taskId,actorId,roomId,modelId,modelMode=null,profileLevel=DEFAULT_PROFILE,createdAt=new Date().toISOString(),provider,account}){
 const p=resolveProfile(profileLevel,{provider,account});
 return Object.freeze({taskId,actorId,roomId,modelId,modelMode,profileLevel:p.level,profileVersion:p.version,effectiveLimits:p.limits,clamps:p.clamps,createdAt});
}
export function remainingMs(snapshot,now=Date.now()){
 return Math.max(0,Date.parse(snapshot.createdAt)+snapshot.effectiveLimits.taskMs-now);
}
export function assertRequestSize(value,limit){
 const bytes=byteSize(value);if(bytes>limit)throw fault(PROFILE_ERRORS.request);return bytes;
}
