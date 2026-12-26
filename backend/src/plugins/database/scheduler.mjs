import {bootstrapRegistry,expectedIdentity,endpointIdentity} from './registry.mjs';
import {neonSchedulerAdapter} from './provider.mjs';

const fail=(code,extra={})=>Object.assign(Error(code),{code,...extra});
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid=v=>typeof v==='string'&&UUID.test(v)?v.toLowerCase():null;
const positiveBigint=v=>typeof v==='string'&&/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
const makeUuid=()=>crypto.randomUUID();

const PRIORITY_RANK=Object.freeze({interactive:3,normal:2,maintenance:1});
const PRIORITY_WEIGHT=Object.freeze({interactive:4,normal:2,maintenance:1});

function abortPromise(promise,signal){
  if(!signal)return Promise.resolve(promise);
  return new Promise((resolve,reject)=>{
    const onAbort=()=>{cleanup();reject(fail('DB_PLUGIN_DEADLINE'));};
    const cleanup=()=>signal.removeEventListener('abort',onAbort);
    Promise.resolve(promise).then(v=>{cleanup();resolve(v);},e=>{cleanup();reject(e);});
    if(signal.aborted)onAbort();else signal.addEventListener('abort',onAbort,{once:true});
  });
}

/**
 * Bounded priority + weighted-fair tenant queue with aging and instant abort/deadline eviction.
 * Maintenance yields to interactive traffic while aging prevents starvation.
 */
export function createFairQueue({maxDepth=128,now=Date.now,onDepthChange=null}={}) {
  const waiters=[]; // { priority, tenantId, enqueuedAt, deadlineAt, signal, resolve, reject, cleanup }
  let closed=false;
  let lastServedTenant=null;
  let streak=0;
  const emitDepth=()=>{if(typeof onDepthChange==='function')try{onDepthChange(waiters.length);}catch{}};

  function removeWaiter(entry){
    const idx=waiters.indexOf(entry);
    if(idx>=0)waiters.splice(idx,1);
    entry.cleanup();
    emitDepth();
  }

  function score(entry,t){
    const rank=PRIORITY_RANK[entry.priority]||2;
    const waitedMs=Math.max(0,t-entry.enqueuedAt);
    // Aging gradually boosts waiting requests so maintenance cannot starve indefinitely.
    const aged=rank+Math.floor(waitedMs/1000)*0.5;
    const fairPenalty=(entry.tenantId&&entry.tenantId===lastServedTenant&&streak>=(PRIORITY_WEIGHT[entry.priority]||1))?-0.75:0;
    return aged+fairPenalty;
  }

  function pickNext(){
    const t=now();
    // Sweep expired waiters first.
    for(let i=waiters.length-1;i>=0;i--){
      const w=waiters[i];
      if(w.signal?.aborted||t>=w.deadlineAt){
        waiters.splice(i,1);
        w.cleanup();
        w.reject(fail('DB_PLUGIN_DEADLINE'));
      }
    }
    if(!waiters.length){emitDepth();return null;}
    let bestIdx=0,bestScore=score(waiters[0],t);
    for(let i=1;i<waiters.length;i++){
      const s=score(waiters[i],t);
      if(s>bestScore||(s===bestScore&&waiters[i].enqueuedAt<waiters[bestIdx].enqueuedAt)){
        bestIdx=i;bestScore=s;
      }
    }
    const chosen=waiters.splice(bestIdx,1)[0];
    chosen.cleanup();
    if(chosen.tenantId&&chosen.tenantId===lastServedTenant)streak++;
    else{lastServedTenant=chosen.tenantId||null;streak=1;}
    emitDepth();
    return chosen;
  }

  return Object.freeze({
    depth:()=>waiters.length,
    enqueue({priority='normal',tenantId=null,deadlineAt,signal,retryAfterHintMs=50}={}){
      if(closed)return Promise.reject(fail('DB_PLUGIN_NOT_READY'));
      if(signal?.aborted||now()>=deadlineAt)return Promise.reject(fail('DB_PLUGIN_DEADLINE'));
      if(waiters.length>=maxDepth){
        return Promise.reject(fail('DB_PLUGIN_OVERLOADED',{retryAfterMs:Math.max(1,Math.min(5000,retryAfterHintMs*(1+Math.floor(waiters.length/Math.max(1,maxDepth))))) }));
      }
      return new Promise((resolve,reject)=>{
        let timer;
        const onAbort=()=>{
          removeWaiter(entry);
          reject(fail('DB_PLUGIN_DEADLINE'));
        };
        const cleanup=()=>{
          clearTimeout(timer);
          signal?.removeEventListener('abort',onAbort);
        };
        const entry={priority:PRIORITY_RANK[priority]?priority:'normal',tenantId,enqueuedAt:now(),deadlineAt,signal,resolve,reject,cleanup};
        const remaining=Math.max(1,Math.floor(deadlineAt-now()));
        timer=setTimeout(onAbort,remaining);
        signal?.addEventListener('abort',onAbort,{once:true});
        waiters.push(entry);
        emitDepth();
      });
    },
    releaseNext(){
      const next=pickNext();
      if(next)next.resolve(true);
      return Boolean(next);
    },
    drain(){
      closed=true;
      while(waiters.length){
        const w=waiters.shift();
        w.cleanup();
        w.reject(fail('DB_PLUGIN_NOT_READY'));
      }
      emitDepth();
    }
  });
}

/**
 * Dynamic batcher: passes single requests straight through when low traffic / targetBatchSize<=1.
 * Under load groups compatible requests (same key: cluster/namespace/tenant/consistency/mode)
 * and invokes executeBatch(items) once so ONE authoritative permit covers the group.
 */
export function createAdaptiveBatcher({controller,maxBatchSize=8,now=Date.now}={}) {
  const buckets=new Map(); // key -> { items: [], timer }

  async function flushKey(key,executeBatch){
    const bucket=buckets.get(key);
    if(!bucket)return;
    buckets.delete(key);
    clearTimeout(bucket.timer);
    const items=bucket.items;
    if(!items.length)return;
    try{
      const results=await executeBatch(items);
      for(let i=0;i<items.length;i++){
        items[i].resolve(results[i]);
      }
    }catch(err){
      for(const item of items)item.reject(err);
    }
  }

  return Object.freeze({
    submit({key,item,deadlineAt,signal,executeBatch}){
      const prof=controller?.profile?.();
      const target=Math.min(maxBatchSize,Math.max(1,prof?.targetBatchSize??1));
      const windowMs=Math.max(0,Math.min(prof?.batchWindowMs??0,Math.max(0,Math.floor((deadlineAt??now())-now())-1)));
      if(target<=1||windowMs<=0){
        return executeBatch([item]).then(res=>res[0]);
      }
      return new Promise((resolve,reject)=>{
        let bucket=buckets.get(key);
        if(!bucket){
          bucket={items:[],timer:null};
          buckets.set(key,bucket);
          bucket.timer=setTimeout(()=>void flushKey(key,executeBatch),windowMs);
        }
        const entry={...item,resolve,reject};
        const onAbort=()=>{
          const idx=bucket.items.indexOf(entry);
          if(idx>=0){
            bucket.items.splice(idx,1);
            reject(fail('DB_PLUGIN_DEADLINE'));
          }
        };
        if(signal?.aborted){reject(fail('DB_PLUGIN_DEADLINE'));return;}
        signal?.addEventListener('abort',onAbort,{once:true});
        bucket.items.push(entry);
        const origResolve=entry.resolve;
        const origReject=entry.reject;
        entry.resolve=v=>{signal?.removeEventListener('abort',onAbort);origResolve(v);};
        entry.reject=e=>{signal?.removeEventListener('abort',onAbort);origReject(e);};
        if(bucket.items.length>=target){
          void flushKey(key,executeBatch);
        }
      });
    },
    pendingCount(){
      let n=0;for(const b of buckets.values())n+=b.items.length;return n;
    },
    flushAll(executeBatch){
      const keys=[...buckets.keys()];
      return Promise.allSettled(keys.map(k=>flushKey(k,executeBatch)));
    }
  });
}

function schedulerBinding(env){
  const entry=bootstrapRegistry(env).find(e=>e.id==='DB02');
  const instance=expectedIdentity(env,entry);
  const connectionString=entry?env[entry.binding]:null;
  const ready=env.DATABASE_PLUGIN_ENABLED!=='0'&&entry?.configuration==='configured'&&!!endpointIdentity(env.O2_DATABASE_URL)&&!!instance&&!!connectionString;
  return {entry,instance,connectionString,ready};
}

/**
 * Authoritative DB02 permit & shared retry-budget coordinator.
 * Fails closed (DB_PLUGIN_SCHEDULER_UNAVAILABLE) whenever DB02 is missing/unhealthy;
 * NEVER falls back to DB00 or bypasses global hard caps.
 */
export function createPermitCoordinator(env,{adapter=neonSchedulerAdapter,poolId='db01.data',ownerId=makeUuid(),now=Date.now}={}) {
  const {instance,connectionString,ready}=schedulerBinding(env);
  const owner=uuid(ownerId)||makeUuid();

  function client(signal){
    if(!ready)throw fail('DB_PLUGIN_SCHEDULER_UNAVAILABLE');
    if(signal?.aborted)throw fail('DB_PLUGIN_DEADLINE');
    return adapter(connectionString);
  }

  function mapError(err){
    if(err?.code==='P0001'&&typeof err.message==='string'&&/^[A-Z0-9_]+$/.test(err.message)){
      return fail(err.message);
    }
    if(err?.code==='DB_PLUGIN_DEADLINE'||err?.code==='DB_PLUGIN_SCHEDULER_UNAVAILABLE')return err;
    return fail('DB_PLUGIN_SCHEDULER_UNAVAILABLE');
  }

  return Object.freeze({
    ready,
    poolId,
    ownerId:owner,
    async acquirePermit({tenantId=null,operationId=null,operationName=null,units=1,ttlMs,effectiveLimit=null,signal}={}){
      const start=now();
      try{
        const res=await abortPromise(
          client(signal).acquirePermit([instance,poolId,owner,uuid(tenantId),uuid(operationId),operationName||null,units,ttlMs,effectiveLimit??null],signal),
          signal
        );
        const permitMs=Math.max(0,now()-start);
        if(!res||typeof res.granted!=='boolean')throw fail('DB_PLUGIN_SCHEDULER_UNAVAILABLE');
        return {...res,permitMs,permitRoundTrips:1};
      }catch(err){throw mapError(err);}
    },
    async renewPermit({permitId,token,ttlMs,signal}={}){
      try{
        return await abortPromise(client(signal).renewPermit([instance,uuid(permitId),owner,token,ttlMs],signal),signal);
      }catch(err){throw mapError(err);}
    },
    async releasePermit({permitId,token,outcome,signal}={}){
      try{
        const res=await abortPromise(client(signal).releasePermit([instance,uuid(permitId),owner,token,outcome],signal),signal);
        return {...res,permitRoundTrips:1};
      }catch(err){throw mapError(err);}
    },
    async reconcilePermit({permitId,token,reconciledOutcome,signal}={}){
      if(!positiveBigint(String(token)))throw fail('PERMIT_INPUT_INVALID');
      try{
        return await abortPromise(client(signal).reconcilePermit([instance,uuid(permitId),owner,String(token),reconciledOutcome],signal),signal);
      }catch(err){throw mapError(err);}
    },
    async consumeRetryBudget({units=1,signal}={}){
      try{
        return await abortPromise(client(signal).consumeRetryBudget([instance,poolId,units],signal),signal);
      }catch(err){throw mapError(err);}
    },
    async poolStatus({signal}={}){
      try{
        return await abortPromise(client(signal).poolStatus([instance,poolId],signal),signal);
      }catch(err){throw mapError(err);}
    }
  });
}

/**
 * Durable DB02 job scheduler. Executes bounded idempotent steps strictly inside budgetMs
 * (compatible with Cloudflare Worker cron triggers; no browser or unbounded waitUntil dependency).
 */
export function createJobScheduler(env,{adapter=neonSchedulerAdapter,ownerId=makeUuid(),handlers={},now=Date.now}={}) {
  const {instance,connectionString,ready}=schedulerBinding(env);
  const owner=uuid(ownerId)||makeUuid();

  function client(signal){
    if(!ready)throw fail('DB_PLUGIN_SCHEDULER_UNAVAILABLE');
    if(signal?.aborted)throw fail('DB_PLUGIN_DEADLINE');
    return adapter(connectionString);
  }

  function mapError(err){
    if(err?.code==='P0001'&&typeof err.message==='string'&&/^[A-Z0-9_]+$/.test(err.message))return fail(err.message);
    if(err?.code==='DB_PLUGIN_DEADLINE'||err?.code==='DB_PLUGIN_SCHEDULER_UNAVAILABLE')return err;
    return fail('DB_PLUGIN_SCHEDULER_UNAVAILABLE');
  }

  async function enqueue({jobType,tenantId=null,idempotencyKey,payload={},priority=0,delayMs=0,maxAttempts=3,maxLeaseMs=30000,signal}={}){
    try{
      return await abortPromise(
        client(signal).enqueueJob([instance,jobType,uuid(tenantId),idempotencyKey,JSON.stringify(payload),priority,delayMs,maxAttempts,maxLeaseMs],signal),
        signal
      );
    }catch(err){throw mapError(err);}
  }

  async function claim({jobTypes=null,ttlMs=30000,signal}={}){
    try{
      return await abortPromise(client(signal).claimJob([instance,jobTypes,owner,ttlMs],signal),signal);
    }catch(err){throw mapError(err);}
  }

  async function checkpoint({jobId,token,expectedVersion,data=null,renewMs=null,signal}={}){
    try{
      return await abortPromise(
        client(signal).checkpointJob([instance,uuid(jobId),owner,String(token),String(expectedVersion),data===null?null:JSON.stringify(data),renewMs],signal),
        signal
      );
    }catch(err){throw mapError(err);}
  }

  async function complete({jobId,token,expectedVersion,data=null,signal}={}){
    try{
      return await abortPromise(
        client(signal).completeJob([instance,uuid(jobId),owner,String(token),String(expectedVersion),data===null?null:JSON.stringify(data)],signal),
        signal
      );
    }catch(err){throw mapError(err);}
  }

  async function failJob({jobId,token,errorCode='JOB_FAILED',backoffMs=1000,retryable=true,signal}={}){
    try{
      return await abortPromise(
        client(signal).failJob([instance,uuid(jobId),owner,String(token),errorCode,backoffMs,Boolean(retryable)],signal),
        signal
      );
    }catch(err){throw mapError(err);}
  }

  async function cancel({jobId,reason='CANCELLED',signal}={}){
    try{
      return await abortPromise(client(signal).cancelJob([instance,uuid(jobId),reason],signal),signal);
    }catch(err){throw mapError(err);}
  }

  async function status({jobId,signal}={}){
    try{
      return await abortPromise(client(signal).jobStatus([instance,uuid(jobId)],signal),signal);
    }catch(err){throw mapError(err);}
  }

  async function runTick({jobTypes=null,budgetMs=5000,maxSteps=8,leaseTtlMs=5000,signal}={}){
    if(!ready)return {status:'not_ready',processed:0,completed:0,retried:0,failed:0};
    const deadline=now()+Math.max(1,budgetMs);
    let processed=0,completed=0,retried=0,failed=0;
    const types=Array.isArray(jobTypes)&&jobTypes.length?jobTypes:(Object.keys(handlers).length?Object.keys(handlers):null);
    while(processed<maxSteps&&now()<deadline&&!signal?.aborted){
      const remaining=Math.floor(deadline-now());
      if(remaining<=0)break;
      const stepSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(remaining)]):AbortSignal.timeout(remaining);
      const job=await claim({jobTypes:types,ttlMs:Math.max(1,Math.min(leaseTtlMs,remaining)),signal:stepSignal});
      if(!job)break;
      processed++;
      const handler=handlers[job.jobType];
      if(typeof handler!=='function'){
        await failJob({jobId:job.jobId,token:job.leaseToken,errorCode:'JOB_HANDLER_MISSING',backoffMs:0,retryable:false,signal:stepSignal});
        failed++;
        continue;
      }
      try{
        const out=await abortPromise(handler(job,{
          signal:stepSignal,
          checkpoint:(data,ver=job.checkpointVersion,renewMs=null)=>checkpoint({jobId:job.jobId,token:job.leaseToken,expectedVersion:ver,data,renewMs,signal:stepSignal})
        }),stepSignal);
        const nextVersion=out?.checkpointVersion??job.checkpointVersion;
        const nextData=out?.checkpoint??null;
        await complete({jobId:job.jobId,token:job.leaseToken,expectedVersion:nextVersion,data:nextData,signal:stepSignal});
        completed++;
      }catch(err){
        const retryable=err?.retryable!==false;
        const safeCode=typeof err?.code==='string'&&/^[A-Z0-9_]{1,64}$/.test(err.code)?err.code:'JOB_STEP_FAILED';
        const backoffMs=Math.min(60000,250*(2**Math.max(0,Number(job.attempts)||1)));
        await failJob({jobId:job.jobId,token:job.leaseToken,errorCode:safeCode,backoffMs,retryable,signal:stepSignal}).catch(()=>{});
        if(retryable)retried++;else failed++;
      }
    }
    return {status:'ok',processed,completed,retried,failed};
  }

  return Object.freeze({ready,ownerId:owner,enqueue,claim,checkpoint,complete,fail:failJob,cancel,status,runTick});
}
