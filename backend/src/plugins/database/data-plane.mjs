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
 'RESOURCE_TARGET_MISMATCH','RESOURCE_INPUT_INVALID','FENCE_REJECTED','OPERATION_PAYLOAD_CONFLICT','RESOURCE_VERSION_CONFLICT','SYNC_OUTBOX_CAPACITY',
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
   if(signal?.aborted)throw Object.assign(Error('DB_PLUGIN_DEADLINE'),{dispatchState:'NOT_SUBMITTED'});
   let client;
   try{client=createClient(connectionString);}catch{throw Object.assign(Error('DB_PLUGIN_UNAVAILABLE'),{dispatchState:'NOT_SUBMITTED'});}
   if(signal?.aborted)throw Object.assign(Error('DB_PLUGIN_DEADLINE'),{dispatchState:'NOT_SUBMITTED'});
   // Neon HTTP exposes one abort signal for connection/statement/transaction.
   // Client abort never establishes remote SQL termination.
   const rows=await client.query(SQL[key],params,{fetchOptions:{signal}});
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

export function neonResourceRouteAdapter(connectionString,controlInstance,createClient=neon){
 return async (tenant,signal)=>{
   const rows=await createClient(connectionString).query(
     'SELECT cluster_db_plugin.resource_route($1::uuid,$2::uuid) AS value',[controlInstance,tenant],{fetchOptions:{signal}});
   return rows?.length===1?rows[0].value:null;
 };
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
 routeAdapter=neonResourceRouteAdapter,
 controller=null,
 permitCoordinator=null,
 fairQueue=null,
 batcher=null,
 telemetrySink=null,
 retry=false,
 now=Date.now
}={}){
 const entry=bootstrapRegistry(env).find(e=>e.id==='DB01'),instance=expectedIdentity(env,entry),connectionString=env[entry.binding];
 const control=bootstrapRegistry(env).find(e=>e.id==='DB02'),controlId=expectedIdentity(env,control);
 const routingEnabled=env.DATABASE_PLUGIN_ROUTING_ENABLED==='1';
 const resolveRoute=routingEnabled&&control.configuration==='configured'&&controlId?
   routeAdapter(env[control.binding],controlId):null;
 const maxBudget=Number(env.DATABASE_PLUGIN_OPERATION_BUDGET_MS);
 const ready=env.DATABASE_PLUGIN_DATA_ENABLED==='1'&&env.DATABASE_PLUGIN_ENABLED!=='0'&&
   entry.configuration==='configured'&&!!endpointIdentity(env.O2_DATABASE_URL)&&!!instance&&typeof authorize==='function'&&
   Number.isSafeInteger(maxBudget)&&maxBudget>0&&maxBudget<=2147483647;
 const policy=controller?.policy?.()||deriveExecutionPolicy({...env,DATABASE_PLUGIN_OPERATION_BUDGET_MS:Number.isSafeInteger(maxBudget)&&maxBudget>0?String(maxBudget):undefined});
 const ctrl=controller||createAdaptiveController({policy,now});
 const retryEnabled=Boolean(retry)||env.DATABASE_PLUGIN_RETRY_ENABLED==='1';

 async function releaseSafe(permit,outcome,cleanupMs){
   if(!permitCoordinator||!permit?.permitId)return {permitStatus:'none',permitRoundTrips:0,quarantined:false,acknowledged:true};
   if(cleanupMs<=0)return {permitStatus:'quarantined',permitRoundTrips:0,quarantined:true,acknowledged:false};
   const signal=AbortSignal.timeout(Math.max(1,Math.floor(cleanupMs)));
   try{
     const res=await until(permitCoordinator.releasePermit({permitId:permit.permitId,token:permit.token,outcome,signal}),signal);
     const quarantined=res?.status==='QUARANTINED'||outcome==='unknown';
     return {permitStatus:quarantined?'quarantined':'released',permitRoundTrips:res?.permitRoundTrips??1,quarantined,acknowledged:true,confirmedQuarantined:res?.status==='QUARANTINED'};
   }catch{
     // Failed release leaves the grant occupied until quarantine/reconcile proves safety.
     return {permitStatus:'quarantined',permitRoundTrips:1,quarantined:true,acknowledged:false};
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

 const gatewayId=crypto.randomUUID();
 const deadlineResult=()=>({status:'failed',code:'DB_PLUGIN_DEADLINE'});
 const transportUnknown=()=>({status:'unknown'});
 const schedulerError=err=>err?.code&&SAFE_ERRORS.has(err.code)?err.code:
   err?.code==='DB_PLUGIN_DEADLINE'?'DB_PLUGIN_DEADLINE':'DB_PLUGIN_SCHEDULER_UNAVAILABLE';
 const alive=it=>!it.signal.aborted&&now()<it.workDeadline;
 const timeLeft=it=>Math.max(0,Math.floor(it.workDeadline-now()));
 const sameAuthority=(a,b)=>uuid(b?.tenantId)===a.tenantId&&safeTime(b?.deadlineAt)&&
   (a.epoch??null)===(b.epoch??null)&&(a.leaseOwner??null)===(uuid(b.leaseOwner)??null)&&
   (a.leaseToken??null)===(b.leaseToken??null);
 // Do not let one participant's AbortSignal cancel a batch-wide authority RPC.
 // The RPC has its own bounded signal and stops when every recipient is gone.
 async function sharedCall(items,ms,fn){
   const allStopped=new AbortController();
   const stopIfEmpty=()=>{if(!items.some(alive))allStopped.abort();};
   for(const it of items)it.signal.addEventListener('abort',stopIfEmpty,{once:true});
   stopIfEmpty();
   const signal=AbortSignal.any([allStopped.signal,AbortSignal.timeout(Math.max(1,Math.floor(ms)))]);
   try{
     if(signal.aborted)throw Object.assign(Error('DB_PLUGIN_DEADLINE'),{code:'DB_PLUGIN_DEADLINE'});
     return await until(fn(signal),signal);
   }finally{for(const it of items)it.signal.removeEventListener('abort',stopIfEmpty);}
 }

 async function executeWithPermit(items){
   const id=crypto.randomUUID(),started=now(),metrics={sqlRoundTrips:0,adapterCalls:0,confirmedSqlRoundTrips:0,unknownSqlRoundTrips:0,unsubmittedAdapterCalls:0,permitRoundTrips:0,permitUnknownAcks:0,observedQuarantinedPermitUnits:0,possibleQuarantinedPermitUnits:0};
   const results=new Map(),finish=(it,result)=>results.set(it,result);
   const eligible=()=>items.filter(it=>!results.has(it)&&alive(it));
   const evict=()=>{for(const it of items)if(!results.has(it)&&!alive(it))finish(it,deadlineResult());};
   let permit=null,permitStatus='none',quarantined=false,remoteUnknown=false,dispatched=false,leaseDeadline=Infinity;
   let permitOwner=null;
   const settleMissing=result=>{for(const it of items)if(!results.has(it))finish(it,result);};
   const countPermit=it=>{metrics.permitRoundTrips++;it.metrics.permitRoundTrips++;};
   const count=(it,key,n=1)=>{metrics[key]+=n;it.metrics[key]+=n;};
   for(const it of items){it.metrics.batchId=id;it.metrics.batchSize=items.length;}
   try{
     evict();
     if(permitCoordinator){
       let grant=null,reArbitrating=false;
       while(eligible().length){
         if(reArbitrating){
           for(const it of eligible())if(now()>=it.queueDeadline)finish(it,{status:'failed',code:'POOL_EXHAUSTED',retryAfterMs:grant?.retryAfterMs});
         }
         const live=eligible().filter(it=>it.permitSpent<it.layered.permitBudgetMs);
         for(const it of eligible())if(!live.includes(it))finish(it,deadlineResult());
         if(!live.length)break;
         const first=live[0];permitOwner=first;
         const ttlMs=Math.max(1,Math.min(policy.permitTtlMs,Math.max(...live.map(timeLeft))));
         const permBudget=Math.min(Math.max(...live.map(it=>Math.min(timeLeft(it),it.layered.permitBudgetMs-it.permitSpent))),ttlMs);
         if(permBudget<=0)break;
         const permStart=now();
         try{
           grant=await sharedCall(live,permBudget,signal=>{
             countPermit(first);
             return permitCoordinator.acquirePermit({
               tenantId:first.auth.tenantId,
               operationId:first.op.mode==='mutation'&&live.length===1?first.operationId:null,
               operationName:first.operationName,
               units:live.length,ttlMs,effectiveLimit:ctrl.profile().targetConcurrency,signal
             });
           });
         }catch(err){
           // A lost acquire acknowledgement may have allocated capacity. No
           // SQL dispatch or automatic second acquire under this uncertainty.
           const code=schedulerError(err);
           if(!SAFE_ERRORS.has(code)){count(first,'permitUnknownAcks');metrics.possibleQuarantinedPermitUnits+=live.length;}
           settleMissing({status:'failed',code});
           break;
         }finally{
           const elapsed=Math.max(0,now()-permStart);
           for(const it of live){it.permitSpent+=elapsed;it.metrics.permitMs+=elapsed;}
         }
         if(grant.granted){
           permit=grant;permitStatus='active';
           for(const it of live)it.metrics.permitStatus='active';
           const reported=Date.parse(grant.leaseUntil??'');
           // Local send time + requested TTL is a conservative lower bound.
           leaseDeadline=Math.min(permStart+ttlMs,Number.isFinite(reported)?reported:Infinity);
           break;
         }
         if(!fairQueue||grant.reason!=='POOL_EXHAUSTED'){
           settleMissing({status:'failed',code:grant.reason||'POOL_EXHAUSTED',retryAfterMs:grant.retryAfterMs});break;
         }
         evict();
         const waiting=eligible().filter(it=>now()<it.queueDeadline);
         for(const it of eligible())if(!waiting.includes(it))finish(it,{status:'failed',code:'POOL_EXHAUSTED',retryAfterMs:grant.retryAfterMs});
         if(!waiting.length)break;
         const queueDeadline=Math.max(...waiting.map(it=>it.queueDeadline));
         // The queue wakes on release or a bounded, jittered re-arbitration
         // timer. A wake NEVER grants capacity; each attempt contacts DB02.
         reArbitrating=true;
         try{
           await sharedCall(waiting,Math.max(1,queueDeadline-now()),signal=>fairQueue.enqueue({
             priority:first.priority,tenantId:first.auth.tenantId,deadlineAt:queueDeadline,signal,retryAfterHintMs:grant.retryAfterMs||50
           }));
         }catch(err){
           settleMissing({status:'failed',code:err?.code||'DB_PLUGIN_OVERLOADED',retryAfterMs:err?.retryAfterMs||grant.retryAfterMs});break;
         }
       }
       if(!permit)settleMissing(deadlineResult());
     }
     evict();
     for(const it of items)it.metrics.queueWaitMs=Math.max(0,now()-it.admittedAt-it.metrics.permitMs);
     if(eligible().length){
     // All item operations share exactly the granted number of slots; no
     // retries overlap an unconfirmed remote execution.
     const participants=eligible();
     const provider=adapter(connectionString);
     await Promise.all(participants.map(async it=>{
       const cap=Math.min(it.workDeadline,leaseDeadline,now()+it.layered.executionBudgetMs);
       if(now()>=cap||!alive(it)){finish(it,deadlineResult());return;}
       const execSignal=AbortSignal.any([it.signal,AbortSignal.timeout(Math.max(1,Math.floor(cap-now())))]);
       let current;
       try{
         current=await until(authorize(it.context,it.op,{signal:execSignal,requestId:it.requestId,operationId:it.operationId,input:it.input}),execSignal);
       }catch{
         finish(it,execSignal.aborted?deadlineResult():{status:'failed',code:'DB_PLUGIN_DENIED'});return;
       }
       // A refreshed authorization can only shorten the originally granted
       // deadline. Never adopt a new tenant, epoch, lease owner or token.
       if(!sameAuthority(it.auth,current)){finish(it,{status:'failed',code:'DB_PLUGIN_DENIED'});return;}
       let deadline=Math.min(cap,current.deadlineAt-it.layered.cleanupReserveMs);
       if(execSignal.aborted||now()>=deadline){finish(it,deadlineResult());return;}
       let bounded=AbortSignal.any([execSignal,AbortSignal.timeout(Math.max(1,Math.floor(deadline-now())))]);
       const maxTries=retryEnabled?1+policy.maxRetries:1;
       ctrl.onDispatchStart();
       let itemUnknown=false;
       try{
         if(resolveRoute){
           let route;
           count(it,'adapterCalls');count(it,'sqlRoundTrips');
           try{
             route=await until(resolveRoute(it.auth.tenantId,bounded),bounded);
             count(it,'confirmedSqlRoundTrips');
           }catch(error){
             if(error?.code==='P0001')count(it,'confirmedSqlRoundTrips');
             else{remoteUnknown=true;itemUnknown=true;count(it,'unknownSqlRoundTrips');}
             finish(it,{status:'failed',code:bounded.aborted?'DB_PLUGIN_DEADLINE':'DB_PLUGIN_ROUTE_UNAVAILABLE'});return;
           }
           if(!object(route)||route.namespace!==NAMESPACE||!positiveBigint(route.version)||route.node!==entry.nodeId||route.instance!==instance||
             !Number.isInteger(route.hash)||!Number.isInteger(route.lower)||!Number.isInteger(route.upper)||
             route.lower<0||route.upper>65536||route.hash<route.lower||route.hash>=route.upper){
             finish(it,{status:'failed',code:'DB_PLUGIN_ROUTE_UNAVAILABLE'});return;
           }
           it.metrics.routeVersion=route.version;
         }
         for(let tries=0;tries<maxTries;tries++){
           it.metrics.attempt=tries+1;
           if(bounded.aborted||now()>=deadline){finish(it,deadlineResult());return;}
           try{
             it.metrics.dispatched=true;dispatched=true;
             metrics.adapterCalls++;it.metrics.adapterCalls++;
             metrics.sqlRoundTrips++;it.metrics.sqlRoundTrips++;
             const out=await dispatchSingle(provider,it.op,it.base,it.auth,it.operationId,it.resource,it.input,bounded);
             count(it,'confirmedSqlRoundTrips');
             // A completed lookup with no receipt is logically UNKNOWN,
             // but its own SQL has completed. Never release the old mutation.
             if(out.status==='unknown'&&it.op.mode==='mutation'){remoteUnknown=true;itemUnknown=true;}
             finish(it,out);return;
           }catch(error){
             const before=error?.dispatchState==='NOT_SUBMITTED';
             if(before){metrics.sqlRoundTrips--;it.metrics.sqlRoundTrips--;it.metrics.dispatched=it.metrics.sqlRoundTrips>0;count(it,'unsubmittedAdapterCalls');}
             const safeSql=error?.code==='P0001'&&SAFE_ERRORS.has(error.message);
             // These are server-reported statement terminations, NOT HTTP timeouts.
             const confirmedStopped=safeSql||['40001','40P01','57014','55P03','53300'].includes(error?.code);
             if(confirmedStopped&&!before)count(it,'confirmedSqlRoundTrips');
             if(safeSql){finish(it,{status:'failed',code:error.message});return;}
             if(!before&&!confirmedStopped){
               // Client-abort/lost ACK can leave even a read running remotely.
               // Quarantine; do NOT submit another statement on its permit.
               remoteUnknown=true;itemUnknown=true;count(it,'unknownSqlRoundTrips');
               finish(it,it.op.mode==='read'?{status:'failed',code:bounded.aborted?'DB_PLUGIN_DEADLINE':'DB_PLUGIN_UNAVAILABLE'}:transportUnknown());
               return;
             }
             // Only known pre-submit failures or read-only confirmed SQL
             // termination can be retried. Never replay dispatched mutations.
             if(it.op.mode==='lookup'){finish(it,transportUnknown());return;}
             const errCode=bounded.aborted?'DB_PLUGIN_DEADLINE':before?'DB_PLUGIN_UNAVAILABLE':error.code;
             const cls=classifyExecutionError(errCode,{dispatched:!before,mode:it.op.mode});
             if(!cls.retryable||(!before&&it.op.mode==='mutation')||tries+1>=maxTries||bounded.aborted){
               finish(it,{status:'failed',code:errCode});return;
             }
             if(permitCoordinator){
               try{
                 countPermit(it);
                 const rb=await until(permitCoordinator.consumeRetryBudget({units:1,signal:bounded}),bounded);
                 if(!rb.allowed){finish(it,{status:'failed',code:'RETRY_BUDGET_EXHAUSTED',retryAfterMs:rb.retryAfterMs});return;}
               }catch{count(it,'permitUnknownAcks');finish(it,{status:'failed',code:'DB_PLUGIN_SCHEDULER_UNAVAILABLE'});return;}
             }
             const retryAfter=Number.isSafeInteger(error?.retryAfterMs)&&error.retryAfterMs>=0?error.retryAfterMs:0;
             const delay=ctrl.nextRetryDelayMs(tries,retryAfter);
             if(delay>=deadline-now()){finish(it,{status:'failed',code:'DB_PLUGIN_DEADLINE',...(retryAfter?{retryAfterMs:retryAfter}:{})});return;}
             await sleep(delay,bounded);
             // Permissions may have been revoked during backoff. Never
             // replace the pinned authority or extend the prior deadline.
             if(bounded.aborted||now()>=deadline){finish(it,deadlineResult());return;}
             try{
               current=await until(authorize(it.context,it.op,{signal:bounded,requestId:it.requestId,operationId:it.operationId,input:it.input}),bounded);
             }catch{finish(it,bounded.aborted?deadlineResult():{status:'failed',code:'DB_PLUGIN_DENIED'});return;}
             if(!sameAuthority(it.auth,current)){finish(it,{status:'failed',code:'DB_PLUGIN_DENIED'});return;}
             deadline=Math.min(deadline,current.deadlineAt-it.layered.cleanupReserveMs);
             if(now()>=deadline){finish(it,deadlineResult());return;}
             bounded=AbortSignal.any([bounded,AbortSignal.timeout(Math.max(1,Math.floor(deadline-now())))]);
           }
         }
       }finally{ctrl.onDispatchEnd(itemUnknown?'unknown':results.get(it)?.status||'failed');}
     }));
     }
   }catch{
     // A shared setup failure is deterministic before dispatch. Any unexpected
     // exception after submission is conservatively treated as uncertainty.
     if(dispatched)remoteUnknown=true;
     settleMissing(dispatched?transportUnknown():{status:'failed',code:'DB_PLUGIN_UNAVAILABLE'});
   }finally{
     if(permit){
       const cleanupMs=Math.max(0,Math.min(Math.max(...items.map(it=>it.layered.cleanupReserveMs)),
         Math.floor(Math.max(...items.map(it=>it.layered.effectiveDeadline))-now())));
       const relOutcome=remoteUnknown?'unknown':!dispatched?'cancelled_before_dispatch':
         [...results.values()].every(r=>r.status==='committed'||r.status==='ok')?'committed':
         items.every(it=>it.op.mode==='lookup')?'ok':'failed';
       const rel=await releaseSafe(permit,relOutcome,cleanupMs);
       metrics.permitRoundTrips+=rel.permitRoundTrips;
       if(permitOwner)permitOwner.metrics.permitRoundTrips+=rel.permitRoundTrips;
       quarantined=rel.quarantined;permitStatus=rel.permitStatus;
       const units=Number.isSafeInteger(permit.units)?permit.units:items.length;
       if(rel.confirmedQuarantined)metrics.observedQuarantinedPermitUnits+=units;
       else if(quarantined)metrics.possibleQuarantinedPermitUnits+=units;
       if(rel.permitRoundTrips&&!rel.acknowledged){metrics.permitUnknownAcks++;if(permitOwner)permitOwner.metrics.permitUnknownAcks++;}
       fairQueue?.releaseNext?.();
     }
     const physical={kind:'batch',batchId:id,cluster:'DB01',node:entry.nodeId,physical:true,
       durationMs:Math.max(0,now()-started),batchSize:items.length,batchSqlRoundTrips:metrics.sqlRoundTrips,
       batchPermitRoundTrips:metrics.permitRoundTrips,adapterCalls:metrics.adapterCalls,
       confirmedSqlRoundTrips:metrics.confirmedSqlRoundTrips,unknownSqlRoundTrips:metrics.unknownSqlRoundTrips,
       unsubmittedAdapterCalls:metrics.unsubmittedAdapterCalls,permitUnknownAcks:metrics.permitUnknownAcks,
       observedQuarantinedPermitUnits:metrics.observedQuarantinedPermitUnits,possibleQuarantinedPermitUnits:metrics.possibleQuarantinedPermitUnits,
       countSource:'adapter-attempts-not-confirmed-remote-execution',permitId:permit?.permitId??null,permitStatus,quarantined};
     ctrl.recordPhysical?.({...physical,sqlRoundTrips:metrics.sqlRoundTrips,permitRoundTrips:metrics.permitRoundTrips});
     if(typeof telemetrySink==='function')try{telemetrySink(physical);}catch{}
     for(const it of items){it.metrics.quarantined=quarantined;it.metrics.permitStatus=permitStatus;}
   }
   return items.map(it=>results.get(it)||deadlineResult());
 }

 return Object.freeze({async execute(request,context,{signal:callerSignal}={}){
   const requestId=uuid(request?.requestId),traceId=uuid(request?.traceId),operationId=uuid(request?.operationId);
   const started=now(),metrics={sqlRoundTrips:0,adapterCalls:0,confirmedSqlRoundTrips:0,unknownSqlRoundTrips:0,unsubmittedAdapterCalls:0,
     permitRoundTrips:0,permitUnknownAcks:0,queueWaitMs:0,permitMs:0,countSource:'adapter-attempts-not-confirmed-remote-execution',
     attempt:0,batchSize:1,quarantined:false,dispatched:false,permitStatus:'none'};
   const makeMeta=(extra={})=>({cluster:'DB01',node:entry.nodeId,...metrics,
     durationMs:Math.max(0,now()-started),attempt:Math.max(1,metrics.attempt),...extra});
   const result=(status,extra,metaExtra)=>({
     version:1,requestId,...(traceId?{traceId}:{}),...(operationId?{operationId}:{}),status,...extra,meta:makeMeta(metaExtra)
   });
   const recordMetric=(ok,outcome,errorCode,mode)=>{
     // Physical DB calls are counted separately once per batch, including
     // batches whose callers have timed out before cleanup completes.
     const sample={kind:'item',cluster:'DB01',node:entry.nodeId,requestId,traceId,operationId,
       durationMs:Math.max(0,now()-started),ok,outcome,errorCode,mode,...metrics,physicalAccounted:typeof ctrl.recordPhysical==='function'};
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
   const operationName=request.operation;
   if(!ready||routingEnabled&&(!resolveRoute||!permitCoordinator))return failed('DB_PLUGIN_NOT_READY',undefined,op.mode,true);
   const deadline=Math.min(request.deadlineAt,started+maxBudget);
   if(deadline<=now()||callerSignal?.aborted)return failed('DB_PLUGIN_DEADLINE',undefined,op.mode);
   const initial=AbortSignal.timeout(Math.max(1,Math.floor(deadline-now())));
   const signal=callerSignal?AbortSignal.any([initial,callerSignal]):initial;
   let authorized;
   try{authorized=await until(authorize(context,op,{signal,requestId,operationId,input}),signal);}catch{return failed(signal.aborted?'DB_PLUGIN_DEADLINE':'DB_PLUGIN_DENIED',undefined,op.mode);}
   const tenant=uuid(authorized?.tenantId);
   if(!tenant||!safeTime(authorized?.deadlineAt))return failed('DB_PLUGIN_DENIED',undefined,op.mode);
   const auth=Object.freeze({tenantId:tenant,deadlineAt:authorized.deadlineAt,
     epoch:authorized.epoch,leaseOwner:uuid(authorized.leaseOwner),leaseToken:authorized.leaseToken});
   const admittedAt=now();
   metrics.authorizationMs=Math.max(0,admittedAt-started);
   const layered=ctrl.computeDeadlines({requestDeadlineAt:deadline,authDeadlineAt:auth.deadlineAt,startedAt:admittedAt,needsPermit:!!permitCoordinator});
   if(!layered.ok||signal.aborted)return failed('DB_PLUGIN_DEADLINE',undefined,op.mode);
   const bounded=AbortSignal.any([signal,AbortSignal.timeout(layered.totalRemainingMs)]);
   metrics.budgets={queueMs:layered.queueBudgetMs,permitMs:layered.permitBudgetMs,executionMs:layered.executionBudgetMs,
     cleanupReservedMs:layered.cleanupReserveMs,connectionSqlTransaction:'combined-http-client-abort',serverTimeoutEnforced:false};
   if(op.mode!=='lookup'&&!positiveBigint(auth.epoch))return failed('DB_PLUGIN_DENIED',undefined,op.mode);
   if(op.mode==='mutation'&&(!auth.leaseOwner||!positiveBigint(auth.leaseToken)))return failed('DB_PLUGIN_DENIED',undefined,op.mode);
   const admission=ctrl.canAdmit();
   if(!admission.allowed)return failed(admission.code,{retryAfterMs:admission.retryAfterMs},op.mode);
   const workDeadline=layered.effectiveDeadline-layered.cleanupReserveMs;
   const item={op,base:[instance,tenant],auth,operationId,operationName,resource:uuid(input.resourceId),input,requestId,context,priority,
     signal:bounded,workDeadline,queueDeadline:admittedAt+layered.queueBudgetMs,admittedAt,layered,permitSpent:0,metrics};
   let outcome;
   if(batcher&&op.batchable&&!admission.halfOpenProbe){
     // Sharing a global batcher never mixes separate gateway/authorization
     // instances. Same tenant, target, consistency, epoch and priority only.
     const batchKey=JSON.stringify([gatewayId,'DB01',entry.nodeId,instance,NAMESPACE,tenant,auth.epoch,
       auth.leaseOwner,auth.leaseToken,op.consistency,op.mode,operationName,priority]);
     outcome=await batcher.submit({key:batchKey,item,deadlineAt:workDeadline,signal:bounded,
       maxWaitMs:layered.queueBudgetMs,executeBatch:executeWithPermit}).catch(err=>{
         // The batch may still be draining the shared grant. Don't report
         // an authoritative release or pretend remote cancellation happened.
         if(metrics.permitStatus==='active'){metrics.permitStatus='settlement_pending';metrics.quarantined=null;}
         return {status:'failed',code:err?.code||'DB_PLUGIN_DEADLINE'};
       });
   }else{
     const arr=await executeWithPermit([item]);outcome=arr[0];
   }
   const metaExtra={...(outcome.retryAfterMs?{retryAfterMs:outcome.retryAfterMs}:{})};
   if(outcome.status==='unknown')return unknown(metaExtra,op.mode);
   if(outcome.status==='failed')return failed(outcome.code||'DB_PLUGIN_UNAVAILABLE',metaExtra,op.mode);
   recordMetric(true,outcome.status,null,op.mode);
   return result(outcome.status,{output:outcome.output},metaExtra);
 }});
}
