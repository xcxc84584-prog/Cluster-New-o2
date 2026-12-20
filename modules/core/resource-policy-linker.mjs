// Resource Policy Linker. Constraints are supplied only by trusted runtimes;
// this resolver does not grant permissions or accept limits from model input.
import {TRANSFER_POLICY,STORAGE_POLICY,RENDER_POLICY,PROFILE_ERRORS} from './ai-main-core.mjs';

export function capResource(target,hard,sources={}){
 const candidates=[{value:hard,source:'SYSTEM_LIMIT'}];
 if(target!==null)candidates.push({value:target,source:'PROFILE_LIMIT'});
 for(const [source,value] of Object.entries(sources)){
  if(!Number.isSafeInteger(value)||value<0)throw Object.assign(Error(PROFILE_ERRORS.invalid),{code:PROFILE_ERRORS.invalid});
  candidates.push({source,value});
 }
 const effective=Math.min(...candidates.map(x=>x.value));
 return Object.freeze({target,effective,bindings:Object.freeze(candidates.filter(x=>x.value===effective).map(x=>x.source))});
}

export function resourceDomains(limits,{storageFreeBytes}={}){
 const storage=Object.freeze({artifactFileBytes:Math.min(STORAGE_POLICY.artifactFileBytes,limits.artifactFileBytes),
  artifactRoomBytes:Math.min(STORAGE_POLICY.artifactRoomBytes,limits.artifactRoomBytes),artifactDocuments:STORAGE_POLICY.artifactDocuments});
 const ai=Object.freeze(Object.fromEntries(Object.entries(limits).filter(([key])=>!Object.hasOwn(storage,key))));
 const device=Number.isSafeInteger(storageFreeBytes)&&storageFreeBytes>=0
  ?{DEVICE_STORAGE:Math.max(0,storageFreeBytes-TRANSFER_POLICY.stagingReserveBytes)}:{};
 const stage=capResource(null,TRANSFER_POLICY.stageBytes,device);
 return Object.freeze({ai,storage,render:RENDER_POLICY,
  transfer:Object.freeze({...TRANSFER_POLICY,stageBytes:stage.effective,stageBindings:stage.bindings})});
}

export async function estimateStorageFree(storage=globalThis.navigator?.storage){
 try{
  const {quota,usage}=await storage.estimate();
  if(Number.isSafeInteger(quota)&&quota>=0&&Number.isSafeInteger(usage)&&usage>=0)return Math.max(0,quota-usage);
 }catch{}
 return undefined;
}
