import {getEffectiveChatConfig} from './chat-admin-registration.mjs';
import {neonChatAiAdapter,neonFencedChatAiAdapter} from './database/provider.mjs';

const roles=new Set(['member','user','blacklist','visitor']);
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const fail=code=>Object.assign(Error(code),{code});
const maxAccounts=2000;
const decimalRe=/^(?:0|[1-9]\d{0,8})(?:\.\d{1,12})?$/;
export const adminSystemOps=new Set(['system-users','system-reset','system-adjust','system-role','system-rates','system-rates-write','system-jobs','system-job-retry']);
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
// Preserves optional v20 metadata (provider, cache_write, effective_at, source,
// long_context, special_rules) while remaining 100% compatible with PR #161 4-field rows.
export function normalizeRates(document){
 if(document?.currency!=='USD'||document.unit_tokens!==1000000||!Array.isArray(document.rates)||document.rates.length>1000)throw fail('ADMIN_RATE_FORMAT');
 const keys=new Set();
 const decimal=(v,nullable=false)=>{
  if(nullable&&(v===null||v===undefined||v===''))return null;
  const text=typeof v==='number'?String(v):v;
  if(typeof text!=='string'||!decimalRe.test(text))throw fail('ADMIN_RATE_FORMAT');
  return text;
 };
 return document.rates.map(r=>{
  const model=r?.model;
  if(typeof model!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,191}$/.test(model)||keys.has(model))throw fail('ADMIN_RATE_FORMAT');
  keys.add(model);
  const out={model,input:decimal(r.input),output:decimal(r.output),cached_input:decimal(r.cached_input,true)};
  if(r.provider!==undefined){
   if(typeof r.provider!=='string'||!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(r.provider))throw fail('ADMIN_RATE_FORMAT');
   out.provider=r.provider;
  }
  if(r.cache_write!==undefined)out.cache_write=decimal(r.cache_write,true);
  if(r.effective_at!==undefined){
   if(r.effective_at!==null&&!Number.isFinite(Date.parse(r.effective_at)))throw fail('ADMIN_RATE_FORMAT');
   out.effective_at=r.effective_at===null?null:new Date(r.effective_at).toISOString();
  }
  if(r.source!==undefined){
   if(r.source!==null&&(typeof r.source!=='string'||r.source.length>256))throw fail('ADMIN_RATE_FORMAT');
   out.source=r.source;
  }
  if(r.long_context!==undefined){
   if(r.long_context!==null){
    const lc=r.long_context;
    if(!lc||typeof lc!=='object'||!Number.isSafeInteger(lc.threshold_tokens)||lc.threshold_tokens<=0)throw fail('ADMIN_RATE_FORMAT');
    out.long_context={
     threshold_tokens:lc.threshold_tokens,
     inclusive:lc.inclusive===true,
     input:decimal(lc.input),
     output:decimal(lc.output),
     cached_input:decimal(lc.cached_input,true),
     ...(lc.cache_write!==undefined?{cache_write:decimal(lc.cache_write,true)}:{}),
    };
   }else out.long_context=null;
  }
  if(r.special_rules!==undefined){
   if(r.special_rules!==null&&(typeof r.special_rules!=='object'||Array.isArray(r.special_rules)))throw fail('ADMIN_RATE_FORMAT');
   out.special_rules=r.special_rules;
  }
  return out;
 });
}

// Deterministic UUIDv5-like derivation (FNV/SHA not needed for non-crypto idempotency key formatting):
// produces a valid UUID string scoped to (parentActionId, shardId) so shard retries never double-apply.
async function shardActionId(actionId, shardId){
 const buf=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`admin-job:${actionId}:${shardId}`));
 const b=new Uint8Array(buf);
 b[6]=(b[6]&0x0f)|0x40;b[8]=(b[8]&0x3f)|0x80;
 const hex=[...b.slice(0,16)].map(x=>x.toString(16).padStart(2,'0')).join('');
 return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20,32)}`;
}

async function runShardBatch({plugin,action,actionId,actorIds,extra,signal,jobStore,nodeCall}){
 const router=typeof plugin.db02Router==='function'?plugin.db02Router():null;
 const hasSecondary=router&&typeof router.groupActors==='function';
 if(!hasSecondary){
  const res=await plugin.adminSystemStore()(action,{actionId,actors:actorIds,...extra},signal);
  return {affected:res?.affected??actorIds.length,jobId:actionId,status:'COMPLETED',shards:[{shardId:0,targetNode:'DB02-01',authorityEpoch:'1',status:'COMPLETED',affected:res?.affected??actorIds.length}]};
 }
 const groups=await router.groupActors(actorIds,{signal});
 const shardResults=[];
 let affected=0;
 let failed=0;
 for(const group of groups){
  for(const shard of group.shards){
   const scopedId=await shardActionId(actionId,shard.shardId);
   const body={actionId:scopedId,actors:shard.actorIds,...extra};
   try{
    const res=group.nodeId==='DB02-01'||!group.connection
     ?await plugin.adminSystemStore()(action,body,signal)
     :await (nodeCall?nodeCall(group,action,body,signal,shard.authorityEpoch):neonFencedChatAiAdapter(group.connection,shard.authorityEpoch).adminSystem([group.instanceId,action,JSON.stringify(body)],signal));
    const count=Number(res?.affected??shard.actorIds.length);
    affected+=count;
    shardResults.push({shardId:shard.shardId,targetNode:group.nodeId,authorityEpoch:shard.authorityEpoch,status:'COMPLETED',affected:count,actorIds:shard.actorIds});
   }catch(e){
    failed++;
    const code=typeof e?.code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(e.code)?e.code:'SHARD_UNAVAILABLE';
    shardResults.push({shardId:shard.shardId,targetNode:group.nodeId,authorityEpoch:shard.authorityEpoch,status:'FAILED',affected:0,errorCode:code,actorIds:shard.actorIds});
   }
  }
 }
 const status=failed===0?'COMPLETED':affected>0?'PARTIAL_FAILED':'FAILED';
 if(jobStore){
  try{await jobStore.record({actionId,operation:action,payload:extra,shards:shardResults},signal);}catch{/* keep mutation outcome honest */}
 }
 return {affected,jobId:actionId,status,shards:shardResults};
}

export async function runAdminSystem({op,body,env,db,hash,pluginFor,catalogs,signal,nodeCall}){
 // No split-brain administrator mutations during legacy DB00 rollback.
 if(env.CHAT_DB02_ENABLED!=='1')throw fail('ADMIN_DB02_REQUIRED');
 const plugin=pluginFor(env);
 const call=plugin.adminSystemStore();
 const action=op.slice(7);
 if(action==='rates')return {currency:'USD',unit_tokens:1000000,...await call('rates',{},signal)};
 if(action==='rates-write'){
  if(!uuid(body.actionId)||typeof body.revision!=='string'||!/^\d{1,18}$/.test(body.revision))throw fail('ADMIN_INVALID');
  const rates=normalizeRates(body.document);
  if(!await db.admin.valid(hash))throw fail('ADMIN_AUTH_REQUIRED');
  return call(action,{actionId:body.actionId,revision:body.revision,rates},signal);
 }
 const jobStore=typeof plugin.adminJobStore==='function'?plugin.adminJobStore():null;
 if(action==='jobs'){
  if(!jobStore)return {jobs:[]};
  const limit=Number.isSafeInteger(body?.limit)&&body.limit>0?Math.min(body.limit,200):50;
  return {jobs:await jobStore.list(limit,signal)};
 }
 if(action==='job-retry'){
  if(!uuid(body?.actionId)||!jobStore)throw fail('ADMIN_INVALID');
  if(!await db.admin.valid(hash))throw fail('ADMIN_AUTH_REQUIRED');
  const jobs=await jobStore.list(200,signal);
  const targetJob=(jobs||[]).find(j=>j.actionId===body.actionId);
  if(!targetJob)throw fail('ADMIN_INVALID');
  const pending=(targetJob.shards||[]).filter(s=>s.status==='FAILED');
  if(!pending.length)return {actionId:targetJob.actionId,status:targetJob.status,affected:0,retried:0,shards:targetJob.shards};
  const router=typeof plugin.db02Router==='function'?plugin.db02Router():null;
  const retryActors=pending.flatMap(s=>s.actorIds||[]);
  if(!retryActors.length)throw fail('ADMIN_INVALID');
  const out=await runShardBatch({plugin,action:targetJob.operation,actionId:targetJob.actionId,actorIds:retryActors,extra:targetJob.payload||{},signal,jobStore,nodeCall});
  if(router)router.invalidate('job-retry');
  return {...out,retried:pending.length};
 }

 const pageLimit=Number.isSafeInteger(body?.limit)&&body.limit>0?Math.min(body.limit,maxAccounts):maxAccounts;
 const directory=await db.admin.directory(hash,body?.cursor??null,pageLimit+1);
 const hasMore=directory.length>pageLimit;
 if(action==='users'&&body?.cursor===undefined&&body?.limit===undefined&&directory.length>maxAccounts)throw fail('ADMIN_LIMIT');
 if(action!=='users'&&directory.length>maxAccounts)throw fail('ADMIN_LIMIT');
 const slice=hasMore?directory.slice(0,pageLimit):directory;
 const actorIds=slice.map(u=>u.id);
 const router=typeof plugin.db02Router==='function'?plugin.db02Router():null;
 const hasSecondary=Object.keys(env||{}).some(k=>/^DATABASE_URL_3_NODE_[0-9]{2}$/.test(k));
 let raw={},partialDegradedNodes=[];
 if(hasSecondary&&router&&typeof router.executeGrouped==='function'){
  const grouped=await router.executeGrouped(actorIds,async(group,sig)=>{
   const ids=group.shards.flatMap(s=>s.actorIds);
   if(group.nodeId==='DB02-01'||!group.connection)return call('accounts',{actors:ids},sig);
   return nodeCall?nodeCall(group,'accounts',{actors:ids},sig):neonChatAiAdapter(group.connection).adminSystem([group.instanceId,'accounts',JSON.stringify({actors:ids})],sig);
  },{signal});
  for(const r of grouped){
   if(r.ok&&r.value&&typeof r.value==='object')Object.assign(raw,r.value);
   else partialDegradedNodes.push({nodeId:r.nodeId,errorCode:r.errorCode||'NODE_UNAVAILABLE'});
  }
 }else{
  raw=await call('accounts',{actors:actorIds},signal);
 }
 const cfg=await getEffectiveChatConfig(env,{catalogs,signal,requireAuthoritative:true,fresh:true});
 const users=slice.map(u=>({id:u.id,name:u.name,kind:u.kind,...quotaSummary(raw[u.id],u.kind,cfg)}));
 if(action==='users'){
  return {
   users,
   defaults:{visitor:cfg.guestDailyTokenLimit,user:cfg.memberDailyTokenLimit},
   ...(hasMore?{nextCursor:slice.at(-1)?.id??null}:{}),
   ...(partialDegradedNodes.length?{partialDegradedNodes}:{}),
  };
 }
 if(!uuid(body.actionId)||(!uuid(body.target)&&body.target!=='all'&&!roles.has(body.target)))throw fail('ADMIN_INVALID');
 const targets=users.filter(u=>body.target==='all'||u.id===body.target||u.role===body.target);
 if(!targets.length)throw fail('ADMIN_INVALID');
 if(action==='role'&&(!uuid(body.target)||targets.length!==1||!roles.has(body.role)))throw fail('ADMIN_INVALID');
 if(action==='adjust'&&(!Number.isSafeInteger(body.delta)||body.delta===0))throw fail('ADMIN_INVALID');
 if(!await db.admin.valid(hash))throw fail('ADMIN_AUTH_REQUIRED');
 const extra=action==='role'?{role:body.role}:action==='adjust'?{delta:body.delta}:{};
 if(hasSecondary){
  return runShardBatch({plugin,action,actionId:body.actionId,actorIds:targets.map(u=>u.id),extra,signal,jobStore,nodeCall});
 }
 return call(action,{actionId:body.actionId,actors:targets.map(u=>u.id),...extra},signal);
}
