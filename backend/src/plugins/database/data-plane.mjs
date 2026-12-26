import {neon} from '@neondatabase/serverless';
import {bootstrapRegistry,expectedIdentity,endpointIdentity} from './registry.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BIGINT=/^[1-9][0-9]{0,18}$/;
const uuid=v=>typeof v==='string'&&UUID.test(v)?v.toLowerCase():null;
const positiveBigint=v=>typeof v==='string'&&BIGINT.test(v)&&BigInt(v)<=9223372036854775807n;
const own=(obj,key)=>Object.hasOwn(obj,key);
const object=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
const allowed=(obj,keys)=>object(obj)&&Object.keys(obj).every(k=>keys.includes(k));
const safeTime=v=>Number.isSafeInteger(v)&&v>0;
const PAGE_CEILING=1000; // hard response-size boundary, not an operational batch target
const NAMESPACE='database.resource';
const contract=(mode,action)=>Object.freeze({cluster:'DB01',namespace:NAMESPACE,consistency:'strong',mode,action,idempotent:mode==='mutation'});
export const DATA_OPERATIONS=Object.freeze({
 'resource.create':contract('mutation','create'),
 'resource.update':contract('mutation','update'),
 'resource.delete':contract('mutation','delete'),
 'resource.read':contract('read','read'),
 'resource.list':contract('read','list'),
 'resource.operation':contract('lookup','lookup')
});
const SQL=Object.freeze({
 mutate:'SELECT cluster_db_plugin.resource_mutate($1::uuid,$2::uuid,$3::bigint,$4::uuid,$5::bigint,$6::uuid,$7::text,$8::uuid,$9::bigint,$10::text,$11::text) AS value',
 read:'SELECT cluster_db_plugin.resource_read($1::uuid,$2::uuid,$3::bigint,$4::uuid) AS value',
 list:'SELECT cluster_db_plugin.resource_list($1::uuid,$2::uuid,$3::bigint,$4::uuid,$5::integer) AS value',
 lookup:'SELECT cluster_db_plugin.resource_operation($1::uuid,$2::uuid,$3::uuid) AS value'
});
const SAFE_ERRORS=new Set(['RESOURCE_TARGET_MISMATCH','RESOURCE_INPUT_INVALID','FENCE_REJECTED','OPERATION_PAYLOAD_CONFLICT','RESOURCE_VERSION_CONFLICT']);
const titleValid=v=>typeof v==='string'&&v.length>=1&&v.length<=256&&v.trim().length>0&&!v.includes('\0')&&new TextEncoder().encode(v).length<=1024;
const kindValid=v=>typeof v==='string'&&/^[a-z][a-z0-9._-]{0,63}$/.test(v);

function validate(request){
 if(!allowed(request,['version','requestId','traceId','operation','operationId','deadlineAt','input'])||
   request.version!==1||!uuid(request.requestId)||(request.traceId!==undefined&&!uuid(request.traceId))||
   typeof request.operation!=='string'||!own(DATA_OPERATIONS,request.operation)||!safeTime(request.deadlineAt))return null;
 const op=DATA_OPERATIONS[request.operation],input=request.input;
 if(op.mode==='mutation'||op.mode==='lookup'){
   if(!uuid(request.operationId))return null;
 }else if(request.operationId!==undefined)return null;
 if(op.action==='lookup')return allowed(input,[])?op:null;
 if(op.action==='list')return allowed(input,['after','limit'])&&(input.after==null||uuid(input.after))&&
   Number.isInteger(input.limit)&&input.limit>0&&input.limit<=PAGE_CEILING?op:null;
 const fields=op.action==='create'?['resourceId','kind','title']:op.action==='update'?['resourceId','kind','title','expectedVersion']:
   op.action==='delete'?['resourceId','expectedVersion']:['resourceId'];
 if(!allowed(input,fields)||!uuid(input.resourceId))return null;
 if(op.action==='create'||op.action==='update')if(!kindValid(input.kind)||!titleValid(input.title))return null;
 if(op.action==='update'||op.action==='delete')if(!positiveBigint(input.expectedVersion))return null;
 return op;
}

// Narrow SQL adapter; the mutation is one atomic PostgreSQL function call.
// No arbitrary SQL or client-side multi-statement transaction API is provided.
export function neonResourceAdapter(connectionString,createClient=neon){
 const run=async(key,params,signal)=>{
   const rows=await createClient(connectionString).query(SQL[key],params,{fetchOptions:{signal}});
   if(rows?.length!==1||!own(rows[0],'value'))throw Error('DB_PLUGIN_INVALID_PROVIDER_RESULT');
   return rows[0].value;
 };
 return Object.freeze({
   mutate:(params,signal)=>run('mutate',params,signal),
   read:(params,signal)=>run('read',params,signal),
   list:(params,signal)=>run('list',params,signal),
   lookup:(params,signal)=>run('lookup',params,signal)
 });
}
function until(promise,signal){
 return new Promise((resolve,reject)=>{
   const aborted=()=>{cleanup();reject(Error('DB_PLUGIN_DEADLINE'));};
   const cleanup=()=>signal.removeEventListener('abort',aborted);
   Promise.resolve(promise).then(v=>{cleanup();resolve(v)},e=>{cleanup();reject(e)});
   if(signal.aborted)aborted();else signal.addEventListener('abort',aborted,{once:true});
 });
}
function validRecord(value){
 return object(value)&&uuid(value.resourceId)&&kindValid(value.kind)&&titleValid(value.title)&&
  positiveBigint(value.version)&&typeof value.deleted==='boolean';
}
const publicRecord=value=>({resourceId:value.resourceId,kind:value.kind,title:value.title,version:value.version,deleted:value.deleted});
const publicReceipt=value=>({operationId:value.operationId,eventId:value.eventId,resource:publicRecord(value.resource)});
function validReceipt(value,id){
 return object(value)&&uuid(value.operationId)===id&&uuid(value.eventId)&&validRecord(value.resource);
}

// Internal service boundary only: authorization is supplied by the trusted
// calling module, never by a browser request. No Worker routes invoke this yet.
// Partition key is canonical tenant UUID; no caller-controlled cluster/SQL.
export function createDatabaseDataPlane(env,{authorize,adapter=neonResourceAdapter,now=Date.now}={}){
 const entry=bootstrapRegistry(env).find(e=>e.id==='DB01'),instance=expectedIdentity(env,entry),connectionString=env[entry.binding];
 const maxBudget=Number(env.DATABASE_PLUGIN_OPERATION_BUDGET_MS);
 const ready=env.DATABASE_PLUGIN_DATA_ENABLED==='1'&&env.DATABASE_PLUGIN_ENABLED!=='0'&&
   entry.configuration==='configured'&&!!endpointIdentity(env.O2_DATABASE_URL)&&!!instance&&typeof authorize==='function'&&
   Number.isSafeInteger(maxBudget)&&maxBudget>0&&maxBudget<=2147483647;
 return Object.freeze({async execute(request,context,{signal:callerSignal}={}){
   const requestId=uuid(request?.requestId),traceId=uuid(request?.traceId),operationId=uuid(request?.operationId);
   const result=(status,extra)=>({version:1,requestId,...(traceId?{traceId}:{}),...(operationId?{operationId}:{}),status,...extra});
   const failed=code=>result('failed',{error:{code}});
   const unknown=()=>result('unknown',{error:{code:'DB_PLUGIN_OUTCOME_UNKNOWN'}});
   const op=validate(request);
   if(!op||callerSignal!==undefined&&!(callerSignal instanceof AbortSignal))return failed('DB_PLUGIN_INVALID');
   const input=Object.freeze({...request.input});
   if(!ready)return failed('DB_PLUGIN_NOT_READY');
   const started=now(),deadline=Math.min(request.deadlineAt,started+maxBudget),timeLeft=()=>Math.floor(deadline-now());
   const left=timeLeft();
   if(left<=0||callerSignal?.aborted)return failed('DB_PLUGIN_DEADLINE');
   const initial=AbortSignal.timeout(left),signal=callerSignal?AbortSignal.any([initial,callerSignal]):initial;
   let auth;
   try{auth=await until(authorize(context,op,{signal,requestId,operationId,input}),signal);}catch{return failed(signal.aborted?'DB_PLUGIN_DEADLINE':'DB_PLUGIN_DENIED');}
   const tenant=uuid(auth?.tenantId);
   if(!tenant||!safeTime(auth?.deadlineAt))return failed('DB_PLUGIN_DENIED');
   const remaining=Math.floor(Math.min(deadline,auth.deadlineAt)-now());
   if(remaining<=0||signal.aborted)return failed('DB_PLUGIN_DEADLINE');
   const bounded=AbortSignal.any([signal,AbortSignal.timeout(remaining)]);
   if(op.mode!=='lookup'&&!positiveBigint(auth.epoch))return failed('DB_PLUGIN_DENIED');
   if(op.mode==='mutation'&&(!uuid(auth.leaseOwner)||!positiveBigint(auth.leaseToken)))return failed('DB_PLUGIN_DENIED');
   const resource=uuid(input.resourceId),base=[instance,tenant];
   let provider,dispatched=false;
   try{
     provider=adapter(connectionString);
     if(bounded.aborted)return failed('DB_PLUGIN_DEADLINE');
     let response;
     if(op.mode==='mutation'){
       dispatched=true;
       response=await until(provider.mutate([...base,auth.epoch,uuid(auth.leaseOwner),auth.leaseToken,operationId,
          op.action,resource,input.expectedVersion??null,input.kind??null,input.title??null],bounded),bounded);
       if(!validReceipt(response,operationId)||response.resource.resourceId!==resource)return unknown();
       return result('committed',{output:publicReceipt(response)});
     }
     if(op.mode==='lookup'){
       response=await until(provider.lookup([...base,operationId],bounded),bounded);
       if(response===null)return unknown();
       if(!validReceipt(response,operationId))return unknown();
       return result('committed',{output:publicReceipt(response)});
     }
     if(op.action==='read'){
       response=await until(provider.read([...base,auth.epoch,resource],bounded),bounded);
       if(response!==null&&(!validRecord(response)||response.deleted||response.resourceId!==resource))return failed('DB_PLUGIN_UNAVAILABLE');
     }else{
       response=await until(provider.list([...base,auth.epoch,uuid(input.after),input.limit],bounded),bounded);
       if(!object(response)||!Array.isArray(response.items)||response.items.length>input.limit||
         response.items.some(v=>!validRecord(v)||v.deleted)||(response.nextCursor!==null&&!uuid(response.nextCursor)))return failed('DB_PLUGIN_UNAVAILABLE');
     }
     return result('ok',{output:op.action==='list'?{items:response.items.map(publicRecord),nextCursor:response.nextCursor}:response===null?null:publicRecord(response)});
   }catch(error){
     // A known application exception is an atomic server-side rejection. All
     // other dispatched write errors (incl. timeout) can be lost commit ACKs.
     if(op.mode==='lookup')return unknown();
     if(error?.code==='P0001'&&SAFE_ERRORS.has(error.message))return failed(error.message);
     if(dispatched)return unknown();
     return failed(bounded.aborted?'DB_PLUGIN_DEADLINE':'DB_PLUGIN_UNAVAILABLE');
   }
 }});
}
