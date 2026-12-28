import {getEffectiveChatConfig} from './chat-admin-registration.mjs';

const roles=new Set(['member','user','blacklist','visitor']);
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const fail=code=>Object.assign(Error(code),{code});
const maxAccounts=2000;
export const adminSystemOps=new Set(['system-users','system-reset','system-adjust','system-role','system-rates','system-rates-write']);
export const quotaRole=(role,kind)=>roles.has(role)?role:kind==='visitor'?'visitor':'user';
export function quotaSummary(raw,kind,cfg){
 const role=quotaRole(raw?.role,kind);
 const limit=role==='visitor'||role==='blacklist'&&kind==='visitor'?cfg.guestDailyTokenLimit:cfg.memberDailyTokenLimit;
 const used=Number(raw?.usedTokens),bonus=Number(raw?.bonusTokens??0);
 if(!Number.isSafeInteger(used)||used<0||!Number.isSafeInteger(bonus)||bonus<0)throw fail('CHAT_STORAGE_UNAVAILABLE');
 return {role,limit,used,bonus,remaining:Math.max(0,limit-used),available:role==='blacklist'?0:Math.min(Number.MAX_SAFE_INTEGER,Math.max(0,limit-used)+bonus)};
}
export async function readAccountQuota(repo,actor,cfg,signal){
 const raw=repo.quotaStatus?await repo.quotaStatus(actor.id,signal):{usedTokens:await repo.chatUsage(actor.id,signal)};
 return quotaSummary(raw,actor.kind,cfg);
}
// Canonical stable model rate document, exact model ID, USD per million tokens.
// Prices stored as decimal strings to avoid binary floating precision in billing.
export function normalizeRates(document){
 if(document?.currency!=='USD'||document.unit_tokens!==1000000||!Array.isArray(document.rates)||document.rates.length>1000)throw fail('ADMIN_RATE_FORMAT');
 const keys=new Set();
 const decimal=(v,nullable=false)=>{
  if(nullable&&(v===null||v===undefined||v===''))return null;
  const text=typeof v==='number'?String(v):v;
  if(typeof text!=='string'||!/^(?:0|[1-9]\d{0,8})(?:\.\d{1,12})?$/.test(text))throw fail('ADMIN_RATE_FORMAT');
  return text;
 };
 return document.rates.map(r=>{
  const model=r?.model;
  if(typeof model!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,191}$/.test(model)||keys.has(model))throw fail('ADMIN_RATE_FORMAT');
  keys.add(model);
  return {model,input:decimal(r.input),output:decimal(r.output),cached_input:decimal(r.cached_input,true)};
 });
}
export async function runAdminSystem({op,body,env,db,hash,pluginFor,catalogs,signal}){
 // No split-brain administrator mutations during legacy DB00 rollback.
 if(env.CHAT_DB02_ENABLED!=='1')throw fail('ADMIN_DB02_REQUIRED');
 const call=pluginFor(env).adminSystemStore();
 const action=op.slice(7);
 if(action==='rates')return {currency:'USD',unit_tokens:1000000,...await call('rates',{},signal)};
 if(action==='rates-write'){
  if(!uuid(body.actionId)||typeof body.revision!=='string'||!/^\d{1,18}$/.test(body.revision))throw fail('ADMIN_INVALID');
  const rates=normalizeRates(body.document);
  if(!await db.admin.valid(hash))throw fail('ADMIN_AUTH_REQUIRED');
  return call(action,{actionId:body.actionId,revision:body.revision,rates},signal);
 }
 const directory=await db.admin.directory(hash,null,maxAccounts+1);
 if(directory.length>maxAccounts)throw fail('ADMIN_LIMIT');
 const raw=await call('accounts',{actors:directory.map(u=>u.id)},signal);
 const cfg=await getEffectiveChatConfig(env,{catalogs,signal,requireAuthoritative:true,fresh:true});
 const users=directory.map(u=>({id:u.id,name:u.name,kind:u.kind,...quotaSummary(raw[u.id],u.kind,cfg)}));
 if(action==='users')return {users,defaults:{visitor:cfg.guestDailyTokenLimit,user:cfg.memberDailyTokenLimit}};
 if(!uuid(body.actionId)||(!uuid(body.target)&&body.target!=='all'&&!roles.has(body.target)))throw fail('ADMIN_INVALID');
 const targets=users.filter(u=>body.target==='all'||u.id===body.target||u.role===body.target);
 if(!targets.length)throw fail('ADMIN_INVALID');
 if(action==='role'&&(!uuid(body.target)||targets.length!==1||!roles.has(body.role)))throw fail('ADMIN_INVALID');
 if(action==='adjust'&&(!Number.isSafeInteger(body.delta)||body.delta===0))throw fail('ADMIN_INVALID');
 if(!await db.admin.valid(hash))throw fail('ADMIN_AUTH_REQUIRED');
 return call(action,{actionId:body.actionId,actors:targets.map(u=>u.id),...(action==='role'?{role:body.role}:action==='adjust'?{delta:body.delta}:{})},signal);
}
