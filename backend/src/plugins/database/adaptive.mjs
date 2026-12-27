// Explicit resource ceilings are not learned targets. Default is a conservative
// bootstrap safety ceiling, override at deployment; never exceed the caller budget.
export const PROBE_SAFETY = Object.freeze({maxBudgetMs:30000, maxSamples:512});
export function probeBudget(env) {
  const raw=env.DATABASE_PLUGIN_PROBE_BUDGET_MS;
  if(raw===undefined||raw==='')return PROBE_SAFETY.maxBudgetMs;
  const value=Number(raw);
  return Number.isSafeInteger(value)&&value>0&&value<=PROBE_SAFETY.maxBudgetMs?value:null;
}
export function dataOperationBudget(env) {
  const value=Number(env.DATABASE_PLUGIN_OPERATION_BUDGET_MS);
  return Number.isSafeInteger(value)&&value>0&&value<=2147483647?value:null;
}
export function adaptiveDeadline(samples, ceiling) {
  const values=samples.filter(s=>s.ok).map(s=>s.durationMs).sort((a,b)=>a-b);
  // No confident estimate yet: probe against the deployment safety budget.
  if(values.length<4 || !samples.at(-1)?.ok)return ceiling;
  const p95=values[Math.ceil(values.length*.95)-1];
  const median=values[Math.floor(values.length/2)];
  // Account for observed long-tail variation; no fixed latency target.
  return Math.max(1,Math.min(ceiling,Math.ceil(p95*2+Math.max(0,p95-median))));
}

// Execution policy derives hard safety/deployment ceilings. Learned targets live separately
// in controller.profile() with sample counts, confidence, version, and expiry fallback.
const intInRange=(raw,fallback,min,max)=>{
  if(raw===undefined||raw==='')return fallback;
  const v=Number(raw);
  return Number.isSafeInteger(v)&&v>=min&&v<=max?v:fallback;
};

export function deriveExecutionPolicy(env={}) {
  const operationBudgetMs=intInRange(env.DATABASE_PLUGIN_OPERATION_BUDGET_MS,15000,1,2147483647);
  const maxConcurrency=intInRange(env.DATABASE_PLUGIN_MAX_CONCURRENCY,16,1,1024);
  const minConcurrency=Math.min(maxConcurrency,intInRange(env.DATABASE_PLUGIN_MIN_CONCURRENCY,1,1,1024));
  const maxBatchSize=Math.min(maxConcurrency,intInRange(env.DATABASE_PLUGIN_MAX_BATCH_SIZE,8,1,256));
  const maxQueueDepth=intInRange(env.DATABASE_PLUGIN_MAX_QUEUE_DEPTH,128,1,4096);
  const maxRetries=intInRange(env.DATABASE_PLUGIN_MAX_RETRIES,2,0,10);
  const baseBackoffMs=intInRange(env.DATABASE_PLUGIN_RETRY_BASE_MS,25,1,60000);
  const maxBackoffMs=Math.max(baseBackoffMs,intInRange(env.DATABASE_PLUGIN_RETRY_MAX_MS,2000,1,60000));
  const permitTtlMs=Math.min(operationBudgetMs,intInRange(env.DATABASE_PLUGIN_PERMIT_TTL_MS,operationBudgetMs,1,300000));
  const cleanupReserveMs=intInRange(env.DATABASE_PLUGIN_CLEANUP_RESERVE_MS,50,0,5000);
  const profileTtlMs=intInRange(env.DATABASE_PLUGIN_PROFILE_TTL_MS,60000,1000,3600000);
  const cooldownMs=intInRange(env.DATABASE_PLUGIN_AIMD_COOLDOWN_MS,150,0,60000);
  const circuitFailureThreshold=intInRange(env.DATABASE_PLUGIN_CIRCUIT_FAILURES,5,1,100);
  const circuitCooldownMs=intInRange(env.DATABASE_PLUGIN_CIRCUIT_COOLDOWN_MS,5000,100,300000);
  const minSamplesForConfidence=intInRange(env.DATABASE_PLUGIN_MIN_SAMPLES,8,2,256);
  const maxSamples=intInRange(env.DATABASE_PLUGIN_MAX_TELEMETRY_SAMPLES,PROBE_SAFETY.maxSamples,16,4096);
  return Object.freeze({
    operationBudgetMs,
    maxConcurrency,
    minConcurrency,
    maxBatchSize,
    maxQueueDepth,
    maxRetries,
    baseBackoffMs,
    maxBackoffMs,
    permitTtlMs,
    cleanupReserveMs,
    profileTtlMs,
    cooldownMs,
    circuitFailureThreshold,
    circuitCooldownMs,
    minSamplesForConfidence,
    maxSamples,
    maxBatchWindowMs:intInRange(env.DATABASE_PLUGIN_MAX_BATCH_WINDOW_MS,25,1,500)
  });
}

const DETERMINISTIC_ERRORS=new Set([
  'DB_PLUGIN_INVALID','DB_PLUGIN_DENIED','DB_PLUGIN_NOT_READY','DB_PLUGIN_POLICY_INVALID',
  'DB_PLUGIN_ABORTED','RESOURCE_TARGET_MISMATCH','RESOURCE_INPUT_INVALID','FENCE_REJECTED',
  'OPERATION_PAYLOAD_CONFLICT','RESOURCE_VERSION_CONFLICT','SCHEDULER_TARGET_MISMATCH',
  'PERMIT_INPUT_INVALID','PERMIT_POOL_NOT_FOUND','PERMIT_REJECTED','TENANT_POLICY_DISABLED',
  'TENANT_BATCH_LIMIT','OPERATION_IN_FLIGHT_OR_QUARANTINED','JOB_INPUT_INVALID',
  'JOB_PAYLOAD_CONFLICT','JOB_LEASE_REJECTED','JOB_CHECKPOINT_CONFLICT','JOB_NOT_FOUND'
]);
const OVERLOAD_ERRORS=new Set([
  'DB_PLUGIN_OVERLOADED','DB_PLUGIN_BUSY','POOL_EXHAUSTED','POOL_DISABLED',
  'TENANT_CONCURRENCY_EXCEEDED','SYNC_OUTBOX_CAPACITY','429','53300','RETRY_BUDGET_EXHAUSTED'
]);
const TRANSIENT_ERRORS=new Set([
  'DB_PLUGIN_UNAVAILABLE','DB_PLUGIN_DEADLINE','DB_PLUGIN_SCHEDULER_UNAVAILABLE',
  '40001','40P01','57014','08006','08001','55P03','ECONNRESET','ETIMEDOUT'
]);

export function classifyExecutionError(code,{dispatched=false,mode='read'}={}) {
  if(code==='DB_PLUGIN_OUTCOME_UNKNOWN')return Object.freeze({kind:'unknown',retryable:false,tripCircuit:true,reduceConcurrency:true});
  if(DETERMINISTIC_ERRORS.has(code))return Object.freeze({kind:'deterministic',retryable:false,tripCircuit:false,reduceConcurrency:false});
  if(dispatched&&mode==='mutation')return Object.freeze({kind:'unknown',retryable:false,tripCircuit:true,reduceConcurrency:true});
  if(OVERLOAD_ERRORS.has(code))return Object.freeze({kind:'overload',retryable:!dispatched||mode==='read',tripCircuit:false,reduceConcurrency:true});
  if(TRANSIENT_ERRORS.has(code))return Object.freeze({kind:'transient',retryable:!dispatched||mode==='read',tripCircuit:true,reduceConcurrency:true});
  return Object.freeze({kind:'transient',retryable:!dispatched||mode==='read',tripCircuit:true,reduceConcurrency:true});
}

function quantile(sorted,q){
  if(!sorted.length)return null;
  const idx=Math.max(0,Math.min(sorted.length-1,Math.ceil(sorted.length*q)-1));
  return sorted[idx];
}

export function createAdaptiveController({policy=deriveExecutionPolicy(),now=Date.now,random=Math.random}={}) {
  const samples=[],physicalSamples=[];
  let version=0;
  let updatedAt=0;
  let expiresAt=0;
  let targetConcurrency=Math.max(policy.minConcurrency,Math.min(policy.maxConcurrency,Math.ceil(policy.maxConcurrency/2)));
  let targetBatchSize=1;
  let lastAdjustAt=0;
  let consecutiveHealthy=0;
  let activeInflight=0;
  let quarantinedInflight=0;
  let queueDepth=0;
  let circuitState='closed';
  let circuitFailures=0;
  let circuitOpenUntil=0;
  let halfOpenProbeActive=false;
  let totalRequests=0;
  let totalErrors=0;
  let totalUnknown=0;
  let sqlRoundTrips=0;
  let permitRoundTrips=0;
  let adapterCalls=0,confirmedSqlRoundTrips=0,unknownSqlRoundTrips=0,unsubmittedAdapterCalls=0,permitUnknownAcks=0;
  let observedQuarantinedPermitUnits=0,possibleQuarantinedPermitUnits=0;

  function computeQuantiles(){
    const t=now();
    if(expiresAt>0&&t>expiresAt){
      return {p50:null,p95:null,p99:null,sampleCount:0,confidence:0,stale:true};
    }
    const ok=samples.filter(s=>s.ok&&Number.isFinite(s.durationMs)).map(s=>s.durationMs).sort((a,b)=>a-b);
    const sampleCount=ok.length;
    const confidence=Math.min(1,sampleCount/policy.minSamplesForConfidence);
    return {p50:quantile(ok,0.5),p95:quantile(ok,0.95),p99:quantile(ok,0.99),sampleCount,confidence,stale:false};
  }

  function learnedExecutionBudgetMs(){
    const q=computeQuantiles();
    if(q.stale||q.sampleCount<policy.minSamplesForConfidence||q.p95===null)return policy.operationBudgetMs;
    const tail=Math.max(0,(q.p99??q.p95)-(q.p50??q.p95));
    return Math.max(1,Math.min(policy.operationBudgetMs,Math.ceil(q.p95*2+tail)));
  }

  function computeBatchWindowMs(){
    const q=computeQuantiles();
    if(targetBatchSize<=1)return 0;
    const base=q.p50!==null?Math.ceil(q.p50*0.25):5;
    return Math.max(1,Math.min(policy.maxBatchWindowMs,base));
  }

  function refreshCircuit(){
    if(circuitState==='open'&&now()>=circuitOpenUntil){
      circuitState='half-open';
      halfOpenProbeActive=false;
    }
  }

  function profile(){
    const q=computeQuantiles();
    const expired=expiresAt>0&&now()>expiresAt;
    return Object.freeze({
      version,
      updatedAt:updatedAt||null,
      expiresAt:expiresAt||null,
      stale:expired,
      sampleCount:q.sampleCount,
      confidence:q.confidence,
      p50Ms:q.p50,
      p95Ms:q.p95,
      p99Ms:q.p99,
      targetConcurrency:expired?policy.minConcurrency:targetConcurrency,
      targetBatchSize:expired?1:targetBatchSize,
      batchWindowMs:expired?0:computeBatchWindowMs(),
      learnedExecutionBudgetMs:learnedExecutionBudgetMs()
    });
  }

  function runtime(){
    refreshCircuit();
    const t=now();
    const recent=samples.slice(-Math.max(10,policy.minSamplesForConfidence));
    const errs=recent.filter(s=>!s.ok).length;
    const passiveHealth=recent.length===0?'unknown':errs===0?'healthy':errs/recent.length>=0.5?'degraded':'warning';
    return Object.freeze({
      activeInflight,
      quarantinedInflight,
      quarantinedInflightScope:'local-unknown-operations-not-authority',
      observedQuarantinedPermitUnits,possibleQuarantinedPermitUnits,
      permitQuarantineScope:'isolate-observed-cumulative-not-current-authority',
      queueDepth,
      circuitState,
      retryAfterMs:circuitState==='open'?Math.max(1,circuitOpenUntil-t):0,
      passiveHealth,
      totalRequests,
      totalErrors,
      totalUnknown,
      sqlRoundTrips,
      permitRoundTrips,adapterCalls,confirmedSqlRoundTrips,unknownSqlRoundTrips,unsubmittedAdapterCalls,permitUnknownAcks,
      roundTripSource:'adapter-attempts-not-confirmed-remote-execution'
    });
  }

  // Queue, authority RPC, and execution have disjoint budgets; the total
  // deadline never moves. HTTP adapters share one transport signal for
  // connection, statement and transaction (not a server-side SQL timeout).
  function computeDeadlines({requestDeadlineAt,authDeadlineAt,startedAt=now(),needsPermit=true}={}){
    const effectiveDeadline=Math.min(
      Number.isSafeInteger(requestDeadlineAt)?requestDeadlineAt:startedAt+policy.operationBudgetMs,
      Number.isSafeInteger(authDeadlineAt)?authDeadlineAt:Number.POSITIVE_INFINITY,
      startedAt+policy.operationBudgetMs
    );
    const totalRemaining=Math.floor(effectiveDeadline-startedAt);
    if(totalRemaining<=0){
      return {ok:false,effectiveDeadline,totalRemainingMs:0,queueBudgetMs:0,permitBudgetMs:0,executionBudgetMs:0,cleanupReserveMs:0};
    }
    const cleanupReserveMs=Math.min(policy.cleanupReserveMs,Math.floor(totalRemaining*0.2));
    const usable=totalRemaining-cleanupReserveMs;
    if(needsPermit&&usable<2){
      return {ok:false,effectiveDeadline,totalRemainingMs:totalRemaining,queueBudgetMs:0,permitBudgetMs:0,executionBudgetMs:0,cleanupReserveMs};
    }
    // Cold start allocates conservative authority/queue shares, while learned
    // execution latency leaves more slack for arbitration under load.
    const permitBudgetMs=needsPermit?Math.max(1,Math.min(usable-1,Math.ceil(usable/4))):0;
    const queueBase=needsPermit?Math.floor((usable-permitBudgetMs)/3):0;
    const executionBudgetMs=Math.max(1,Math.min(usable-permitBudgetMs-queueBase,learnedExecutionBudgetMs()));
    const queueBudgetMs=needsPermit?usable-permitBudgetMs-executionBudgetMs:0;
    return {
      ok:true,effectiveDeadline,totalRemainingMs:totalRemaining,queueBudgetMs,permitBudgetMs,executionBudgetMs,cleanupReserveMs,
      connectionBudgetMs:executionBudgetMs,sqlBudgetMs:executionBudgetMs,transactionBudgetMs:executionBudgetMs,
      executionContract:'combined-http-client-abort'
    };
  }

  function canAdmit(){
    refreshCircuit();
    if(circuitState==='open'){
      return {allowed:false,code:'DB_PLUGIN_OVERLOADED',retryAfterMs:Math.max(1,circuitOpenUntil-now())};
    }
    if(circuitState==='half-open'){
      if(halfOpenProbeActive){
        return {allowed:false,code:'DB_PLUGIN_OVERLOADED',retryAfterMs:Math.max(1,policy.baseBackoffMs)};
      }
      halfOpenProbeActive=true;
      return {allowed:true,halfOpenProbe:true};
    }
    return {allowed:true,halfOpenProbe:false};
  }

  function recordOutcome(sample){
    const t=now();
    const ok=Boolean(sample?.ok);
    const durationMs=Math.max(0,Number(sample?.durationMs)||0);
    const queueWaitMs=Math.max(0,Number(sample?.queueWaitMs)||0);
    const permitMs=Math.max(0,Number(sample?.permitMs)||0);
    const outcome=sample?.outcome||(ok?'ok':'failed');
    const errorCode=ok?null:(sample?.errorCode||'DB_PLUGIN_UNAVAILABLE');
    const classification=ok?null:classifyExecutionError(errorCode,{dispatched:Boolean(sample?.dispatched),mode:sample?.mode||'read'});
    const batchSize=Math.max(1,Number(sample?.batchSize)||1);
    const rtt=Math.max(0,Number(sample?.sqlRoundTrips)||0);
    const prtt=Math.max(0,Number(sample?.permitRoundTrips)||0);

    totalRequests++;
    if(!sample?.physicalAccounted)recordPhysical(sample);
    if(!ok)totalErrors++;
    if(outcome==='unknown')totalUnknown++;

    samples.push({
      at:t,cluster:sample?.cluster||'DB01',node:sample?.node||'DB01-01',
      durationMs,queueWaitMs,permitMs,ok,outcome,errorCode,batchSize,
      sqlRoundTrips:rtt,permitRoundTrips:prtt
    });
    while(samples.length>policy.maxSamples)samples.shift();
    version++;
    updatedAt=t;
    expiresAt=t+policy.profileTtlMs;

    // Circuit breaker transition.
    if(ok){
      circuitFailures=0;
      if(circuitState==='half-open'){circuitState='closed';halfOpenProbeActive=false;}
    }else if(classification.tripCircuit){
      circuitFailures++;
      if(circuitState==='half-open'||circuitFailures>=policy.circuitFailureThreshold){
        circuitState='open';
        circuitOpenUntil=t+policy.circuitCooldownMs;
        halfOpenProbeActive=false;
      }
    }else if(circuitState==='half-open'){
      // Deterministic error proved connectivity; close half-open probe cleanly.
      circuitState='closed';halfOpenProbeActive=false;
    }

    // AIMD concurrency & dynamic batch sizing with cooldown damping.
    const canAdjust=(t-lastAdjustAt)>=policy.cooldownMs;
    if(!ok&&classification.reduceConcurrency){
      consecutiveHealthy=0;
      if(canAdjust){
        targetConcurrency=Math.max(policy.minConcurrency,Math.floor(targetConcurrency*0.5));
        targetBatchSize=1;
        lastAdjustAt=t;
      }
    }else if(ok){
      consecutiveHealthy++;
      if(canAdjust&&consecutiveHealthy>=Math.max(1,Math.min(4,policy.minSamplesForConfidence))){
        if(targetConcurrency<policy.maxConcurrency&&(activeInflight+queueDepth>=Math.max(1,Math.floor(targetConcurrency*0.5))||sample?.utilized)){
          targetConcurrency=Math.min(policy.maxConcurrency,targetConcurrency+1);
        }
        if(queueDepth>0&&policy.maxBatchSize>1){
          const q=computeQuantiles();
          if(q.p95===null||durationMs<=q.p95*1.5){
            targetBatchSize=Math.min(policy.maxBatchSize,targetBatchSize+1);
          }
        }else if(queueDepth===0&&targetBatchSize>1){
          targetBatchSize=Math.max(1,targetBatchSize-1);
        }
        consecutiveHealthy=0;
        lastAdjustAt=t;
      }
    }
  }

  function recordPhysical(sample){
    const rtt=Math.max(0,Number(sample?.sqlRoundTrips)||0);
    const prtt=Math.max(0,Number(sample?.permitRoundTrips)||0);
    sqlRoundTrips+=rtt;
    permitRoundTrips+=prtt;
    const n=k=>Math.max(0,Number(sample?.[k])||0);
    adapterCalls+=n('adapterCalls');
    confirmedSqlRoundTrips+=n('confirmedSqlRoundTrips');
    unknownSqlRoundTrips+=n('unknownSqlRoundTrips');
    unsubmittedAdapterCalls+=n('unsubmittedAdapterCalls');
    permitUnknownAcks+=n('permitUnknownAcks');
    observedQuarantinedPermitUnits+=n('observedQuarantinedPermitUnits');
    possibleQuarantinedPermitUnits+=n('possibleQuarantinedPermitUnits');
    physicalSamples.push({at:now(),cluster:sample?.cluster||'DB01',node:sample?.node||'DB01-01',sqlRoundTrips:rtt,permitRoundTrips:prtt});
    while(physicalSamples.length>policy.maxSamples)physicalSamples.shift();
  }

  function nextRetryDelayMs(attempt,retryAfterMs=0){
    const exp=Math.min(policy.maxBackoffMs,policy.baseBackoffMs*(2**Math.max(0,attempt)));
    const jittered=Math.max(1,Math.floor(random()*exp));
    return Math.max(Number(retryAfterMs)||0,jittered);
  }

  function metricsSeries({metric,cluster='all',node='all',from,to}={}){
    const source=metric==='roundTrips'?physicalSamples:samples;
    const selected=source.filter(s=>s.at>=from&&s.at<=to&&(cluster==='all'||cluster===s.cluster)&&(node==='all'||node===s.node));
    const unit=metric==='latency'||metric==='queueWait'||metric==='permitLatency'?'ms':'count';
    const points=selected.map(s=>({
      at:s.at,
      node:s.node,
      value:metric==='latency'?s.durationMs
        :metric==='queueWait'?s.queueWaitMs
        :metric==='permitLatency'?s.permitMs
        :metric==='requests'?1
        :metric==='errors'?Number(!s.ok)
        :metric==='unknown'?Number(s.outcome==='unknown')
        :metric==='batchSize'?s.batchSize
        :s.sqlRoundTrips+s.permitRoundTrips
    })).sort((a,b)=>a.at-b.at);
    return {version:1,scope:'isolate',module:'execution',metric,points,unit,...(metric==='roundTrips'?{countSource:'adapter-attempts-not-confirmed-remote-execution'}:{}),truncated:source.length===policy.maxSamples};
  }

  return Object.freeze({
    policy:()=>policy,
    profile,
    runtime,
    computeDeadlines,
    canAdmit,
    recordOutcome,
    recordPhysical,
    nextRetryDelayMs,
    metricsSeries,
    setQueueDepth(n){queueDepth=Math.max(0,Number(n)||0);},
    onDispatchStart(){activeInflight++;},
    onDispatchEnd(outcome){activeInflight=Math.max(0,activeInflight-1);if(outcome==='unknown')quarantinedInflight++;},
    onQuarantineReconciled(){quarantinedInflight=Math.max(0,quarantinedInflight-1);}
  });
}
