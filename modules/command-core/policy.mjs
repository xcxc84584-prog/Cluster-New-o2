import {nodes,lineage,commandFor,DEFAULTS,LIMITS,fail} from './registry.mjs';
const modes=['AUTO','QUERY','DENY'];
const validSettings=s=>s&&Object.keys(DEFAULTS).every(k=>Number.isInteger(s[k])&&s[k]>=1&&s[k]<=LIMITS[k]);
export function createPolicy({storage,actorId}){
 const key='cluster-o2:commands:'+actorId;
 function read(){
  let raw;try{raw=storage.getItem(key);}catch{throw fail('POLICY_UNAVAILABLE');}
  if(raw===null)return {revision:0,rules:{},grants:[],settings:{...DEFAULTS}};
  try{
   const s=JSON.parse(raw);
   if(!Number.isSafeInteger(s.revision)||s.revision<0||!s.rules||Array.isArray(s.rules)||Object.entries(s.rules).some(([k,v])=>!nodes.includes(k)||!modes.includes(v))||!Array.isArray(s.grants)||s.grants.some(g=>!commandFor(g.command)||typeof g.scope!=='string')||!validSettings(s.settings))throw Error();
   return s;
  }catch{throw fail('POLICY_UNAVAILABLE');}
 }
 function update(fn){const s=read();fn(s);s.revision++;try{storage.setItem(key,JSON.stringify(s));}catch{throw fail('POLICY_UNAVAILABLE');}return s;}
 function effective(id,s=read()){
  if(!nodes.includes(id))throw fail('UNKNOWN_COMMAND');
  const a=lineage(id).map(k=>s.rules[k]).filter(Boolean);
  return a.includes('DENY')?'DENY':a.at(-1)||'AUTO';
 }
 // An always grant is scoped to the command, mount, path and executor; payload size is still enforced.
 const scope=r=>JSON.stringify([r.args.resource??null,r.args.path??null,r.args.executor??null,r.args.encoding??'utf8']);
 function allowed(r,s=read()){const state=effective(r.command,s);return state==='AUTO'||state==='QUERY'&&s.grants.some(g=>g.command===r.command&&g.scope===scope(r));}
 function setRule(id,mode,cascade=false){
  if(!nodes.includes(id)||!modes.includes(mode))throw fail('INVALID_ARGUMENT');
  return update(s=>{s.rules[id]=mode;if(cascade)for(const k of Object.keys(s.rules))if(k.startsWith(id+' '))delete s.rules[k];
   s.grants=s.grants.filter(g=>g.command!==id&&!g.command.startsWith(id+' '));});
 }
 function grant(r,revision){
  return update(s=>{if(s.revision!==revision||effective(r.command,s)==='DENY')throw fail('POLICY_CHANGED');
   if(!s.grants.some(g=>g.command===r.command&&g.scope===scope(r))){
    if(s.grants.length>=500)throw fail('GRANT_LIMIT');s.grants.push({command:r.command,scope:scope(r)});
   }});
 }
 function settings(s){if(!validSettings(s))throw fail('INVALID_ARGUMENT');return update(v=>{v.settings={limitMiB:s.limitMiB,timeoutSec:s.timeoutSec};});}
 return Object.freeze({read,effective,allowed,setRule,grant,settings,key});
}
