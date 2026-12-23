// PRD-17 & PRD-19: Bounded keyed per-resource concurrency scheduler and
// tenant-scoped Singleflight deduplicator.
import {createLocatedError} from '../artifact/text-security.mjs';

/**
 * Run independent operations concurrently (up to `maxConcurrent`) while
 * strictly serializing operations sharing the same `resourceKey` (e.g., writes
 * to the same image/config/room resource).
 */
export function createKeyedScheduler({maxConcurrent=4,maxQueue=32}={}){
 if(!Number.isInteger(maxConcurrent)||maxConcurrent<1||maxConcurrent>64){
  throw createLocatedError('PLUGIN_INVALID_CONCURRENCY','modules/plugin-core/concurrency.mjs:createKeyedScheduler','maxConcurrent must be 1..64');
 }
 let active=0;
 let maxObserved=0;
 let completed=0;
 let rejected=0;
 let totalQueueWaitMs=0;
 let totalLockWaitMs=0;
 const keyTails=new Map();
 const waiters=[];

 function acquireSlot(){
  if(active<maxConcurrent){
   active++;
   if(active>maxObserved)maxObserved=active;
   return Promise.resolve(0);
  }
  if(waiters.length>=maxQueue){
   rejected++;
   return Promise.reject(createLocatedError('PLUGIN_BUSY','modules/plugin-core/concurrency.mjs:acquireSlot',`Queue limit (${maxQueue}) reached`));
  }
  const enqueued=performance.now();
  return new Promise(resolve=>{
   waiters.push(()=>{
    const waitMs=Math.max(0,performance.now()-enqueued);
    totalQueueWaitMs+=waitMs;
    active++;
    if(active>maxObserved)maxObserved=active;
    resolve(waitMs);
   });
  });
 }

 function releaseSlot(){
  active=Math.max(0,active-1);
  const next=waiters.shift();
  if(next)next();
 }

 return Object.freeze({
  async run({key=null,serialize=false},fn){
   let queueWaitMs=0;
   let lockWaitMs=0;
   if(serialize&&key){
    const prev=keyTails.get(key)||Promise.resolve();
    const lockStart=performance.now();
    let releaseKey;
    const gate=new Promise(r=>{releaseKey=r;});
    const tail=prev.then(()=>gate);
    keyTails.set(key,tail);
    await prev;
    lockWaitMs=Math.max(0,performance.now()-lockStart);
    totalLockWaitMs+=lockWaitMs;
    try{
     queueWaitMs=await acquireSlot();
     try{
      return await fn({queueWaitMs,lockWaitMs});
     }finally{
      releaseSlot();
      completed++;
     }
    }finally{
     releaseKey();
     if(keyTails.get(key)===tail)keyTails.delete(key);
    }
   }
   queueWaitMs=await acquireSlot();
   try{
    return await fn({queueWaitMs,lockWaitMs});
   }finally{
    releaseSlot();
    completed++;
   }
  },
  getStats(){
   return Object.freeze({
    active,
    queued:waiters.length,
    max_concurrent:maxConcurrent,
    max_observed:maxObserved,
    completed,
    rejected,
    avg_queue_wait_ms:completed?Math.round((totalQueueWaitMs/completed)*1000)/1000:0,
    avg_lock_wait_ms:completed?Math.round((totalLockWaitMs/completed)*1000)/1000:0,
   });
  },
 });
}

/**
 * Coalesce concurrent identical read requests under a caller-supplied
 * tenant-scoped key (e.g., `${actorId}:${permissionVersion}:${provider}:${digest}`).
 * Never crosses tenant boundaries because the key must include actorId & permissionVersion.
 */
export function createSingleflight(){
 const inflight=new Map();
 let hits=0,misses=0;
 return Object.freeze({
  async run(scopedKey,fn){
   if(typeof scopedKey!=='string'||!scopedKey.trim()){
    throw createLocatedError('PLUGIN_INVALID_CACHE_KEY','modules/plugin-core/concurrency.mjs:singleflight','Singleflight requires a non-empty tenant-scoped key');
   }
   if(inflight.has(scopedKey)){
    hits++;
    return inflight.get(scopedKey);
   }
   misses++;
   const pending=Promise.resolve().then(fn);
   inflight.set(scopedKey,pending);
   try{
    return await pending;
   }finally{
    if(inflight.get(scopedKey)===pending)inflight.delete(scopedKey);
   }
  },
  getStats:()=>Object.freeze({inflight:inflight.size,hits,misses}),
 });
}
