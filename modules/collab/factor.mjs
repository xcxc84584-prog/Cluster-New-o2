// Owner-local configuration service; not a server-side capability or lease.
// Caller provides a trusted actor and serializes mutations with Web Locks.
import {COLLAB_FACTOR,COLLAB_PROFILE_FACTORS} from '../core/ai-main-core.mjs';
const fail=code=>Object.assign(new Error(code),{code});
export const factorKeys=Object.freeze(Object.keys(COLLAB_FACTOR));
const defaults=()=>Object.fromEntries(factorKeys.map(key=>[key,COLLAB_FACTOR[key].default]));
const NULLABLE_KEYS=new Set(['maxSubagents','maxAgentsPerTree','maxAgentDepth','maxChildAgents']);
export function validateFactors(values){
 if(!values||typeof values!=='object'||Array.isArray(values))throw fail('COLLAB_FACTOR_INVALID');
 const keys=Object.keys(values);
 if(keys.some(k=>!factorKeys.includes(k)))throw fail('COLLAB_FACTOR_INVALID');
 const normalized={...values};
 if(!Object.hasOwn(normalized,'maxSubagents')){
  if(keys.length!==factorKeys.length-1)throw fail('COLLAB_FACTOR_INVALID');
  normalized.maxSubagents=Number.isSafeInteger(normalized.maxAgentsPerTree)?Math.max(1,normalized.maxAgentsPerTree-1):COLLAB_FACTOR.maxSubagents.default;
 }else if(keys.length!==factorKeys.length){
  throw fail('COLLAB_FACTOR_INVALID');
 }
 for(const key of factorKeys){
  const n=normalized[key],spec=COLLAB_FACTOR[key];
  if(n===null&&NULLABLE_KEYS.has(key))continue;
  if(!Number.isSafeInteger(n)||n<spec.min||n>spec.max)throw fail('COLLAB_FACTOR_INVALID');
 }
 const maxTotal=normalized.maxAgentsPerTree===null?Infinity:normalized.maxAgentsPerTree;
 if(normalized.maxConcurrentAgents>maxTotal||normalized.leaseSeconds<3*normalized.heartbeatSeconds){
  throw fail('COLLAB_FACTOR_INCOMPATIBLE');
 }
 return Object.freeze(normalized);
}
// The selected profile limits live subagents to 2^L (INF = null / no level cap).
// Depth and direct-child caps are removed (PRD 06, PRD 07); caller ceilings may
// only narrow subagent count, concurrency, or budget.
export function resolveProfileFactors(level,ceilings={}){
 if(!Object.hasOwn(COLLAB_PROFILE_FACTORS,level))throw fail('COLLAB_FACTOR_INVALID');
 if(!ceilings||typeof ceilings!=='object'||Array.isArray(ceilings)||Object.keys(ceilings).some(key=>!factorKeys.includes(key)))throw fail('COLLAB_FACTOR_INVALID');
 const preset=COLLAB_PROFILE_FACTORS[level];
 let maxSubagents=preset.maxSubagents;
 if(Object.hasOwn(ceilings,'maxSubagents')&&ceilings.maxSubagents!==null){
  const c=ceilings.maxSubagents;
  if(!Number.isSafeInteger(c)||c<COLLAB_FACTOR.maxSubagents.min)throw fail('COLLAB_FACTOR_INVALID');
  maxSubagents=maxSubagents===null?c:Math.min(maxSubagents,c);
 }
 if(Object.hasOwn(ceilings,'maxAgentsPerTree')&&ceilings.maxAgentsPerTree!==null){
  const c=ceilings.maxAgentsPerTree;
  if(!Number.isSafeInteger(c)||c<1)throw fail('COLLAB_FACTOR_INVALID');
  const fromTree=Math.max(1,c-1);
  maxSubagents=maxSubagents===null?fromTree:Math.min(maxSubagents,fromTree);
 }
 const maxAgentsPerTree=maxSubagents===null?null:maxSubagents+1;
 const pickInt=(key)=>{
  const spec=COLLAB_FACTOR[key];
  const rawPreset=preset[key];
  const hasCeil=Object.hasOwn(ceilings,key)&&ceilings[key]!==null;
  const ceiling=hasCeil?ceilings[key]:spec.max;
  if(!Number.isSafeInteger(ceiling)||ceiling<spec.min)throw fail('COLLAB_FACTOR_INVALID');
  return Math.min(rawPreset??spec.max,spec.max,ceiling);
 };
 const maxConcurrentAgents=Math.min(pickInt('maxConcurrentAgents'),maxAgentsPerTree??COLLAB_FACTOR.maxConcurrentAgents.max);
 const values={
  maxSubagents,
  maxAgentDepth:null,
  maxChildAgents:null,
  maxAgentsPerTree,
  maxConcurrentAgents,
  treeTokenBudget:pickInt('treeTokenBudget'),
  heartbeatSeconds:pickInt('heartbeatSeconds'),
  leaseSeconds:pickInt('leaseSeconds'),
 };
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
   return {...state,values:validateFactors(state.values)};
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
