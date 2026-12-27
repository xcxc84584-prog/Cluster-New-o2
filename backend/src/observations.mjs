// Bounded per-isolate query observations. Keep only scalar measurements and
// never write an observation to the database that just served the query.
const feeds=new WeakMap();
const providerFeeds=new WeakMap();
const SAMPLE_LIMIT=512;
const BYTE_LIMIT=8192;
const utf8=new TextEncoder();

function sampleRing(){
 const rows=[];
 let next=0,seen=0;
 return {
  add(row){rows[next]=row;next=(next+1)%SAMPLE_LIMIT;seen++;},
  select(match){return rows.filter(match);},
  limited:()=>seen>SAMPLE_LIMIT,
 };
}
const p95=rows=>{
 const delays=rows.map(row=>row.durationMs).sort((a,b)=>a-b);
 return delays[Math.ceil(delays.length*.95)-1];
};

function estimatedJsonBytes(value){
 let total=0,visited=0;
 function add(text){
  if(typeof text!=='string'||text.length>BYTE_LIMIT-total)throw Error('OUTSIDE_OBSERVATION_BUDGET');
  total+=utf8.encode(text).byteLength;
  if(total>BYTE_LIMIT)throw Error('OUTSIDE_OBSERVATION_BUDGET');
 }
 function walk(item,depth){
  if(depth>8||++visited>512)throw Error('OUTSIDE_OBSERVATION_BUDGET');
  if(typeof item==='string'){
   if(item.length>BYTE_LIMIT-total)throw Error('OUTSIDE_OBSERVATION_BUDGET');
   add(JSON.stringify(item));
   return;
  }
  if(item===null||typeof item==='boolean'||typeof item==='number'){
   add(JSON.stringify(item));
   return;
  }
  if(!item||typeof item!=='object'||!Array.isArray(item)&&Object.getPrototypeOf(item)!==Object.prototype)
   throw Error('UNSUPPORTED_OBSERVATION_VALUE');
  const array=Array.isArray(item);
  add(array?'[':'{');
  let first=true;
  for(const key in item){
   if(!Object.hasOwn(item,key))continue;
   if(!first)add(',');
   first=false;
   if(!array){walk(key,depth+1);add(':');}
   walk(item[key],depth+1);
  }
  add(array?']':'}');
 }
 try{walk(value,0);return total;}catch{return null;}
}

export function queryObservations(env,{now=Date.now}={}){
 let current=feeds.get(env);
 if(current)return current;
 const samples=sampleRing();
 current=Object.freeze({
  async observe(node,query,values,run){
   const inputBytes=estimatedJsonBytes([query,values]),started=now();
   let ok=false,outputBytes=null;
   try{
    const rows=await run();
    ok=true;
    outputBytes=estimatedJsonBytes(rows);
    return rows;
   }finally{
    const at=now();
    samples.add({node,at,ok,durationMs:Math.max(0,at-started),inputBytes,outputBytes});
   }
  },
  summary(node,from=now()-300000,to=now()){
   const rows=samples.select(row=>(!node||row.node===node||row.node.startsWith(node+'-'))&&row.at>=from&&row.at<=to);
   if(!rows.length)return null;
   const errors=rows.filter(row=>!row.ok).length;
   const count=(key)=>{
    const known=rows.filter(row=>row[key]!==null);
    return {bytes:known.length?known.reduce((sum,row)=>sum+row[key],0):null,samples:known.length};
   };
   return {
    source:'passive',scope:'isolate',byteMethod:'estimated-json',
    from,to,lastObservedAt:Math.max(...rows.map(row=>row.at)),sampleCount:rows.length,
    errors,successRate:(rows.length-errors)/rows.length,p95Ms:p95(rows),
    input:count('inputBytes'),output:count('outputBytes'),retentionLimited:samples.limited(),
   };
  },
 });
 feeds.set(env,current);
 return current;
}

// Only trusted ports choose a capability ID. Keep numeric timing and fixed
// result categories, with no URL, authorization, request payload, or error text.
export function providerEvidenceFor(env,{now=Date.now}={}){
 let feed=providerFeeds.get(env);
 if(feed)return feed;
 const samples=sampleRing();
 function failure(error,signal){
  const status=error?.status??error?.diagnostic?.http_status;
  if(signal?.aborted)return signal.reason?.name==='TimeoutError'?'timeout':null;
  if(error?.name==='TimeoutError'||status===408||status===504)return 'timeout';
  if(status===401||status===403||error?.code==='WEB_PROVIDER_AUTH_FAILED')return 'authorization';
  if(status===402||error?.code==='MODEL_QUOTA_EXHAUSTED')return 'quota';
  if(status===429||error?.code==='WEB_PROVIDER_RATE_LIMITED')return 'rate_limit';
  if(status>=500)return 'upstream';
  if(status>=300||['RUNTIME_DISPATCH_UNVERIFIED','WEB_NATIVE_INVALID_RESPONSE','WEB_NATIVE_TOOL_REJECTED'].includes(error?.code))return 'capability';
  return 'transport';
 }
 feed=Object.freeze({
  async observe(service,source,signal,run,sent=()=>true){
   const start=now();
   let outcome;
   try{const value=await run();outcome=signal?.aborted?null:'success';return value;}
   catch(error){outcome=failure(error,signal);throw error;}
   finally{if(outcome&&sent()){const at=now();samples.add({service,source,at,durationMs:Math.max(0,at-start),outcome});}}
  },
  summary(service,source='passive'){
   const to=now(),from=to-300000;
   const rows=samples.select(row=>row.service===service&&row.source===source&&row.at>=from&&row.at<=to);
   if(!rows.length)return null;
   const counts=Object.create(null);
   for(const row of rows)counts[row.outcome]=(counts[row.outcome]??0)+1;
   const success=counts.success??0,sampleCount=rows.length,lastObservedAt=Math.max(...rows.map(row=>row.at));
   return {scope:'isolate',source,from,to,lastObservedAt,stale:to-lastObservedAt>60000,sampleCount,counts,successRate:success/sampleCount,p95Ms:p95(rows)};
  },
 });
 providerFeeds.set(env,feed);
 return feed;
}
