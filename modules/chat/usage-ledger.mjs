// Actor-local Agent billing. Separate encrypted shards survive deletion of
// transcripts, attachments, search terms and room credentials.
const LIMIT = 24;
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const validCount = n => Number.isSafeInteger(n) && n >= 0;
const safeMetaStr=v=>typeof v==='string'&&/^-?[A-Za-z0-9_.:-]{1,64}$/.test(v)?v:null;
function normalizeMeta(meta) {
 if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
 const out = {};
 const status = ['PRICED','PARTIAL','UNPRICED'].includes(meta.pricingStatus) ? meta.pricingStatus : null;
 if (status) out.pricingStatus = status;
 for (const k of ['provider','rateRevision','inputAtto','outputAtto','cachedAtto','cacheWriteAtto','totalAtto','unpricedInputTokens','unpricedOutputTokens','unpricedCachedTokens','unpricedCacheWriteTokens','unpricedTotalTokens','inputCostUsd','outputCostUsd','cachedCostUsd','cacheWriteCostUsd','totalCostUsd']) {
  const s = safeMetaStr(meta[k]);
  if (s !== null) out[k] = s;
 }
 if (/^\d{1,20}$/.test(String(meta.totalTokens))) out.totalTokens=String(meta.totalTokens);
 if (validCount(meta.cacheWrite)) out.cacheWrite = meta.cacheWrite;
 return Object.keys(out).length ? out : null;
}
function normalize(rows) {
 if (!Array.isArray(rows)) return [];
 return rows.flatMap(row => {
  if (!Array.isArray(row) || !Number.isFinite(Date.parse(row[0])) || !validCount(row[2]) || !validCount(row[3])) return [];
  const date = new Date(row[0]).toISOString();
  // Restrict provider-controlled model names to safe CSV values.
  const name = String(row[1] ?? '').replace(/[^A-Za-z0-9_.:-]/g,'').slice(0,128).replace(/^[^A-Za-z0-9]+/,'');
  const meta = normalizeMeta(row[5]);
  const tuple = [date,name,row[2],row[3],validCount(row[4]) ? row[4] : null];
  if (meta) tuple.push(meta);
  return [tuple];
 });
}
// Allowlisted scalar-only accounting records: never serialize prompts, URLs,
 // credential material, response bodies or provider-supplied free text.
const identifier=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(v)?v:null;
const countOrNull=v=>validCount(v)?v:null;
const sources=new Set(['OBSERVED_HTTP_SUBMISSIONS','PROVIDER_REPORTED','PROVIDER_OUTPUT_OBSERVED','PARTIAL_PROVIDER_OUTPUT','SINGLEFLIGHT','UNRECORDED']);
export function normalizeSearchUsage(row,actor) {
 if(!row||typeof row!=='object'||!identifier(row.event_id)||!identifier(row.operation_id)||!Number.isFinite(Date.parse(row.timestamp_utc)))return null;
 let accountId=actor;try{const scope=JSON.parse(actor);if(Array.isArray(scope))accountId=scope[1]}catch{}
 if(row.actor_id!=null&&row.actor_id!==actor&&row.actor_id!==accountId)return null;
 return {
  event_id:row.event_id,operation_id:row.operation_id,task_id:identifier(row.task_id),actor_id:actor,
  session_id:identifier(row.session_id),timestamp_utc:new Date(row.timestamp_utc).toISOString(),
  provider:identifier(row.provider),model:identifier(row.model),
  logical_count:countOrNull(row.logical_count),search_count:countOrNull(row.search_count),
  provider_requests:countOrNull(row.provider_requests),provider_search_count:countOrNull(row.provider_search_count),
  count_source:sources.has(row.count_source)?row.count_source:'UNRECORDED',
  provider_count_source:sources.has(row.provider_count_source)?row.provider_count_source:'UNRECORDED',
  status:['SUCCESS','ERROR','CANCELLED','UNKNOWN'].includes(row.status)?row.status:'UNKNOWN',
  retry_count:countOrNull(row.retry_count),duration_ms:countOrNull(row.duration_ms),error_code:identifier(row.error_code),
  input_tokens:countOrNull(row.input_tokens),output_tokens:countOrNull(row.output_tokens),
 };
}
export function aggregateSearchUsage(rows,{start='',end=''}={}){
 let count=0,known=0,unknown=0;
 const selected=[],seen=new Set();
 for(const row of rows||[]){
  if(!row||seen.has(row.event_id)||!Number.isFinite(Date.parse(row.timestamp_utc)))continue;
  const day=new Date(Date.parse(row.timestamp_utc)+28800000).toISOString().slice(0,10);
  if(start&&day<start||end&&day>end)continue;
  seen.add(row.event_id);selected.push(row);
  if(validCount(row.search_count)){
   count+=row.search_count;known++;
   if(row.count_source==='PARTIAL_PROVIDER_OUTPUT')unknown++;
  }else unknown++;
 }
 return {count:known?count:null,known,unknown,rows:selected};
}
const csvEscape=v=>{
 let str=v==null?'':String(v);
 if(/^[=+@-]/.test(str))str="'"+str;
 return /[",\r\n]/.test(str)?'"'+str.replace(/"/g,'""')+'"':str;
};
export function usageInvoiceRows(tokens,search,{unrecorded='未記錄',hitRate=(cached,input)=>input?(cached/input*100).toFixed(2)+'%':'—',meterRow=null}={}){
 const baseFields=['Time','Model','Input Token','Output Token','Cached Token','Cache Hit Rate','Data Type','Provider','Network Search Count','Count Source','Logical Search Count','Provider Requests','Provider Search Count','Provider Count Source','Status','Task ID','Operation ID','Event ID','Session ID','Retry Count','Duration ms','Error Code','Search Input Token','Search Output Token'];
 const usdFields=['Metering Status','Rate Revision','Input USD','Output USD','Cached USD','Total USD','Unmetered Token','Cache Write Token','Cache Write USD'];
 const includeMetering=typeof meterRow==='function'||tokens.some(r=>r[5]?.pricingStatus||r[5]?.totalCostUsd);
 const fields=includeMetering?[...baseFields,...usdFields]:baseFields;
 const rows=[...tokens.map(r=>{
  const meta=r[5]||null;
  const m=meta?.pricingStatus?meta:(typeof meterRow==='function'?meterRow(r):null);
  const base=[r[0],r[1],r[2],r[3],r[4],r[4]==null?'—':hitRate(r[4],r[2]),'API',m?.provider||meta?.provider||'',unrecorded];
  if(!includeMetering)return base;
  const padded=[...base];while(padded.length<baseFields.length)padded.push('');
  return [...padded,m?.pricingStatus??'',m?.rateRevision??'',m?.inputCostUsd??'',m?.outputCostUsd??'',m?.cachedCostUsd??'',m?.totalCostUsd??'',m?.unpricedTotalTokens??'',m?.cacheWrite??'',m?.cacheWriteCostUsd??''];
 }),...search.map(r=>[
  r.timestamp_utc,r.model,'','','','','NETWORK_SEARCH',r.provider,r.search_count??unrecorded,r.count_source,r.logical_count,r.provider_requests,r.provider_search_count,r.provider_count_source,r.status,r.task_id,r.operation_id,r.event_id,r.session_id,r.retry_count,r.duration_ms,r.error_code,r.input_tokens,r.output_tokens
 ])].sort((a,b)=>b[0].localeCompare(a[0]));
 return [fields,...rows.map(r=>fields.map((_,i)=>r[i]??''))].map(r=>r.map(csvEscape).join(','));
}

function keyPage(db, name, start, stop) {
 const r = db.transaction(name).objectStore(name).openKeyCursor(IDBKeyRange.bound(start,stop,true,true));
 return new Promise((resolve, reject) => {
  const keys = [];
  r.onerror = () => reject(r.error);
  r.onsuccess = () => {
   const c = r.result;
   if(!c){resolve(keys);return}
   keys.push(c.primaryKey);
   if(keys.length===LIMIT)resolve(keys);else c.continue();
  };
 });
}
export function createUsageLedger({actor,db,get,write,seal,unseal,readHeader,mutate}) {
 const key = id => [actor,'usage',id];
 const marker = JSON.stringify([actor,'usage-v1-migrated']);
 const aad = id => JSON.stringify(key(id));
 async function capture(id,source) {
  const rows = normalize(source);
  return rows.length ? {id,value:await seal(aad(id),rows)} : null;
 }
 function put(s,entry) { if(entry)s('actors').put(entry.value,key(entry.id)); }
 // Called under the same mutation lock as the room deletion transaction.
 async function beforeDelete(id) {
  if(await get('actors',key(id)))return null;
  return capture(id,(await readHeader(id))?.usage);
 }
 async function migrate() {
  if(await get('actors',marker))return;
  let cursor=[actor];
  for(;;) {
   const page = await keyPage(db,'rooms',cursor,[actor,[]]);
   for(const primary of page) {
    const id = primary[1];
    await mutate(async () => {
     const entry = await beforeDelete(id);
     if(entry)await write(['actors'],s=>put(s,entry));
    });
   }
   if(page.length<LIMIT)break;
   cursor=page.at(-1);
   await tick();
  }
  // Concurrent new room saves and deletions write their own shards atomically.
  await mutate(()=>write(['actors'],s=>s('actors').put(true,marker)));
 }
 async function all() {
  await migrate();
  let cursor=[actor,'usage'];
  const rows=[];
  for(;;) {
   const page=await keyPage(db,'actors',cursor,[actor,'usage',[]]);
   for(const primary of page){
    const record=await get('actors',primary);
    if(!record)continue;
    const shard=await unseal(aad(primary[2]),record);
    for(const row of normalize(shard))rows.push(row);
   }
   if(page.length<LIMIT)break;
   cursor=page.at(-1);
   await tick();
  }
  return rows.sort((a,b)=>b[0].localeCompare(a[0]));
 }
 // Per-event encrypted shards use the existing actor store/mutation lock.
 // Inserting the same receipt again after resume or in a second tab is a no-op.
 const searchKey=id=>[actor,'network-search',id],searchAAD=id=>JSON.stringify(searchKey(id));
 async function recordSearch(raw){
  const row=normalizeSearchUsage(raw,actor);if(!row)throw Error('INVALID_SEARCH_USAGE');
  return mutate(async()=>{
   if(await get('actors',searchKey(row.event_id)))return false;
   const value=await seal(searchAAD(row.event_id),row);
   await write(['actors'],s=>s('actors').put(value,searchKey(row.event_id)));
   return true;
  });
 }
 async function allSearch(){
  let cursor=[actor,'network-search'];const rows=[];
  for(;;){
   const page=await keyPage(db,'actors',cursor,[actor,'network-search',[]]);
   for(const primary of page){
    const shard=await get('actors',primary);
    if(!shard)continue;
    const row=normalizeSearchUsage(await unseal(searchAAD(primary[2]),shard),actor);
    if(row)rows.push(row);
   }
   if(page.length<LIMIT)break;
   cursor=page.at(-1);await tick();
  }
  return rows.sort((a,b)=>b.timestamp_utc.localeCompare(a.timestamp_utc));
 }
 return {all,beforeDelete,capture,put,recordSearch,allSearch};
}
