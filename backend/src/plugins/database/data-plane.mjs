import {neon} from '@neondatabase/serverless';
import {bootstrapRegistry,expectedIdentity,endpointIdentity} from './registry.mjs';
import {classifyExecutionError,deriveExecutionPolicy,createAdaptiveController} from './adaptive.mjs';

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
const PRIORITIES=new Set(['interactive','normal','maintenance']);
const ADAPTER_CAPABILITIES=Object.freeze({health:true,transaction:true,write:true,serverCancel:false,cancelSemantics:'client-abort-only'});
const contract=(mode,action,extra={})=>Object.freeze({
 cluster:'DB01',
 namespace:NAMESPACE,
 consistency:'strong',
 mode,
 action,
 idempotent:mode==='mutation',
 priorityClass:extra.priorityClass||(mode==='mutation'?'interactive':'normal'),
 batchable:extra.batchable!==undefined?extra.batchable:mode==='read',
 retryableBeforeDispatch:true,
 budgetClass:extra.budgetClass||(mode==='mutation'?'write':'read'),
 capabilities:ADAPTER_CAPABILITIES
});
export const DATA_OPERATIONS=Object.freeze({
 'resource.create':contract('mutation','create',{priorityClass:'interactive',batchable:false,budgetClass:'write'}),
 'resource.update':contract('mutation','update',{priorityClass:'interactive',batchable:false,budgetClass:'write'}),
 'resource.delete':contract('mutation','delete',{priorityClass:'interactive',batchable:false,budgetClass:'write'}),
 'resource.read':contract('read','read',{priorityClass:'normal',batchable:true,budgetClass:'read'}),
 'resource.list':contract('read','list',{priorityClass:'normal',batchable:false,budgetClass:'scan'}),
 'resource.operation':contract('lookup','lookup',{priorityClass:'interactive',batchable:false,budgetClass:'lookup'})
});
const SQL=Object.freeze({
 mutate:'SELECT cluster_db_plugin.resource_mutate($1::uuid,$2::uuid,$3::bigint,$4::uuid,$5::bigint,$6::uuid,$7::text,$8::uuid,$9::bigint,$10::text,$11::text) AS value',
 read:'SELECT cluster_db_plugin.resource_read($1::uuid,$2::uuid,$3::bigint,$4::uuid) AS value',
 list:'SELECT cluster_db_plugin.resource_list($1::uuid,$2::uuid,$3::bigint,$4::uuid,$5::integer) AS value',
 lookup:'SELECT cluster_db_plugin.resource_operation($1::uuid,$2::uuid,$3::uuid) AS value'
});
const SAFE_ERRORS=new Set([
 'RESOURCE_TARGET_MISMATCH','RESOURCE_INPUT_INVALID','FENCE_REJECTED','OPERATION_PAYLOAD_CONFLICT','RESOURCE_VERSION_CONFLICT',
 'OPERATION_IN_FLIGHT_OR_QUARANTINED','TENANT_POLICY_DISABLED','TENANT_BATCH_LIMIT','TENANT_CONCURRENCY_EXCEEDED','POOL_DISABLED','POOL_EXHAUSTED'
]);
const titleValid=v=>typeof v==='string'&&v.length>=1&&v.length<=256&&v.trim().length>0&&!v.includes('\0')&&new TextEncoder().encode(v).length<=1024;
const kindValid=v=>typeof v==='string'&&/^[a-z][a-z0-9._-]{0,63}$/.test(v);

function validate(request){
 if(!allowed(request,['version','requestId','traceId','operation','operationId','deadlineAt','consistency','priority','input'])||
   request.version!==1||!uuid(request.requestId)||(request.traceId!==undefined&&!uuid(request.traceId))||
   typeof request.operation!=='string'||!own(DATA_OPERATIONS,request.operation)||!safeTime(request.deadlineAt))return null;
 const op=DATA_OPERATIONS[request.operation],input=request.input;
 if(request.consistency!==undefined&&request.consistency!==op.consistency)return null;
 if(request.priority!==undefined&&!PRIORITIES.has(request.priority))return null;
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
   capabilities:ADAPTER_CAPABILITIES,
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
const sleep=(ms,signal)=>new Promise(resolve=>{
 if(ms<=0||signal?.aborted){resolve();return;}
 const onAbort=()=>{clearTimeout(timer);resolve();};
 const timer=setTimeout(()=>{signal?.removeEventListener('abort',onAbort);resolve();},ms);
 signal?.addEventListener('abort',onAbort,{once:true});
});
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
export function createDatabaseDataPlane(env,{
 authorize,
 adapter=neonResourceAdapter,
 controller=null,
 permitCoordinator=null,
 fairQueue=null,
 batcher=null,
 telemetrySink=null,
 retry=false,
 now=Date.now
}={}){
 const entry=bootstrapRegistry(env).find(e=>e.id==='DB01'),instance=expectedIdentity(env,entry),connectionString=env[entry.binding];
 const maxBudget=Number(env.DATABASE_PLUGIN_OPERATION_BUDGET_MS);
 const ready=env.DATABASE_PLUGIN_DATA_ENABLED==='1'&&env.DATABASE_PLUGIN_ENABLED!=='0'&&
   entry.configuration==='configured'&&!!endpointIdentity(env.O2_DATABASE_URL)&&!!instance&&typeof authorize==='function'&&
   Number.isSafeInteger(maxBudget)&&maxBudget>0&&maxBudget<=2147483647;
 const policy=controller?.policy?.()||deriveExecutionPolicy({...env,DATABASE_PLUGIN_OPERATION_BUDGET_MS:Number.isSafeInteger(maxBudget)&&maxBudget>0?String(maxBudget):undefined});
 const ctrl=controller||createAdaptiveController({policy,now});
 const retryEnabled=Boolean(retry)||env.DATABASE_PLUGIN_RETRY_ENABLED==='1';

 async function releaseSafe(permit,outcome,cleanupMs){
   if(!permitCoordinator||!permit?.permitId)return {permitStatus:'none',permitRoundTrips:0,quarantined:false};
   const signal=AbortSignal.timeout(Math.max(10,cleanupMs||policy.cleanupReserveMs||50));
   try{
     const res=await permitCoordinator.releasePermit({permitId:permit.permitId,token:permit.token,outcome,signal});
     const quarantined=res?.status==='QUARANTINED'||outcome==='unknown';
     return {permitStatus:quarantined?'quarantined':'released',permitRoundTrips:res?.permitRoundTrips??1,quarantined};
   }catch{
     // Failed release leaves the grant occupied until quarantine/reconcile proves safety.
     return {permitStatus:'quarantined',permitRoundTrips:1,quarantined:true};
   }
 }

 async function dispatchSingle(provider,op,base,auth,operationId,resource,input,signal){
   if(op.mode==='mutation'){
     const response=await until(provider.mutate([...base,auth.epoch,uuid(auth.leaseOwner),auth.leaseToken,operationId,
       op.action,resource,input.expectedVersion??null,input.kind??null,input.title??null],signal),signal);
     if(!validReceipt(response,operationId)||response.resource.resourceId!==resource)return {status:'unknown'};
     return {status:'committed',output:publicReceipt(response)};
   }
   if(op.mode==='lookup'){
     const response=await until(provider.lookup([...base,operationId],signal),signal);
     if(response===null||!validReceipt(response,operationId))return {status:'unknown'};
     return {status:'committed',output:publicReceipt(response)};
   }
   if(op.action==='read'){
     const response=await until(provider.read([...base,auth.epoch,resource],signal),signal);
     if(response!==null&&(!validRecord(response)||response.deleted||response.resourceId!==resource))return {status:'failed',code:'DB_PLUGIN_UNAVAILABLE'};
     return {status:'ok',output:response===null?null:publicRecord(response)};
   }
   const response=await until(provider.list([...base,auth.epoch,uuid(input.after),input.limit],signal),signal);
   if(!object(response)||!Array.isArray(response.items)||response.items.length>input.limit||
     response.items.some(v=>!validRecord(v)||v.deleted)||(response.nextCursor!==null&&!uuid(response.nextCursor)))return {status:'failed',code:'DB_PLUGIN_UNAVAILABLE'};
   return {status:'ok',output:{items:response.items.map(publicRecord),nextCursor:response.nextCursor}};
 }

 return Object.freeze({async execute(request,context,{signal:callerSignal}={}){
   const requestId=uuid(request?.requestId),traceId=uuid(request?.traceId),operationId=uuid(request?.operationId);
   const started=now();
   let sqlRoundTrips=0,permitRoundTrips=0,queueWaitMs=0,permitMs=0,attempt=0,batchSize=1,quarantined=false,dispatched=false;
   const makeMeta=(extra={})=>({
     cluster:'DB01',
     node:entry.nodeId,
     sqlRoundTrips,
     permitRoundTrips,
     queueWaitMs,
     permitMs,
     durationMs:Math.max(0,now()-started),
     attempt:Math.max(1,attempt),
     batchSize,
     quarantined,
     ...extra
   });
   const result=(status,extra,metaExtra)=>({
     version:1,requestId,...(traceId?{traceId}:{}),...(operationId?{operationId}:{}),status,...extra,
     meta:makeMeta(metaExtra)
   });
   const recordMetric=(ok,outcome,errorCode,mode)=>{
     const sample={cluster:'DB01',node:entry.nodeId,durationMs:Math.max(0,now()-started),queueWaitMs,permitMs,ok,outcome,errorCode,dispatched,mode,batchSize,sqlRoundTrips,permitRoundTrips};
     ctrl.recordOutcome(sample);
     if(typeof telemetrySink==='function')try{telemetrySink(sample);}catch{}
   };
   const failed=(code,extraMeta,mode='read',skipTelemetry=false)=>{
     if(!skipTelemetry)recordMetric(false,'failed',code,mode);
     return result('failed',{error:{code,...(extraMeta?.retryAfterMs?{retryAfterMs:extraMeta.retryAfterMs}:{})}},extraMeta);
   };
   const unknown=(extraMeta,mode='mutation')=>{
     recordMetric(false,'unknown','DB_PLUGIN_OUTCOME_UNKNOWN',mode);
     return result('unknown',{error:{code:'DB_PLUGIN_OUTCOME_UNKNOWN'}},extraMeta);
   };

   const op=validate(request);
   if(!op||callerSignal!==undefined&&!(callerSignal instanceof AbortSignal))return failed('DB_PLUGIN_INVALID',undefined,undefined,true);
   const input=Object.freeze({...request.input});
   const priority=request.priority||op.priorityClass;
   if(!ready)return failed('DB_PLUGIN_NOT_READY',undefined,op.mode,true);
   const initialDeadlines=ctrl.computeDeadlines({requestDeadlineAt:request.deadlineAt,startedAt:started});
   if(!initialDeadlines.ok||callerSignal?.aborted)return failed('DB_PLUGIN_DEADLINE',undefined,op.mode);
   const deadline=Math.min(request.deadlineAt,started+maxBudget);
   const initial=AbortSignal.timeout(Math.max(1,Math.floor(deadline-now())));
   const signal=callerSignal?AbortSignal.any([initial,callerSignal]):initial;

   let auth;
   try{auth=await until(authorize(context,op,{signal,requestId,operationId,input}),signal);}catch{return failed(signal.aborted?'DB_PLUGIN_DEADLINE':'DB_PLUGIN_DENIED',undefined,op.mode);}
   const tenant=uuid(auth?.tenantId);
   if(!tenant||!safeTime(auth?.deadlineAt))return failed('DB_PLUGIN_DENIED',undefined,op.mode);
   const layered=ctrl.computeDeadlines({requestDeadlineAt:deadline,authDeadlineAt:auth.deadlineAt,startedAt:now()});
   if(!layered.ok||signal.aborted)return failed('DB_PLUGIN_DEADLINE',undefined,op.mode);
   const bounded=AbortSignal.any([signal,AbortSignal.timeout(layered.totalRemainingMs)]);
   if(op.mode!=='lookup'&&!positiveBigint(auth.epoch))return failed('DB_PLUGIN_DENIED',undefined,op.mode);
   if(op.mode==='mutation'&&(!uuid(auth.leaseOwner)||!positiveBigint(auth.leaseToken)))return failed('DB_PLUGIN_DENIED',undefined,op.mode);

   const admission=ctrl.canAdmit();
   if(!admission.allowed)return failed(admission.code,{retryAfterMs:admission.retryAfterMs},op.mode);

   const resource=uuid(input.resourceId),base=[instance,tenant];

   const executeWithPermit=async(batchItems=null)=>{
     const items=batchItems||[{op,base,auth,operationId,resource,input,requestId}];
     const units=items.length;
     batchSize=units;
     const queueStart=now();
     let permit=null,permitStatus='none',inFlightCounted=false;
     try{
       if(permitCoordinator){
         // Re-verify remaining budget before contacting DB02 for an authoritative permit.
         if(bounded.aborted||now()>=layered.effectiveDeadline){
           return items.map(()=>({status:'failed',code:'DB_PLUGIN_DEADLINE'}));
         }
         const permBudget=Math.max(1,Math.min(layered.permitBudgetMs,Math.floor(layered.effectiveDeadline-now())));
         const permSignal=AbortSignal.any([bounded,AbortSignal.timeout(permBudget)]);
         const effectiveLimit=ctrl.profile().targetConcurrency;
         let grant;
         const tryAcquire=async()=>{
           permitRoundTrips++;
           return permitCoordinator.acquirePermit({
             tenantId:tenant,
             operationId:op.mode==='mutation'&&units===1?operationId:null,
             operationName:request.operation,
             units,
             ttlMs:Math.max(1,Math.min(policy.permitTtlMs,Math.floor(layered.effectiveDeadline-now()))),
             effectiveLimit:Math.max(units,effectiveLimit),
             signal:permSignal
           });
         };
         try{
           grant=await tryAcquire();
         }catch(err){
           // Fail closed whenever DB02 scheduler is unavailable/errors; NEVER fall back to DB00.
           const code=err?.code&&SAFE_ERRORS.has(err.code)?err.code:err?.code==='DB_PLUGIN_DEADLINE'?'DB_PLUGIN_DEADLINE':'DB_PLUGIN_SCHEDULER_UNAVAILABLE';
           return items.map(()=>({status:'failed',code}));
         }
         permitMs=grant.permitMs||0;
         if(!grant.granted){
           if(fairQueue&&grant.reason==='POOL_EXHAUSTED'){
             const queueDeadline=Math.min(layered.effectiveDeadline,now()+Math.max(1,layered.queueBudgetMs));
             if(queueDeadline>now()){
               try{
                 await fairQueue.enqueue({priority,tenantId:tenant,deadlineAt:queueDeadline,signal:bounded,retryAfterHintMs:grant.retryAfterMs||50});
                 queueWaitMs+=Math.max(0,now()-queueStart);
                 try{grant=await tryAcquire();}catch{
                   return items.map(()=>({status:'failed',code:'DB_PLUGIN_SCHEDULER_UNAVAILABLE'}));
                 }
               }catch(qErr){
                 queueWaitMs+=Math.max(0,now()-queueStart);
                 return items.map(()=>({status:'failed',code:qErr?.code||'DB_PLUGIN_OVERLOADED',retryAfterMs:qErr?.retryAfterMs||grant.retryAfterMs}));
               }
             }
           }
           if(!grant.granted){
             return items.map(()=>({status:'failed',code:grant.reason||'POOL_EXHAUSTED',retryAfterMs:grant.retryAfterMs}));
           }
         }
         permit=grant;
         permitStatus='active';
       }

       if(bounded.aborted||now()>=layered.effectiveDeadline){
         const rel=await releaseSafe(permit,'cancelled_before_dispatch',layered.cleanupReserveMs);
         permitRoundTrips+=rel.permitRoundTrips;quarantined=rel.quarantined;permitStatus=rel.permitStatus;
         return items.map(()=>({status:'failed',code:'DB_PLUGIN_DEADLINE'}));
       }

       const provider=adapter(connectionString);
       const maxTries=retryEnabled?1+policy.maxRetries:1;
       const results=new Array(items.length);
       ctrl.onDispatchStart();inFlightCounted=true;
       let batchHasUnknown=false;

       for(let i=0;i<items.length;i++){
         const it=items[i];
         let done=false;
         for(let tries=0;tries<maxTries&&!done;tries++){
           attempt=Math.max(attempt,tries+1);
           let itemDispatched=false;
           try{
             if(bounded.aborted||now()>=layered.effectiveDeadline){
               results[i]={status:'failed',code:'DB_PLUGIN_DEADLINE'};
               done=true;break;
             }
             if(it.op.mode==='mutation'){dispatched=true;itemDispatched=true;}
             sqlRoundTrips++;
             const out=await dispatchSingle(provider,it.op,it.base,it.auth,it.operationId,it.resource,it.input,bounded);
             if(out.status==='unknown')batchHasUnknown=true;
             results[i]=out;
             done=true;
           }catch(error){
             if(it.op.mode==='lookup'){
               results[i]={status:'unknown'};batchHasUnknown=true;done=true;break;
             }
             if(error?.code==='P0001'&&SAFE_ERRORS.has(error.message)){
               results[i]={status:'failed',code:error.message};done=true;break;
             }
             if(itemDispatched){
               // NEVER automatically retry a dispatched mutation.
               results[i]={status:'unknown'};batchHasUnknown=true;done=true;break;
             }
             const errCode=bounded.aborted?'DB_PLUGIN_DEADLINE':'DB_PLUGIN_UNAVAILABLE';
             const cls=classifyExecutionError(errCode,{dispatched:itemDispatched,mode:it.op.mode});
             if(!cls.retryable||tries+1>=maxTries||bounded.aborted){
               results[i]={status:'failed',code:errCode};done=true;break;
             }
             if(permitCoordinator){
               permitRoundTrips++;
               try{
                 const rb=await permitCoordinator.consumeRetryBudget({units:1,signal:bounded});
                 if(!rb.allowed){results[i]={status:'failed',code:'RETRY_BUDGET_EXHAUSTED',retryAfterMs:rb.retryAfterMs};done=true;break;}
               }catch{
                 results[i]={status:'failed',code:'DB_PLUGIN_SCHEDULER_UNAVAILABLE'};done=true;break;
               }
             }
             const delay=Math.min(ctrl.nextRetryDelayMs(tries),Math.max(0,Math.floor(layered.effectiveDeadline-now())-1));
             if(delay<=0){results[i]={status:'failed',code:'DB_PLUGIN_DEADLINE'};done=true;break;}
             await sleep(delay,bounded);
           }
         }
       }

       const relOutcome=batchHasUnknown?'unknown':results.every(r=>r.status==='ok'||r.status==='committed')?'committed':'failed';
       const rel=await releaseSafe(permit,relOutcome,layered.cleanupReserveMs);
       permitRoundTrips+=rel.permitRoundTrips;quarantined=rel.quarantined;permitStatus=rel.permitStatus;
       ctrl.onDispatchEnd(batchHasUnknown?'unknown':relOutcome);inFlightCounted=false;
       fairQueue?.releaseNext?.();
       return results.map(r=>({...r,permitStatus,batchSize:units,sharedPermitRoundTrips:permitRoundTrips}));
     }catch{
       if(inFlightCounted){ctrl.onDispatchEnd('unknown');inFlightCounted=false;}
       if(permit){
         const rel=await releaseSafe(permit,dispatched?'unknown':'failed',layered.cleanupReserveMs);
         permitRoundTrips+=rel.permitRoundTrips;quarantined=rel.quarantined;permitStatus=rel.permitStatus;
       }
       fairQueue?.releaseNext?.();
       return items.map(()=>dispatched?{status:'unknown',permitStatus,batchSize:units,sharedPermitRoundTrips:permitRoundTrips}:{status:'failed',code:'DB_PLUGIN_UNAVAILABLE',permitStatus,batchSize:units,sharedPermitRoundTrips:permitRoundTrips});
     }
   };

   let outcome;
   if(batcher&&op.batchable){
     const batchKey=`DB01:${NAMESPACE}:${tenant}:${op.consistency}:${op.mode}:${request.operation}`;
     outcome=await batcher.submit({
       key:batchKey,
       item:{op,base,auth,operationId,resource,input,requestId},
       deadlineAt:layered.effectiveDeadline,
       signal:bounded,
       executeBatch:executeWithPermit
     }).catch(err=>({status:'failed',code:err?.code||'DB_PLUGIN_DEADLINE'}));
   }else{
     const arr=await executeWithPermit(null);
     outcome=arr[0];
   }

   if(outcome.batchSize)batchSize=outcome.batchSize;
   if(typeof outcome.sharedPermitRoundTrips==='number'&&outcome.sharedPermitRoundTrips>permitRoundTrips)permitRoundTrips=outcome.sharedPermitRoundTrips;
   const metaExtra={permitStatus:outcome.permitStatus||'none',...(outcome.retryAfterMs?{retryAfterMs:outcome.retryAfterMs}:{})};
   if(outcome.status==='unknown')return unknown(metaExtra,op.mode);
   if(outcome.status==='failed')return failed(outcome.code||'DB_PLUGIN_UNAVAILABLE',metaExtra,op.mode);
   recordMetric(true,outcome.status,null,op.mode);
   return result(outcome.status,{output:outcome.output},metaExtra);
 }});
}
