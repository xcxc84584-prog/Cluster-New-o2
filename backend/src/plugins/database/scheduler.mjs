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
export function createFairQueue({maxDepth=128,now=Date.now,random=Math.random,onDepthChange=null}={}) {
  const waiters=[]; // { priority, tenantId, enqueuedAt, deadlineAt, signal, resolve, reject, cleanup }
  let closed=false;
  let lastServedTenant=null;
  let streak=0;
  // An isolate cannot observe releases in other isolates. A single bounded,
  // jittered queue pulse wakes one eligible waiter to re-arbitrate with DB02.
  // It is never a grant, and is not an independent source of capacity.
  const MIN_RECHECK_MS=100, MAX_RECHECK_MS=2000;
  let pulseTimer=null,nextPulseAt=0;
  const retryDelay=hint=>Math.round(Math.max(MIN_RECHECK_MS,Math.min(MAX_RECHECK_MS,
    (Number.isFinite(hint)?Math.max(0,hint):MIN_RECHECK_MS)*(0.8+0.4*Math.max(0,Math.min(1,random()))))));
  function schedulePulse(){
    clearTimeout(pulseTimer);pulseTimer=null;
    if(closed||!waiters.length)return;
    const earliest=Math.min(...waiters.map(w=>w.retryAt));
    const delay=Math.max(1,Math.ceil(Math.max(earliest,nextPulseAt)-now()));
    pulseTimer=setTimeout(()=>{
      pulseTimer=null;nextPulseAt=now()+MIN_RECHECK_MS;
      const next=pickNext(true);if(next)next.resolve(true);
      schedulePulse();
    },delay);
  }
  const emitDepth=()=>{if(typeof onDepthChange==='function')try{onDepthChange(waiters.length);}catch{}};

  function removeWaiter(entry){
    const idx=waiters.indexOf(entry);
    if(idx>=0)waiters.splice(idx,1);
    entry.cleanup();
    emitDepth();
    schedulePulse();
  }

  function score(entry,t){
    const rank=PRIORITY_RANK[entry.priority]||2;
    const waitedMs=Math.max(0,t-entry.enqueuedAt);
    // Aging gradually boosts waiting requests so maintenance cannot starve indefinitely.
    const aged=rank+Math.floor(waitedMs/1000)*0.5;
    const fairPenalty=(entry.tenantId&&entry.tenantId===lastServedTenant&&streak>=(PRIORITY_WEIGHT[entry.priority]||1))?-0.75:0;
    return aged+fairPenalty;
  }

  function pickNext(eligibleOnly=false){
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
    let bestIdx=-1,bestScore=-Infinity;
    for(let i=0;i<waiters.length;i++){
      if(eligibleOnly&&waiters[i].retryAt>t)continue;
      const s=score(waiters[i],t);
      if(bestIdx===-1||s>bestScore||(s===bestScore&&waiters[i].enqueuedAt<waiters[bestIdx].enqueuedAt)){
        bestIdx=i;bestScore=s;
      }
    }
    if(bestIdx===-1)return null;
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
      if(!Number.isFinite(deadlineAt)||signal?.aborted||now()>=deadlineAt)return Promise.reject(fail('DB_PLUGIN_DEADLINE'));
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
        const entry={priority:PRIORITY_RANK[priority]?priority:'normal',tenantId,enqueuedAt:now(),retryAt:now()+retryDelay(retryAfterHintMs),deadlineAt,signal,resolve,reject,cleanup};
        const remaining=Math.max(1,Math.floor(deadlineAt-now()));
        timer=setTimeout(onAbort,remaining);
        signal?.addEventListener('abort',onAbort,{once:true});
        waiters.push(entry);
        emitDepth();schedulePulse();
      });
    },
    releaseNext(){
      const next=pickNext();
      if(next)next.resolve(true);
      schedulePulse();return Boolean(next);
    },
    drain(){
      closed=true;clearTimeout(pulseTimer);pulseTimer=null;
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
  const buckets=new Map();
  const maxPending=Math.max(1,controller?.policy?.()?.maxQueueDepth??128);
  const pendingCount=()=>{let n=0;for(const b of buckets.values())n+=b.items.length;return n;};

  async function flushKey(key){
    const bucket=buckets.get(key);
    if(!bucket)return;
    buckets.delete(key);
    clearTimeout(bucket.timer);
    const entries=bucket.items.filter(e=>{
      if(e.signal?.aborted||now()>=e.deadlineAt){e.reject(fail('DB_PLUGIN_DEADLINE'));return false;}
      return true;
    });
    if(!entries.length)return;
    // Every item carries its own deadline and signal; executeBatch may never
    // derive them from the first submitter or its closure.
    try{
      const results=await bucket.executeBatch(entries.map(e=>e.item));
      if(!Array.isArray(results)||results.length!==entries.length)throw fail('DB_PLUGIN_INVALID_BATCH_RESULT');
      for(let i=0;i<entries.length;i++)entries[i].resolve(results[i]);
    }catch(err){
      for(const e of entries)e.reject(err);
    }
  }
  function arm(key,bucket){
    clearTimeout(bucket.timer);
    bucket.timer=setTimeout(()=>void flushKey(key),Math.max(0,bucket.flushAt-now()));
  }

  return Object.freeze({
    submit({key,item,deadlineAt=Number.POSITIVE_INFINITY,signal,maxWaitMs=Number.POSITIVE_INFINITY,executeBatch}){
      if(signal?.aborted||now()>=deadlineAt)return Promise.reject(fail('DB_PLUGIN_DEADLINE'));
      const scopedItem={...item,signal:signal??item?.signal,deadlineAt};
      const prof=controller?.profile?.();
      // Batches may not inflate the learned concurrency target.
      const target=Math.min(maxBatchSize,Math.max(1,prof?.targetBatchSize??1),Math.max(1,prof?.targetConcurrency??maxBatchSize));
      const windowMs=Math.max(0,Math.min(prof?.batchWindowMs??0,maxWaitMs,Math.floor(deadlineAt-now())-1));
      if(target<=1||windowMs<=0){
        // Even a low-traffic passthrough uses the same per-item contract.
        return Promise.resolve().then(()=>executeBatch([scopedItem])).then(res=>{
          if(!Array.isArray(res)||res.length!==1)throw fail('DB_PLUGIN_INVALID_BATCH_RESULT');
          return res[0];
        });
      }
      if(pendingCount()>=maxPending)return Promise.reject(fail('DB_PLUGIN_OVERLOADED',{retryAfterMs:Math.max(1,windowMs)}));
      return new Promise((resolve,reject)=>{
        let bucket=buckets.get(key);
        if(!bucket){
          bucket={items:[],timer:null,flushAt:now()+windowMs,executeBatch};
          buckets.set(key,bucket);
          arm(key,bucket);
        }else if(now()+windowMs<bucket.flushAt){
          bucket.flushAt=now()+windowMs;
          arm(key,bucket);
        }
        let settled=false;
        const finish=(fn,v)=>{
          if(settled)return;
          settled=true;
          signal?.removeEventListener('abort',onAbort);
          fn(v);
        };
        const entry={item:scopedItem,deadlineAt,signal,resolve:v=>finish(resolve,v),reject:e=>finish(reject,e)};
        const onAbort=()=>{
          // Cancellation after dispatch is handled by that item's execution
          // signal. Queued cancellation removes only this item.
          if(buckets.get(key)===bucket){
            const idx=bucket.items.indexOf(entry);
            if(idx>=0)bucket.items.splice(idx,1);
            if(!bucket.items.length){clearTimeout(bucket.timer);buckets.delete(key);}
          }
          entry.reject(fail('DB_PLUGIN_DEADLINE'));
        };
        signal?.addEventListener('abort',onAbort,{once:true});
        bucket.items.push(entry);
        if(signal?.aborted){onAbort();return;}
        if(bucket.items.length>=target)void flushKey(key);
      });
    },
    pendingCount,
    flushAll(){
      return Promise.allSettled([...buckets.keys()].map(k=>flushKey(k)));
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
    async acquirePermit({tenantId=null,operationId=null,operationName=null,units=1,ttlMs,effectiveLimit=null,realtime=false,signal}={}){
      const start=now();
      try{
        const res=await abortPromise(
          client(signal).acquirePermit([instance,poolId,owner,uuid(tenantId),uuid(operationId),operationName||null,units,ttlMs,effectiveLimit??null,realtime===true],signal),
          signal
        );
        const permitMs=Math.max(0,now()-start);
        if(!res||typeof res.granted!=='boolean')throw fail('DB_PLUGIN_SCHEDULER_UNAVAILABLE');
        // An ambiguous grant ACK occupies possible capacity, but must not
        // authorize any data-plane SQL without a valid authoritative identity.
        if(res.granted && (!uuid(res.permitId)||!positiveBigint(String(res.token))||
          (res.units!==undefined&&res.units!==units)||
          (res.leaseUntil!==undefined&&(!Number.isFinite(Date.parse(res.leaseUntil))||Date.parse(res.leaseUntil)<=now()))))
          throw fail('DB_PLUGIN_SCHEDULER_UNAVAILABLE');
        return {...res,permitMs,permitRoundTrips:1};
      }catch(err){throw mapError(err);}
    },
    async executeFenced({permitId,token,operationName,params,timeoutMs=15000,signal}={}){
      if(poolId!=='db02.state'||!uuid(permitId)||!positiveBigint(String(token))||!Array.isArray(params))throw fail('PERMIT_INPUT_INVALID');
      // Keep SQL error codes intact for existing state/control diagnostics.
      // The SQL gateway alone selects the fixed operation and consumes its grant.
      return abortPromise(client(signal).executeFenced([instance,uuid(permitId),owner,String(token),operationName,JSON.stringify(params)],signal,timeoutMs),signal);
    },
    async transferPermit({permitId,token,lane,signal}={}){
      if(poolId!=='db02.state'||!uuid(permitId)||!positiveBigint(String(token)))throw fail('PERMIT_INPUT_INVALID');
      try{return await abortPromise(client(signal).transferPermit([instance,uuid(permitId),owner,String(token),lane],signal),signal);}
      catch(e){throw mapError(e);}
    },
    async sweepPermits({signal}={}){
      if(poolId!=='db02.state')throw fail('PERMIT_INPUT_INVALID');
      try{return await abortPromise(client(signal).sweepPermits([instance],signal),signal);}
      catch(e){throw mapError(e);}
    },
    async renewPermit({permitId,token,ttlMs,signal}={}){
      try{
        return await abortPromise(client(signal).renewPermit([instance,uuid(permitId),owner,token,ttlMs],signal),signal);
      }catch(err){throw mapError(err);}
    },
    async releasePermit({permitId,token,outcome,signal}={}){
      try{
        const res=await abortPromise(client(signal).releasePermit([instance,uuid(permitId),owner,token,outcome],signal),signal);
        if(!res||!['RELEASED','QUARANTINED'].includes(res.status)||
          (res.permitId!==undefined&&uuid(res.permitId)!==uuid(permitId)))
          throw fail('DB_PLUGIN_SCHEDULER_UNAVAILABLE');
        return {...res,permitRoundTrips:1};
      }catch(err){throw mapError(err);}
    },
    // Runtime reconciliation only reads already-attested terminal status.
    // No result claim/timeout/receipt absence can release quarantined capacity.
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
  // Snapshot the trusted registration capabilities. A null/empty filter in SQL
  // means "all jobs", and must never be sent by a worker with no handlers.
  const typeName=v=>typeof v==='string'&&/^[a-z][a-z0-9._-]{0,63}$/.test(v);
  const registered=new Map(Object.entries(handlers||{}).filter(([type,fn])=>typeName(type)&&typeof fn==='function'));
  const supported=Object.freeze([...registered.keys()]);
  function eligible(jobTypes){
    if(jobTypes==null)return supported;
    if(!Array.isArray(jobTypes)||jobTypes.some(t=>!typeName(t)))throw fail('JOB_INPUT_INVALID');
    const wanted=new Set(jobTypes);
    return supported.filter(t=>wanted.has(t));
  }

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
    const types=eligible(jobTypes);
    if(!types.length)return null; // no claim, no SQL, no attempt consumed
    try{
      const job=await abortPromise(client(signal).claimJob([instance,types,owner,ttlMs],signal),signal);
      if(job===null)return null;
      if(!job||!types.includes(job.jobType)||!registered.has(job.jobType)||job.leaseOwner!==owner||
         !uuid(job.jobId)||!positiveBigint(job.leaseToken)||
         typeof job.checkpointVersion!=='string'||!/^\d{1,19}$/.test(job.checkpointVersion)){
        // An incompatible/malformed authority response is indeterminate. Do not
        // execute a handler or consume more retries by marking the job failed.
        throw fail('JOB_CLAIM_TYPE_MISMATCH');
      }
      return job;
    }catch(err){if(err?.code==='JOB_CLAIM_TYPE_MISMATCH')throw err;throw mapError(err);}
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
    const summary={status:'ok',processed:0,completed:0,retried:0,failed:0,unknown:0};
    if(!ready)return {...summary,status:'not_ready'};
    if(!Number.isSafeInteger(budgetMs)||budgetMs<1||budgetMs>2147483647||
       !Number.isSafeInteger(maxSteps)||maxSteps<1||
       !Number.isSafeInteger(leaseTtlMs)||leaseTtlMs<1||leaseTtlMs>2147483647)throw fail('JOB_INPUT_INVALID');
    if(!supported.length)return {...summary,status:'no_handlers'};
    const types=eligible(jobTypes);
    summary.unsupportedTypeCount=Array.isArray(jobTypes)?new Set(jobTypes.filter(t=>!registered.has(t))).size:0;
    if(!types.length)return {...summary,status:'unsupported_handlers'};
    const deadline=now()+budgetMs;
    while(summary.processed<maxSteps&&now()<deadline&&!signal?.aborted){
      const remaining=Math.floor(deadline-now());
      if(remaining<=0)break;
      const claimStarted=now();
      const tickSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(remaining)]):AbortSignal.timeout(remaining);
      const ttlMs=Math.max(1,Math.min(leaseTtlMs,remaining));
      const job=await claim({jobTypes:types,ttlMs,signal:tickSignal});
      if(!job)break;
      summary.processed++;
      // DB02 is the clock authority, not this Worker. Derive the lease duration
      // from the two server timestamps, conservatively deduct the local elapsed
      // claim time, and never let it exceed the original tick budget.
      const authorityWindow=Date.parse(job.leaseUntil)-Date.parse(job.updatedAt);
      const workMs=Math.floor(Math.min(ttlMs,authorityWindow)-Math.max(0,now()-claimStarted));
      if(!Number.isFinite(workMs)||workMs<=0||tickSignal.aborted){
        summary.unknown++;break; // no safe active lease; leave it to authority
      }
      const stepSignal=AbortSignal.any([tickSignal,AbortSignal.timeout(workMs)]);
      const handler=registered.get(job.jobType);
      let version=job.checkpointVersion;
      let out;
      try{
        const assertActive=()=>{if(stepSignal.aborted)throw fail('DB_PLUGIN_DEADLINE');};
        assertActive();
        // Registration is an idempotent-step contract. The same checkpoint
        // replay receives the same key after process restart/lease takeover;
        // handlers must use that key with their target's transactional receipt
        // or equivalent idempotency mechanism before advancing the checkpoint.
        out=await abortPromise(handler(job,{
          signal:stepSignal,
          effectKey:(label='effect')=>{
            if(!typeName(label))throw fail('JOB_INPUT_INVALID');
            assertActive();
            return job.jobId+':'+version+':'+label;
          },
          checkpoint:async(data,ver=version,renewMs=null)=>{
            assertActive();
            const cp=await checkpoint({jobId:job.jobId,token:job.leaseToken,expectedVersion:ver,data,renewMs,signal:stepSignal});
            if(cp?.status!=='RUNNING'||cp.leaseToken!==job.leaseToken||
               cp.leaseOwner!==owner||!/^\d{1,19}$/.test(cp.checkpointVersion)||
               BigInt(cp.checkpointVersion)!==BigInt(ver)+1n)throw fail('JOB_CHECKPOINT_OUTCOME_UNKNOWN');
            version=cp.checkpointVersion;
            return cp;
          }
        }),stepSignal);
      }catch(err){
        const code=typeof err?.code==='string'&&/^[A-Z0-9_]{1,64}$/.test(err.code)?err.code:'JOB_STEP_FAILED';
        // An aborted handler can ignore its signal. Do not release/fail the
        // lease or infer rollback. Checkpoint/lease/transport failures likewise
        // have no reliable completion evidence. Only the authority may reclaim.
        if(stepSignal.aborted||typeof err?.retryable!=='boolean'||code.includes('UNKNOWN')||['DB_PLUGIN_DEADLINE','DB_PLUGIN_SCHEDULER_UNAVAILABLE','JOB_LEASE_REJECTED','JOB_CHECKPOINT_CONFLICT'].includes(code)){
          summary.unknown++;break;
        }
        const retryable=err.retryable===true;
        const backoffMs=Math.min(60000,250*(2**Math.max(0,Number(job.attempts)||1)));
        try{
          const settled=await failJob({jobId:job.jobId,token:job.leaseToken,errorCode:code,backoffMs,retryable,signal:stepSignal});
          if(settled?.status==='PENDING')summary.retried++;
          else if(['FAILED','DEAD_LETTER'].includes(settled?.status))summary.failed++;
          else {summary.unknown++;break;}
        }catch{summary.unknown++;break;}
        continue;
      }
      try{
        if(stepSignal.aborted)throw fail('DB_PLUGIN_DEADLINE');
        const nextVersion=out?.checkpointVersion??version;
        const nextData=out?.checkpoint??null;
        const settled=await complete({jobId:job.jobId,token:job.leaseToken,expectedVersion:nextVersion,data:nextData,signal:stepSignal});
        if(settled?.status!=='COMPLETED')throw fail('JOB_COMPLETE_OUTCOME_UNKNOWN');
        summary.completed++;
      }catch{
        // A lost completion ACK must never lead to failJob/retry by this Worker.
        // The durable authoritative state/lease is the only recovery point.
        summary.unknown++;break;
      }
    }
    if(summary.unknown)summary.status='unknown';
    return summary;
  }

  return Object.freeze({ready,ownerId:owner,supportedJobTypes:supported,enqueue,claim,checkpoint,complete,fail:failJob,cancel,status,runTick});
}
