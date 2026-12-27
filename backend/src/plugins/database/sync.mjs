// S0.6: bounded at-least-once delivery from each source to each consumer.
// Source lease is never a target transaction; ACK only after confirmed target
// commit. Lost ACK replays against the target's durable receipt, not the write.
import {neon} from '@neondatabase/serverless';
import {bootstrapRegistry,endpointIdentity,expectedIdentity} from './registry.mjs';
import {deriveExecutionPolicy} from './adaptive.mjs';
import {createPermitCoordinator} from './scheduler.mjs';
import {boundControlAdapter} from './control-budget.mjs';

const SQL=Object.freeze({
 claim:'SELECT cluster_db_plugin.sync_claim($1::uuid,$2::text,$3::uuid,$4::integer,$5::integer) AS value',
 finish:'SELECT cluster_db_plugin.sync_finish($1::uuid,$2::text,$3::uuid,$4::uuid,$5::uuid,$6::text,$7::integer,$8::text) AS value',
 status:'SELECT cluster_db_plugin.sync_status($1::uuid,$2::text) AS value',
 apply:'SELECT cluster_db_plugin.sync_apply($1::uuid,$2::jsonb) AS value'
});
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const positive=v=>typeof v==='string'&&/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
const err=code=>Object.assign(Error(code),{code});
const originPools={DB01:'db01.data',DB02:'db02.state',DB03:'db03.sync'};
const eventKeys=['source','sourceInstance','eventId','tenantId','operationId','kind','entryId','version','epoch','action','payload'];
export function neonSyncAdapter(connectionString,createClient=neon){
 const call=async(method,args,signal)=>{
  if(signal?.aborted)throw Object.assign(err('DB_PLUGIN_DEADLINE'),{dispatchState:'NOT_SUBMITTED'});
  const rows=await createClient(connectionString).query(SQL[method],args,{fetchOptions:{signal}});
  if(rows?.length!==1||!Object.hasOwn(rows[0],'value'))throw err('SYNC_INVALID_PROVIDER_RESULT');
  return rows[0].value;
 };
 return Object.freeze(Object.fromEntries(Object.keys(SQL).map(method=>[method,(args,signal)=>call(method,args,signal)])));
}
function normalized(item,source,instance){
 if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(k=>k!=='token'&&!eventKeys.includes(k))||
  item.source!==source||item.sourceInstance!==instance||!['eventId','tenantId','operationId','entryId','token'].every(k=>uuid(item[k]))||
  item.kind!==(source==='DB01'?'resource':'state')||!positive(item.version)||!positive(item.epoch)||
  typeof item.action!=='string'||!item.payload||typeof item.payload!=='object'||Array.isArray(item.payload))return null;
 if(new TextEncoder().encode(JSON.stringify(item.payload)).length>8192)return null;
 return Object.fromEntries(eventKeys.map(k=>[k,item[k]]));
}
const safeCounts=v=>Number.isSafeInteger(v)&&v>=0?v:null;
const safeCode=e=>{
 const code=e?.code==='P0001'?e.message:e?.code;
 return typeof code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(code)?code:'SYNC_PROVIDER_UNAVAILABLE';
};
// Explicit data/identity conflicts are poison. Unknown HTTP and missing target
// configuration are retriable, not evidence that the event itself is corrupt.
const poison=new Set(['SYNC_EVENT_INVALID','SYNC_EVENT_CONFLICT','INDEX_SOURCE_CONFLICT','SYNC_PAYLOAD_CONFLICT','SYNC_INDEX_ID_CONFLICT']);
const empty=(source,consumer,status)=>({source,consumer,status,claimed:0,applied:0,duplicates:0,acked:0,retry:0,poison:0,unknown:0,backlog:null,backlogLowerBound:false,poisonBacklog:null,poisonLowerBound:false});
export function createSyncEngine(env,{adapter,adapterForNode=connection=>neonSyncAdapter(connection),coordinatorFactory,controller,now=Date.now}={}){
 const policy=deriveExecutionPolicy(env), entries=bootstrapRegistry(env);
 const owner=crypto.randomUUID(), nodes=new Map(), profiles=new Map();
 const enabled=env.DATABASE_PLUGIN_ENABLED!=='0'&&env.DATABASE_PLUGIN_SCHEDULER_ENABLED==='1'&&env.DATABASE_PLUGIN_SYNC_ENABLED==='1'&&!!endpointIdentity(env.O2_DATABASE_URL);
 for(const e of entries){
  const instance=expectedIdentity(env,e);
  if(e.configuration!=='configured'||!instance)continue;
  const coord=coordinatorFactory?.(e.id,originPools[e.id])||createPermitCoordinator(env,{poolId:originPools[e.id],now});
  const load=adapter?()=>adapter(env[e.binding]):()=>adapterForNode(env[e.binding],e.nodeId);
  nodes.set(e.id,{instance,api:()=>boundControlAdapter(load(),{
    coordinator:coord,policy,controller,poolId:originPools[e.id],cluster:e.id,now,operations:{
      ...(e.id==='DB03'?{}:{claim:{name:'sync.claim',tenant:false},finish:{name:'sync.finish',tenant:false},status:{name:'sync.status',tenant:false}}),
      ...(e.id==='DB01'?{}:{apply:{name:'sync.apply',tenant:p=>{try{return JSON.parse(p[1]).tenantId}catch{return null}}}})
    }})});
 }
 let active=null;
 async function lane(source,consumer,deadline,signal){
  const result=empty(source,consumer,'ok'),src=nodes.get(source),target=nodes.get(consumer==='index'?'DB02':'DB03');
  if(!src||!target){result.status='unavailable';return result;}
  const key=source+':'+consumer,p=profiles.get(key)||{ms:250,backlog:0};
  const left=()=>Math.max(0,deadline-now());
  const max=Math.min(policy.maxBatchSize,16);
  // Claim only what can be processed before the current tick deadline.
  const count=Math.max(1,Math.min(max,Math.floor(left()/(Math.max(50,p.ms)*2)),Math.max(1,p.backlog)));
  const ttl=Math.min(30000,policy.permitTtlMs,Math.floor(left()*2));
  if(ttl<1000){result.status='degraded';return result;}
  let items;
  try{
   const a=await src.api().claim([src.instance,consumer,owner,count,ttl],signal);
   if(!a||!Array.isArray(a.items)||a.items.length>count||safeCounts(a.backlog)===null||safeCounts(a.poison)===null)throw err('SYNC_INVALID_PROVIDER_RESULT');
   items=a.items;result.claimed=items.length;result.backlog=a.backlog;result.poisonBacklog=a.poison;result.backlogLowerBound=a.backlogLowerBound===true;result.poisonLowerBound=a.poisonLowerBound===true;p.backlog=a.backlog;
  }catch(e){result.status='unavailable';result.errorCode=safeCode(e);return result;}
  for(let i=0;i<items.length;i++){
   const item=items[i];
   if(signal.aborted||left()<Math.max(100,policy.cleanupReserveMs)){result.unknown+=items.length-i;break;}
   const started=now(),event=normalized(item,source,src.instance);
   let disposition='retry',code='SYNC_EVENT_INVALID';
   if(!event)disposition='poison';
   else try{
    const v=await target.api().apply([target.instance,JSON.stringify(event)],signal);
    if(!v||!['applied','duplicate'].includes(v.status)||v.eventId!==event.eventId)throw err('SYNC_INVALID_PROVIDER_RESULT');
    disposition='ack';code=null;
    result[v.status==='applied'?'applied':'duplicates']++;
   }catch(e){code=safeCode(e);if(poison.has(code))disposition='poison';}
   if(!uuid(item?.eventId)||!uuid(item?.token)){result.unknown++;continue;}
   // A failed/unknown target call never receives ACK, even where error is
   // transient or a response could have been lost after the target commit.
   if(disposition==='retry')result.retry++;
   if(disposition==='poison')result.poison++;
   const delay=disposition==='retry'?Math.min(60000,Math.max(1000,Math.ceil(p.ms*4))):0;
   try{
    const confirmed=await src.api().finish([src.instance,consumer,owner,item.eventId,item.token,disposition,delay,code],signal);
    if(confirmed!==true)throw err('SYNC_FINISH_UNCONFIRMED');
    if(disposition==='ack')result.acked++;
   }catch{result.unknown++;}
   p.ms=p.ms*.75+Math.max(1,now()-started)*.25;
  }
  profiles.set(key,p);
  if(result.unknown||result.retry||result.poison||result.poisonBacklog)result.status='degraded';
  return result;
 }
 return Object.freeze({
  async runTick({budgetMs=5000,signal}={}){
   if(!enabled)return {status:'disabled',lanes:[]};
   if(active)return {status:'busy',lanes:[]};
   const ms=Math.min(policy.operationBudgetMs,5000,Number.isSafeInteger(budgetMs)&&budgetMs>0?budgetMs:5000);
   const combined=AbortSignal.any([AbortSignal.timeout(ms),...(signal?[signal]:[])]);
   if(combined.aborted)return {status:'cancelled',lanes:[]};
   const deadline=now()+ms;
   // No consumer dependency: DB03 failure cannot prevent index delivery.
   active=Promise.all(['DB01','DB02'].flatMap(source=>['index','backup'].map(consumer=>lane(source,consumer,deadline,combined).catch(()=>empty(source,consumer,'unavailable')))));
   try{const lanes=await active;return {status:lanes.every(l=>l.status==='ok')?'ok':'degraded',lanes};}
   finally{active=null;}
  }
 });
}
