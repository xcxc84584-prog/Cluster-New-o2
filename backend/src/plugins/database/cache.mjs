import {neon} from '@neondatabase/serverless';
const error=code=>Object.assign(Error(code),{code});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const revision=v=>typeof v==='string'&&/^(0|[1-9]\d{0,18})$/.test(v)&&BigInt(v)<=9223372036854775807n;
const SQL=Object.freeze({
 claim:'SELECT cluster_db_plugin.cache_claim_v6($1::uuid,$2::uuid,$3::text,$4::bigint,$5::integer) AS value',
 publish:'SELECT cluster_db_plugin.cache_publish_v6($1::uuid,$2::uuid,$3::text,$4::bigint,$5::uuid,$6::jsonb,$7::integer) AS value',
 invalidate:'SELECT cluster_db_plugin.cache_invalidate_v6($1::uuid,$2::uuid,$3::text,$4::bigint) AS value'
});
export function neonCacheAdapter(connectionString,createClient=neon){
 const run=async(method,args,signal)=>{
  const rows=await createClient(connectionString).query(SQL[method],args,{fetchOptions:{signal}});
  if(rows?.length!==1||!Object.hasOwn(rows[0],'value'))throw error('CACHE_PROVIDER_INVALID');
  return rows[0].value;
 };
 return Object.freeze({claim:(a,s)=>run('claim',a,s),publish:(a,s)=>run('publish',a,s),invalidate:(a,s)=>run('invalidate',a,s)});
}
const bytes=s=>new TextEncoder().encode(s).length;
const hash=async(s)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('');
const bounded=async(fn,signal)=>{
 if(signal.aborted)throw error('CACHE_ABORTED');
 let stop;
 try{return await Promise.race([Promise.resolve().then(()=>fn(signal)),new Promise((_,reject)=>{stop=()=>reject(error('CACHE_ABORTED')); signal.addEventListener('abort',stop,{once:true});if(signal.aborted)stop();})]);}
 finally{signal.removeEventListener('abort',stop);}
};
// Internal trusted registration: each descriptor must supply an authoritative
// authorization + current revision callback, and source must return same snapshot
// revision. Never register session, revocation or authority data as derived.
export function createDatabaseCache({enabled=false,instance,adapter,descriptors={},now=Date.now,signal:life,maxEntries=128,maxBytes=2*1024*1024,budgetMs=5000}={}){
 const cache=new Map(), flights=new Map(), stats=new Map();
 let used=0,effectiveEntries=1,effectiveBytes=1024;
 const localLifecycle=new AbortController();
 const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
 maxEntries=clamp(Number.isSafeInteger(maxEntries)?maxEntries:128,1,256);
 maxBytes=clamp(Number.isSafeInteger(maxBytes)?maxBytes:2097152,1024,4194304);
 budgetMs=clamp(Number.isSafeInteger(budgetMs)?budgetMs:5000,100,10000);
 effectiveEntries=Math.max(1,Math.ceil(maxEntries/2));effectiveBytes=Math.max(1024,Math.ceil(maxBytes/2));
 const counters={l1:0,l2:0,source:0,sharedFailures:0,busy:0,evicted:0,l2Bypassed:0};
 function trim(){while(cache.size>effectiveEntries||used>effectiveBytes){drop(cache.keys().next().value);counters.evicted++;}}
 function profile(ns){let p=stats.get(ns);if(!p){p={hit:0,change:0,latency:0,sourceSamples:0,sharedLatency:0,sharedSamples:0,l2Checks:0};stats.set(ns,p);}return p;}
 function drop(key){const v=cache.get(key); if(v){used-=v.size;cache.delete(key);}}
 function store(key,rev,value,ttl){
  if(localLifecycle.signal.aborted||life?.aborted)return;
  let json;try{json=JSON.stringify(value);}catch{return;}
  if(typeof json!=='string')return;
  const size=bytes(json);
  if(size>65536||size>effectiveBytes||ttl<100)return;
  drop(key);cache.set(key,{rev,json,size,until:now()+ttl});used+=size;
  trim();
 }
 function policy(ns,hit,changed,latency){
  const p=profile(ns);
  p.hit=p.hit*.8+Number(hit)*.2;p.change=p.change*.8+Number(changed)*.2;
  if(latency!==null){p.latency=p.sourceSamples?p.latency*.8+latency*.2:latency;p.sourceSamples++;}
  // Conservative adaptation: costly/reused snapshots retain more space;
  // rapidly changing/cheap data retains less. Move gradually to avoid thrash.
  const factor=clamp(.25+.6*p.hit+.4*Math.min(p.latency/100,1)-.4*p.change,.125,1);
  const targetN=Math.max(1,Math.ceil(maxEntries*factor)),targetB=Math.max(1024,Math.ceil(maxBytes*factor));
  effectiveEntries=clamp(Math.round(effectiveEntries*.75+targetN*.25),1,maxEntries);
  effectiveBytes=clamp(Math.round(effectiveBytes*.75+targetB*.25),1024,maxBytes);
  trim();
  return Math.floor(clamp(500+10000*p.hit+Math.min(p.latency*4,3000)-5000*p.change-3000*used/maxBytes,100,30000));
 }
 const shared=async(method,args,sig)=>bounded(s=>adapter[method](args,s),AbortSignal.any([sig,AbortSignal.timeout(Math.min(1000,budgetMs))]));
 const makeSignal=s=>AbortSignal.any([AbortSignal.timeout(budgetMs),localLifecycle.signal,...(life?[life]:[]),...(s?[s]:[])]);
 function descriptor(request){
  const d=Object.hasOwn(descriptors,request?.namespace)?descriptors[request.namespace]:null;
  if(!d||typeof d.authorize!=='function'||typeof d.read!=='function'||typeof request.key!=='string'||bytes(request.key)>512||(d.kind==='derived'&&(typeof d.version!=='string'||! /^[A-Za-z0-9._-]{1,64}$/.test(d.version))))throw error('CACHE_DENIED');
  return d;
 }
 async function auth(d,request,context,sig){
  const a=await bounded(s=>d.authorize(request.key,context,s),sig);
  if(!a||!uuid.test(a.tenant)||!uuid.test(a.actor)||!revision(a.revision)||(d.kind==='derived'&&(typeof a.scope!=='string'||!a.scope||bytes(a.scope)>512)))throw error('CACHE_DENIED');
  return a;
 }
 async function source(d,req,ctx,a,sig){
  counters.source++;const start=now();
  const item=await bounded(s=>d.read(req.key,ctx,s),sig);
  if(!item||item.revision!==a.revision||!Object.hasOwn(item,'value'))throw error('CACHE_REVISION_CONFLICT');
  return {value:item.value,ttl:policy(req.namespace,false,false,Math.max(0,now()-start))};
 }
 async function read(request,context,{signal}={}){
  const d=descriptor(request),sig=makeSignal(signal),a=await auth(d,request,context,sig);
  const finish=async(value,tier)=>{
   const check=await auth(d,request,context,sig);
   if(check.tenant!==a.tenant||check.actor!==a.actor||check.revision!==a.revision||check.scope!==a.scope)throw error('CACHE_REVISION_CONFLICT');
   return {value,revision:a.revision,tier};
  };
  if(!enabled||d.kind!=='derived'||request.consistency!=='eventual')return finish((await source(d,request,context,a,sig)).value,'source');
  const key=await hash(JSON.stringify([a.tenant,a.actor,request.namespace,d.version,a.scope,request.key]));
  const local=cache.get(key);
  if(local?.rev===a.revision&&local.until>now()){
   cache.delete(key);cache.set(key,local);counters.l1++;policy(request.namespace,true,false,null);
   return finish(JSON.parse(local.json),'L1');
  }
  if(local){policy(request.namespace,false,local.rev!==a.revision,null);drop(key);}
  const flightKey=key+':'+a.revision;
  let work=flights.get(flightKey);
  if(!work){
   if(flights.size>=maxEntries)throw error('CACHE_BUSY');
   const workSignal=makeSignal(null);
   work=(async()=>{
    const args=[instance,a.tenant,key,a.revision];
    let claim=null;
    const p=profile(request.namespace);
    // Optional opt-in: after observing real costs, bypass expensive shared
    // admission only for cheap, poorly reused/changing derived data. Every
    // eighth miss probes again. Local singleflight still applies; cross-worker
    // coalescing is explicitly not guaranteed on this path.
    const cheap=p.sourceSamples>=8&&p.sharedSamples>=8&&p.latency<10&&p.latency*2<p.sharedLatency&&p.hit<.15;
    const bypass=d.allowL2Bypass===true&&cheap&&++p.l2Checks%8!==0;
    if(bypass)counters.l2Bypassed++;
    if(adapter&&uuid.test(instance)&&!bypass){
     const sharedStart=now();
     try{claim=await shared('claim',[...args,budgetMs],workSignal);}
     catch{counters.sharedFailures++;}
     if(claim){const ms=Math.max(0,now()-sharedStart);p.sharedLatency=p.sharedSamples?p.sharedLatency*.8+ms*.2:ms;p.sharedSamples++;}
    }
    if(claim?.status==='stale')throw error('CACHE_REVISION_CONFLICT');
    if(claim?.status==='busy'){counters.busy++;throw error('CACHE_BUSY');}
    if(claim?.status==='hit'&&claim.revision===a.revision&&Number.isFinite(claim.ttlMs)&&claim.ttlMs>0&&Object.hasOwn(claim,'value')){
     counters.l2++;policy(request.namespace,true,false,null);store(key,a.revision,claim.value,Math.min(claim.ttlMs,30000));return {value:claim.value,tier:'L2'};
    }
    const result=await source(d,request,context,a,workSignal);
    const check=await auth(d,request,context,workSignal);
    if(check.revision!==a.revision||check.tenant!==a.tenant||check.actor!==a.actor||check.scope!==a.scope)throw error('CACHE_REVISION_CONFLICT');
    if(claim?.status==='claimed'&&uuid.test(claim.token)){
     let json;try{json=JSON.stringify(result.value);}catch{}
     if(typeof json==='string'&&bytes(json)<=65000){
      try{if(await shared('publish',[...args,claim.token,json,result.ttl],workSignal)!==true)throw error('CACHE_REVISION_CONFLICT');}
      catch(e){if(e.code==='CACHE_REVISION_CONFLICT')throw e;counters.sharedFailures++;}
     }
    }
    store(key,a.revision,result.value,result.ttl);
    return {value:result.value,tier:'source'};
   })();
   flights.set(flightKey,work);
   work.finally(()=>{if(flights.get(flightKey)===work)flights.delete(flightKey);}).catch(()=>{});
  }
  const res=await bounded(()=>work,sig);return finish(structuredClone(res.value),res.tier);
 }
 async function invalidate(request,context,{signal}={}){
  const d=descriptor(request),sig=makeSignal(signal),a=await auth(d,request,context,sig);
  if(!enabled||d.kind!=='derived')return false;
  const key=await hash(JSON.stringify([a.tenant,a.actor,request.namespace,d.version,a.scope,request.key]));
  drop(key);policy(request.namespace,false,true,null);
  if(!adapter||!uuid.test(instance))return false;
  return shared('invalidate',[instance,a.tenant,key,a.revision],sig);
 }
 return Object.freeze({read,invalidate,dispose(){localLifecycle.abort();cache.clear();stats.clear();used=0;},metrics:()=>({...counters,entries:cache.size,bytes:used,effectiveEntries,effectiveBytes,flights:flights.size})});
}
