// Owner-local configuration service; not a server-side capability or lease.
// Caller provides a trusted actor and serializes mutations with Web Locks.
import {COLLAB_FACTOR,COLLAB_PROFILE_FACTORS} from '../core/ai-main-core.mjs';
const fail=code=>Object.assign(new Error(code),{code});
export const factorKeys=Object.freeze(Object.keys(COLLAB_FACTOR));
const defaults=()=>Object.fromEntries(factorKeys.map(key=>[key,COLLAB_FACTOR[key].default]));
export function validateFactors(values){
 if(!values||Object.keys(values).length!==factorKeys.length)throw fail('COLLAB_FACTOR_INVALID');
 for(const key of factorKeys){
  const n=values[key],spec=COLLAB_FACTOR[key];
  if(!Number.isSafeInteger(n)||n<spec.min||n>spec.max)throw fail('COLLAB_FACTOR_INVALID');
 }
 if(values.maxConcurrentAgents>values.maxAgentsPerTree||values.maxChildAgents>values.maxAgentsPerTree||
    values.leaseSeconds<3*values.heartbeatSeconds)throw fail('COLLAB_FACTOR_INCOMPATIBLE');
 return Object.freeze({...values});
}
// The selected profile is a preference ceiling. Authoritative caller-supplied
// limits may only lower it; never let a preference elevate system limits.
export function resolveProfileFactors(level,ceilings={}){
 if(!Object.hasOwn(COLLAB_PROFILE_FACTORS,level))throw fail('COLLAB_FACTOR_INVALID');
 if(!ceilings||typeof ceilings!=='object'||Array.isArray(ceilings)||Object.keys(ceilings).some(key=>!factorKeys.includes(key)))throw fail('COLLAB_FACTOR_INVALID');
 const preset=COLLAB_PROFILE_FACTORS[level],values={};
 for(const key of factorKeys){
  const spec=COLLAB_FACTOR[key],ceiling=Object.hasOwn(ceilings,key)?ceilings[key]:spec.max;
  if(!Number.isSafeInteger(ceiling)||ceiling<spec.min)throw fail('COLLAB_FACTOR_INVALID');
  values[key]=Math.min(preset[key]??spec.max,spec.max,ceiling);
 }
 values.maxConcurrentAgents=Math.min(values.maxConcurrentAgents,values.maxAgentsPerTree);
 values.maxChildAgents=Math.min(values.maxChildAgents,values.maxAgentsPerTree-1);
 if(values.maxAgentDepth===0||values.maxChildAgents===0)Object.assign(values,{maxAgentDepth:0,maxChildAgents:0,maxAgentsPerTree:1,maxConcurrentAgents:1});
 return validateFactors(values);
}
export function createFactorService({storage,actorId}){
 const key='cluster-o2:collab-factor:'+actorId;
 function read(){
  try{
   const raw=storage.getItem(key);
   if(raw===null)return {schema:1,revision:0,values:defaults()};
   const state=JSON.parse(raw);
   if(state.schema!==1||!Number.isSafeInteger(state.revision)||state.revision<0)throw Error();
   validateFactors(state.values);return state;
  }catch{throw fail('COLLAB_FACTOR_STORAGE_UNAVAILABLE');}
 }
 function execute(action,args,{guard,audit,owner,markMutation}){
  guard();const current=read();
  const info={scope:'local-account-device',revision:current.revision,values:current.values,schema:COLLAB_FACTOR,runtimeEnabled:false};
  if(action==='factor.list'||action==='factor.inspect')return info;
  if(action==='factor.get'){
   if(!factorKeys.includes(args.name))throw fail('COLLAB_FACTOR_INVALID');
   return {scope:info.scope,revision:info.revision,name:args.name,value:current.values[args.name],limits:COLLAB_FACTOR[args.name]};
  }
  if(!['factor.set','factor.reset','factor.validate'].includes(action))throw fail('MODE_NOT_IMPLEMENTED');
  const next={...current.values};
  if(action==='factor.reset'){
   if(args.scope!=='all'&&!factorKeys.includes(args.scope))throw fail('COLLAB_FACTOR_INVALID');
   Object.assign(next,args.scope==='all'?defaults():{[args.scope]:COLLAB_FACTOR[args.scope].default});
  }else{
   const changes=Object.entries(args).filter(([k])=>k!=='if-revision');
   if(!changes.length)throw fail('COLLAB_FACTOR_INVALID');
   for(const [k,v] of changes){
    if(!factorKeys.includes(k)||!/^\d{1,10}$/.test(v))throw fail('COLLAB_FACTOR_INVALID');
    next[k]=Number(v);
   }
  }
  validateFactors(next);
  if(action==='factor.validate')return {...info,proposed:next,valid:true};
  if(!owner)throw fail('COLLAB_FACTOR_OWNER_ONLY');
  if(args['if-revision']!==undefined&&(!/^\d{1,15}$/.test(args['if-revision'])||Number(args['if-revision'])!==current.revision))throw fail('COLLAB_FACTOR_VERSION_CONFLICT');
  if(factorKeys.every(k=>current.values[k]===next[k]))return info;
  if(current.revision>=Number.MAX_SAFE_INTEGER)throw fail('COLLAB_FACTOR_STORAGE_UNAVAILABLE');
  const state={schema:1,revision:current.revision+1,values:next};
  guard();audit({old_values:current.values,new_values:next,old_revision:current.revision,new_revision:state.revision});
  // Revalidate after durable audit/approval and immediately before mutation.
  guard();markMutation();
  try{storage.setItem(key,JSON.stringify(state));}catch{throw fail('COLLAB_FACTOR_STORAGE_UNAVAILABLE');}
  return {...info,revision:state.revision,values:next};
 }
 return Object.freeze({read,execute});
}
