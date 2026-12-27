// Reuse DB02's authoritative scheduler for data-bearing DB02 control operations.
// No independent permit cap, no recursive permit requests, no DB00 fallback.
const fail=code=>Object.assign(Error(code),{code});
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)?v.toLowerCase():null;
const until=async(fn,signal)=>{
 if(signal.aborted)throw fail('DB_PLUGIN_DEADLINE');
 let stop;
 try{return await Promise.race([Promise.resolve().then(()=>{signal.throwIfAborted();return fn(signal)}),new Promise((_,reject)=>{
  stop=()=>reject(fail('DB_PLUGIN_DEADLINE'));signal.addEventListener('abort',stop,{once:true});if(signal.aborted)stop();
 })]);}finally{if(stop)signal.removeEventListener('abort',stop);}
};

// A claim/publish/index RPC has one independent physical permit lifecycle.
// L1 hits do not enter this wrapper. If the acquisition ACK is unknown, no
// second acquire or downstream RPC occurs; DB02 retains possible capacity.
export function boundControlAdapter(adapter,{coordinator,policy,controller,operations,poolId='db02.state',cluster='DB02',realtime=false,now=Date.now}={}){
 const result={};
 for(const [method,op] of Object.entries(operations||{})){
  if(typeof adapter?.[method]!=='function')throw fail('DB_PLUGIN_NOT_READY');
  result[method]=async(params,callerSignal)=>{
   if(!coordinator?.ready||coordinator.poolId!==poolId)throw fail('DB_PLUGIN_SCHEDULER_UNAVAILABLE');
   const started=now(),budget=Math.min(policy.operationBudgetMs,policy.permitTtlMs);
   if(!Number.isSafeInteger(budget)||budget<2||callerSignal?.aborted)throw fail('DB_PLUGIN_DEADLINE');
   const end=started+budget,reserve=Math.max(1,Math.min(policy.cleanupReserveMs||1,Math.floor(budget/5)));
   const workEnd=end-reserve,workSignal=AbortSignal.any([AbortSignal.timeout(Math.max(1,workEnd-now())),...(callerSignal?[callerSignal]:[])]);
   const metrics={cluster,node:cluster+'-01',sqlRoundTrips:0,permitRoundTrips:0,adapterCalls:0,confirmedSqlRoundTrips:0,unknownSqlRoundTrips:0,unsubmittedAdapterCalls:0,permitUnknownAcks:0,observedQuarantinedPermitUnits:0,possibleQuarantinedPermitUnits:0};
   let grant,outcome='cancelled_before_dispatch';
   try{
    metrics.permitRoundTrips++;
    try{
     grant=await until(s=>coordinator.acquirePermit({tenantId:op.tenant===false?null:uuid(typeof op.tenant==='function'?op.tenant(params):params?.[1]),operationName:op.name,units:1,ttlMs:budget,effectiveLimit:policy.maxConcurrency,realtime:realtime===true,signal:s}),workSignal);
    }catch(e){metrics.permitUnknownAcks++;metrics.possibleQuarantinedPermitUnits++;throw e;}
    if(!grant?.granted)throw fail(grant?.reason||'POOL_EXHAUSTED');
    const leaseEnd=Math.min(workEnd,started+budget,Date.parse(grant.leaseUntil));
    if(!uuid(grant.permitId)||typeof grant.token!=='string'||!Number.isFinite(leaseEnd)||leaseEnd<=now())throw fail('DB_PLUGIN_SCHEDULER_UNAVAILABLE');
    const actual=AbortSignal.any([workSignal,AbortSignal.timeout(Math.max(1,Math.floor(leaseEnd-now())))]);
    if(actual.aborted)throw fail('DB_PLUGIN_DEADLINE');
    if(grant.fencedExecution===true&&grant.preferredLane==='dynamic'&&grant.lane==='static'){
      metrics.permitRoundTrips++;
      await until(s=>coordinator.transferPermit({permitId:grant.permitId,token:grant.token,lane:'dynamic',signal:s}),actual);
    }
    metrics.adapterCalls++;metrics.sqlRoundTrips++;outcome='unknown';
    try{
     const v=await until(s=>grant.fencedExecution===true
      ?coordinator.executeFenced({permitId:grant.permitId,token:grant.token,operationName:op.name,params,timeoutMs:Math.max(1,Math.min(300000,Math.floor(leaseEnd-now()))),signal:s})
      :adapter[method](params,s),actual);
     metrics.confirmedSqlRoundTrips++;outcome='ok';return v;
    }catch(e){
     if(e?.dispatchState==='NOT_SUBMITTED'){metrics.sqlRoundTrips--;metrics.unsubmittedAdapterCalls++;outcome='cancelled_before_dispatch';}
     else if(e?.code==='P0001'||['23505','40001','40P01','57014','55P03','53300'].includes(e?.code)){metrics.confirmedSqlRoundTrips++;outcome='failed';}
     else metrics.unknownSqlRoundTrips++;
     throw e;
    }
   }finally{
    if(grant?.granted&&uuid(grant.permitId)&&typeof grant.token==='string'&&!(grant.fencedExecution===true&&outcome==='ok')){
     // A fenced successful SQL atomically released its permit. On failure,
     // cleanup gets its own bounded signal; the cron/admission sweep covers
     // termination before this finally block or an unknown release ACK.
     const remaining=grant.fencedExecution===true?Math.max(1000,Math.min(3000,policy.cleanupReserveMs||1000)):Math.floor(end-now());
     if(remaining>0){
      metrics.permitRoundTrips++;
      try{
       const release=await until(s=>coordinator.releasePermit({permitId:grant.permitId,token:grant.token,outcome,signal:s}),AbortSignal.timeout(remaining));
       if(release?.status==='QUARANTINED')metrics.observedQuarantinedPermitUnits++;
       else if(release?.status!=='RELEASED'){metrics.permitUnknownAcks++;metrics.possibleQuarantinedPermitUnits++;}
      }catch{metrics.permitUnknownAcks++;metrics.possibleQuarantinedPermitUnits++;}
     }else metrics.possibleQuarantinedPermitUnits++;
    }
    controller?.recordPhysical?.(metrics);
   }
  };
 }
 return Object.freeze(result);
}
