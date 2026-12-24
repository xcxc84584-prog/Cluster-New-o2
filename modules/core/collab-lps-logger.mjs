// Tiered, non-blocking event logger scoped to Collab and LPS (PRD 26, 27, 28).
// Authoritative SECURITY / COMMIT / TERMINAL events are never sampled or dropped.
// High-frequency PERF / DEBUG / TRACE entries support sampling, aggregation, TTL
// retention, bounded ring storage, and async batch flushing.

const AUTHORITATIVE_TIERS=new Set(['SECURITY','COMMIT','TERMINAL']);
const AUTHORITATIVE_EVENTS=new Set([
 'COLLAB_AGENT_SPAWN',
 'COLLAB_AGENT_TERMINATE',
 'COLLAB_TASK_DISPATCH',
 'COLLAB_TASK_TERMINAL',
 'COLLAB_TX_SETTLE',
 'COLLAB_MERGE',
 'COLLAB_RECOVERY',
 'COLLAB_CAS_CONFLICT',
 'COLLAB_FACTOR_CHANGE',
 'LPS_DEVICE_REGISTER',
 'LPS_DEVICE_BIND',
 'LPS_DEVICE_STOP',
 'LPS_DEVICE_UNBIND',
 'LPS_TASK_ENQUEUE',
 'LPS_TASK_TERMINAL',
 'LPS_TASK_CANCEL',
 'LPS_SIGNATURE_VERIFIED',
 'LPS_AUTH_DENIED',
 'LPS_PERMISSION_CHANGED',
]);
const SENSITIVE_KEY_RE=/(?:token|secret|password|authorization|api[_-]?key|cookie|credential)/i;
const enc=new TextEncoder();

function redactValue(value,depth=0){
 if(depth>5)return '[REDACTED_DEPTH]';
 if(typeof value==='string'){
  return value
   .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,'Bearer [REDACTED]')
   .replace(/(?:lps_pair_|lps_boot_|lps_bind_|lps_dev_|o2o_|sk-)[A-Za-z0-9._-]{6,}/gi,'[REDACTED]')
   .replace(/([?&](?:token|secret|key|auth|signature)=)[^&\s]+/gi,'$1[REDACTED]');
 }
 if(Array.isArray(value))return value.slice(0,100).map(v=>redactValue(v,depth+1));
 if(value&&typeof value==='object'){
  const out={};
  for(const [k,v] of Object.entries(value)){
   if(SENSITIVE_KEY_RE.test(k))out[k]='[REDACTED]';
   else out[k]=redactValue(v,depth+1);
  }
  return out;
 }
 return value;
}

export function createCollabLpsLogger({
 sink=null,
 sampleRate=1.0,
 maxEntries=2048,
 batchSize=32,
 retentionMs=24*60*60*1000,
 now=Date.now,
}={}){
 const entries=[];
 const pending=[];
 const metrics=new Map();
 let bytesStored=0;
 let droppedSampled=0;
 let evictedOld=0;
 let flushCount=0;
 let sinkFailures=0;
 let flushing=null;
 let sampleSeq=0;

 function isAuthoritative(event){
  return AUTHORITATIVE_TIERS.has(event.tier)||AUTHORITATIVE_TIERS.has(event.category)||AUTHORITATIVE_EVENTS.has(event.event_type);
 }

 function shouldSample(){
  if(sampleRate>=1)return true;
  if(sampleRate<=0)return false;
  sampleSeq=(sampleSeq+1)%1000;
  return (sampleSeq/1000)<sampleRate;
 }

 function pruneExpired(){
  const cutoff=now()-retentionMs;
  while(entries.length>0&&(entries.length>maxEntries||Date.parse(entries[0].timestamp_utc)<cutoff)){
   // Never evict authoritative events ahead of non-authoritative ones unless over total cap.
   if(entries.length<=maxEntries&&entries[0].authoritative)break;
   const idx=entries.length>maxEntries?entries.findIndex(e=>!e.authoritative):0;
   const dropAt=idx>=0?idx:0;
   const [removed]=entries.splice(dropAt,1);
   bytesStored=Math.max(0,bytesStored-(removed._bytes||0));
   evictedOld++;
  }
 }

 function record(input={}){
  const eventType=String(input.event_type||'EVENT');
  const category=String(input.category||'EC');
  const tier=String(input.tier||(AUTHORITATIVE_TIERS.has(category)||AUTHORITATIVE_EVENTS.has(eventType)?'SECURITY':'PERF'));
  const authoritative=isAuthoritative({tier,category,event_type:eventType});
  if(!authoritative&&!shouldSample()){
   droppedSampled++;
   return null;
  }
  const trace=input.trace||{};
  const event={
   schema_version:1,
   event_id:input.event_id||crypto.randomUUID(),
   timestamp_utc:input.timestamp_utc||new Date(now()).toISOString(),
   plugin_id:String(input.plugin_id||'collab-lps'),
   event_type:eventType,
   category,
   tier,
   authoritative,
   severity:input.severity||(input.status==='ERROR'||input.status==='FAILED'?'ERROR':input.status==='DENIED'?'WARN':'INFO'),
   status:String(input.status||'INFO'),
   error_code:input.error_code?String(input.error_code):null,
   trace_id:input.trace_id??trace.trace_id??null,
   span_id:input.span_id??trace.span_id??crypto.randomUUID(),
   parent_span_id:input.parent_span_id??trace.parent_span_id??null,
   actor_id:input.actor_id??trace.actor_id??null,
   tree_id:input.tree_id??trace.tree_id??null,
   agent_id:input.agent_id??trace.agent_id??null,
   parent_agent_id:input.parent_agent_id??trace.parent_agent_id??null,
   task_id:input.task_id??trace.task_id??null,
   operation_id:input.operation_id??trace.operation_id??null,
   duration_ms:Number.isFinite(input.duration_ms)?Math.max(0,Math.round(input.duration_ms*100)/100):null,
   message:redactValue(String(input.message||eventType).slice(0,512)),
   attributes:redactValue(input.attributes&&typeof input.attributes==='object'?input.attributes:{}),
  };
  const approxBytes=enc.encode(JSON.stringify(event)).byteLength;
  Object.defineProperty(event,'_bytes',{value:approxBytes,enumerable:false});
  entries.push(event);
  bytesStored+=approxBytes;
  pruneExpired();
  if(typeof sink==='function'){
   pending.push(event);
   if(pending.length>=batchSize)void flush();
  }
  return event;
 }

 function recordMetric(name,durationMs=0,{sqlCount=0,wireBytes=0,ok=true}={}){
  const key=String(name||'op');
  let b=metrics.get(key);
  if(!b){b={name:key,count:0,errors:0,total_ms:0,max_ms:0,sql_count:0,wire_bytes:0};metrics.set(key,b);}
  b.count++;
  if(!ok)b.errors++;
  const ms=Number.isFinite(durationMs)&&durationMs>=0?durationMs:0;
  b.total_ms+=ms;
  if(ms>b.max_ms)b.max_ms=ms;
  b.sql_count+=sqlCount;
  b.wire_bytes+=wireBytes;
  return b;
 }

 async function flush(){
  if(typeof sink!=='function'||!pending.length)return {flushed:0};
  if(flushing)return flushing;
  flushing=(async()=>{
   let total=0;
   try{
    while(pending.length>0){
     const batch=pending.splice(0,batchSize);
     flushCount++;
     try{
      await sink(batch);
      total+=batch.length;
     }catch{
      sinkFailures++;
      // Retain authoritative events for retry on next flush; never crash hot path.
      const keep=batch.filter(e=>e.authoritative);
      if(keep.length)pending.unshift(...keep);
      break;
     }
    }
   }finally{flushing=null;}
   return {flushed:total};
  })();
  return flushing;
 }

 function query({traceId=null,agentId=null,taskId=null,pluginId=null,category=null,authoritativeOnly=false,limit=200}={}){
  const out=[];
  for(let i=entries.length-1;i>=0&&out.length<limit;i--){
   const e=entries[i];
   if(traceId&&e.trace_id!==traceId)continue;
   if(agentId&&e.agent_id!==agentId)continue;
   if(taskId&&e.task_id!==taskId)continue;
   if(pluginId&&e.plugin_id!==pluginId)continue;
   if(category&&e.category!==category)continue;
   if(authoritativeOnly&&!e.authoritative)continue;
   out.push(e);
  }
  return out.reverse();
 }

 function reconstructTrace(traceId){
  const events=query({traceId,limit:maxEntries}).sort((a,b)=>a.timestamp_utc.localeCompare(b.timestamp_utc));
  const bySpan=new Map();
  const roots=[];
  for(const e of events){
   bySpan.set(e.span_id,{event:e,children:[]});
  }
  for(const node of bySpan.values()){
   const parentSpan=node.event.parent_span_id;
   if(parentSpan&&bySpan.has(parentSpan)&&parentSpan!==node.event.span_id){
    bySpan.get(parentSpan).children.push(node);
   }else{
    roots.push(node);
   }
  }
  return Object.freeze({trace_id:traceId,event_count:events.length,events,roots});
 }

 function stats(){
  return Object.freeze({
   stored_events:entries.length,
   pending_flush:pending.length,
   bytes_stored:bytesStored,
   dropped_sampled:droppedSampled,
   evicted_old:evictedOld,
   flush_count:flushCount,
   sink_failures:sinkFailures,
   metrics:Array.from(metrics.values()).map(m=>Object.freeze({...m,avg_ms:m.count?Number((m.total_ms/m.count).toFixed(3)):0})),
  });
 }

 function gc(){
  const before=entries.length;
  pruneExpired();
  return before-entries.length;
 }

 return Object.freeze({record,recordMetric,flush,query,readByTrace:traceId=>query({traceId,limit:maxEntries}),reconstructTrace,stats,gc});
}
