import {getAllNodes,isExtensionCommandId,lineage,registeredCommandFor,canonical,DEFAULTS,LIMITS,fail} from './registry.mjs';
const modes=['AUTO','QUERY','DENY'];
// Inactive Artifact/Extension plugin rules are retained, never authorized; removing a plugin
// from the registry must not invalidate existing WPS preferences.
const recognizedRule=id=>getAllNodes().includes(id)||isExtensionCommandId(id)||/^artifact(?: [a-z0-9_-]+){0,2}$/.test(id);
const recognizedGrant=id=>Boolean(registeredCommandFor(id))||isExtensionCommandId(id)||/^artifact(?: [a-z0-9_-]+){2}$/.test(id);
const explicitConsentAuto=id=>registeredCommandFor(id)?.requiresConsent===true;
// Full mode is only discretionary. Explicit consent / owner-only / native
// execution and credential workflows must retain their original policy.
export function fullModeDelegable(id){
 const spec=registeredCommandFor(canonical(id));
 return Boolean(spec&&!spec.requiresConsent&&!spec.action?.startsWith('system.lps.')&&
  !spec.action?.startsWith('runtime.')&&!spec.action?.startsWith('factor.')&&
  !spec.action?.startsWith('remoteArtifact.')&&!spec.action?.startsWith('merge.')&&
  !spec.action?.startsWith('agent.')&&!spec.action?.startsWith('mindmap.permission.'));
}
const validSettings=s=>s&&Object.keys(DEFAULTS).every(k=>Number.isInteger(s[k])&&s[k]>=1&&s[k]<=LIMITS[k]);
export function createPolicy({storage,actorId}){
 const key='cluster-o2:commands:'+actorId;
 function read(){
  let raw;try{raw=storage.getItem(key);}catch{throw fail('POLICY_UNAVAILABLE');}
  if(raw===null)return {schema:4,revision:0,fullPermission:false,rules:{},grants:[],consentAuto:[],settings:{...DEFAULTS}};
  try{
   const s=JSON.parse(raw);
   // V3 keys are remapped in memory, then atomically persisted on next policy edit.
   // No grants are broadened: root remains root, every other legacy key moves under Direct.
   if(s.schema===undefined){
    if(!s.rules||Array.isArray(s.rules)||!Array.isArray(s.grants))throw Error();
    const mapped=Object.create(null);
    for(const [k,v] of Object.entries(s.rules)){const id=canonical(k);if(Object.hasOwn(mapped,id))throw Error();mapped[id]=v;}
    s.rules=mapped;s.grants=s.grants.map(g=>({...g,command:canonical(g.command)}));s.schema=4;
   }else if(s.schema!==4)throw Error();
   if(!Number.isSafeInteger(s.revision)||s.revision<0||!s.rules||Array.isArray(s.rules)||Object.entries(s.rules).some(([k,v])=>!recognizedRule(k)||!modes.includes(v))||!Array.isArray(s.grants)||s.grants.some(g=>!recognizedGrant(g.command)||typeof g.scope!=='string')||!validSettings(s.settings))throw Error();
   // Old leaf AUTO rules were ignored for consent commands. Never activate them on upgrade.
   if(s.fullPermission===undefined)s.fullPermission=false;
   if(typeof s.fullPermission!=='boolean')throw Error();
   if(s.consentAuto===undefined)s.consentAuto=[];
   if(!Array.isArray(s.consentAuto)||new Set(s.consentAuto).size!==s.consentAuto.length||s.consentAuto.some(id=>typeof id!=='string'||!explicitConsentAuto(id)||s.rules[id]!=='AUTO'))throw Error();
   return s;
  }catch{throw fail('POLICY_UNAVAILABLE');}
 }
 function update(fn){const s=read();fn(s);s.revision++;try{storage.setItem(key,JSON.stringify(s));}catch{throw fail('POLICY_UNAVAILABLE');}return s;}
 function effective(id,s=read()){
  id=canonical(id);if(!getAllNodes().includes(id))throw fail('UNKNOWN_COMMAND');
  if(s.fullPermission===true&&fullModeDelegable(id))return 'AUTO';
  const a=lineage(id).map(k=>s.rules[k]).filter(Boolean);
  if(a.includes('DENY'))return 'DENY';
  if(registeredCommandFor(id)?.engine==='Plugin'&&registeredCommandFor(id).requiresConsent)return 'QUERY';
  if(registeredCommandFor(id)?.requiresConsent)return explicitConsentAuto(id)&&s.rules[id]==='AUTO'&&s.consentAuto?.includes(id)?'AUTO':'QUERY';
  return a.at(-1)||'AUTO';
 }
 // An always grant is scoped to the command, mount, path and executor; payload size is still enforced.
 const scope=r=>r.command.startsWith('MindMap ')?JSON.stringify(['mindmap',r.args.note??null,r.args.id??null,r.agentSession??null]):r.command.startsWith('artifact ')?JSON.stringify(['artifact',r.source,r.args.room,r.args.id??null,r.agentSession??null]):r.command.startsWith('ext ')?JSON.stringify(['ext',r.moduleId??null,r.extAction??null,r.agentSession??null]):JSON.stringify([r.args.resource??null,r.args.path??null,r.args.executor??null,r.args.encoding??'utf8',...(r.agentSession?[r.agentSession]:[])]);
 function allowed(r,s=read()){const state=effective(r.command,s);return state==='AUTO'||state==='QUERY'&&!registeredCommandFor(r.command)?.requiresConsent&&s.grants.some(g=>g.command===r.command&&g.scope===scope(r));}
 function setRule(id,mode,cascade=false){
  id=canonical(id);if(!getAllNodes().includes(id)||!modes.includes(mode))throw fail('INVALID_ARGUMENT');
  return update(s=>{s.rules[id]=mode;if(cascade)for(const k of Object.keys(s.rules))if(k.startsWith(id+' '))delete s.rules[k];
   s.grants=s.grants.filter(g=>g.command!==id&&!g.command.startsWith(id+' '));
   s.consentAuto=s.consentAuto.filter(k=>k!==id&&!(cascade&&k.startsWith(id+' ')));
   if(mode==='AUTO'&&explicitConsentAuto(id))s.consentAuto.push(id);
  });
 }
 function grant(r,revision){
  return update(s=>{if(s.revision!==revision||effective(r.command,s)==='DENY')throw fail('POLICY_CHANGED');
   if(!s.grants.some(g=>g.command===r.command&&g.scope===scope(r))){
    if(s.grants.length>=500)throw fail('GRANT_LIMIT');s.grants.push({command:r.command,scope:scope(r)});
   }});
 }
 function settings(s){if(!validSettings(s))throw fail('INVALID_ARGUMENT');return update(v=>{v.settings={limitMiB:s.limitMiB,timeoutSec:s.timeoutSec};});}
 // Only the trusted settings UI writes this field under the same policy lock.
 // Never rewrite grants, RWXD or command rules. Revision fences live operations.
 function setFullPermission(enabled,expectedRevision){
  if(typeof enabled!=='boolean')throw fail('INVALID_ARGUMENT');
  const s=read();if(s.revision!==expectedRevision)throw fail('POLICY_CHANGED');
  return s.fullPermission===enabled?s:update(v=>{if(v.revision!==expectedRevision)throw fail('POLICY_CHANGED');v.fullPermission=enabled;});
 }
 return Object.freeze({read,effective,allowed,setRule,grant,settings,setFullPermission,key});
}
