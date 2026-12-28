// Database admin Trigger/API. Separate credentials, authorization and bounded query contract.
import {ADMIN_POLICY as P} from '../core/main-core.mjs';
import {getCookie} from '../google-oauth.mjs';
import {systemEnvelope} from '../log-contract.mjs';
import {databasePluginFor} from './database/index.mjs';
import {adminSystemOps,runAdminSystem} from './admin-system.mjs';
import {adminCatalogOperation,adminCatalogsFor} from './admin-catalog-api.mjs';
const summaries=new Map(), pendingSummaries=new Map();
const COOKIE='__Host-cluster-o2-admin';
const encoder=new TextEncoder();
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tokenPattern=/^[0-9a-f]{64}$/;
const FILTERS=new Set(['Type','ALL','HTTP','TIME','USER ID','Category','Plugin','Task','Error Code','Chain Run ID','Severity','Trace ID','Operation ID']);
const dynamic=new Set(['event_id','timestamp_utc','actor_id','chain_run_id','trace_id','span_id','parent_span_id','execution_id','operation_id','session_id','duration_ms']);
const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'};
const error=(status,code,more={})=>Response.json({status:'ERROR',error:{code}},{status,headers:{...headers,...more}});
const ok=(output,more={})=>Response.json({status:'OK',output},{headers:{...headers,...more}});
const cookie=(value,age)=>`${COOKIE}=${value}; Path=/; Max-Age=${age}; Secure; HttpOnly; SameSite=Strict`;
const clear={'Set-Cookie':cookie('',0)};
const authError=()=>error(401,'ADMIN_AUTH_REQUIRED',clear);
const configured=env=>typeof env.DATABASE_PASSWORD==='string'&&encoder.encode(env.DATABASE_PASSWORD).length>=P.passwordMinBytes&&encoder.encode(env.DATABASE_PASSWORD).length<=P.passwordMaxBytes;

async function macKey(env){return crypto.subtle.importKey('raw',encoder.encode(env.O2_FLOW_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);}
async function mac(key,value){return crypto.subtle.sign('HMAC',key,encoder.encode(value))}
async function sessionHash(key,env,token){return hex(await mac(key,JSON.stringify(['database-session',env.DATABASE_PASSWORD,token])));}
async function jsonBody(request,maxBytes=P.bodyBytes){
 if(!request.headers.get('Content-Type')?.startsWith('application/json'))throw Error('BAD_INPUT');
 const length=Number(request.headers.get('Content-Length')||0);
 if(length>maxBytes)throw Error('BODY_TOO_LARGE');
 const reader=request.body?.getReader();if(!reader)throw Error('BAD_INPUT');
 const decoder=new TextDecoder('utf-8',{fatal:true});let size=0,body='';
 try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>maxBytes){await reader.cancel();throw Error('BODY_TOO_LARGE')}body+=decoder.decode(value,{stream:true});}
 body+=decoder.decode();const parsed=JSON.parse(body);if(!parsed||Array.isArray(parsed)||typeof parsed!=='object')throw Error('BAD_INPUT');return parsed;}
 finally{reader.releaseLock();}
}
function filters(value=[]){
 if(!Array.isArray(value)||value.length>P.filters)throw Error('BAD_INPUT');
 return value.map(f=>{
  if(!f||!FILTERS.has(f.type)||typeof f.q!=='string'||f.q.length>P.queryChars||f.q.includes('\0'))throw Error('BAD_INPUT');
  if(f.hour!==undefined){if(f.type!=='TIME'||!Number.isInteger(f.hour)||f.hour<0||f.hour>23)throw Error('BAD_INPUT');return {type:f.type,q:f.q,hour:f.hour};}
  if(!f.q.trim())throw Error('BAD_INPUT');return {type:f.type,q:f.q};
 });
}
function cursor(c){
 if(c==null)return null;
 if(!c||typeof c.at!=='string'||c.at.length>40||!/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d(?::?\d\d)?)$/.test(c.at)||!Number.isFinite(Date.parse(c.at))||typeof c.id!=='string'||!uuid.test(c.id))throw Error('BAD_INPUT');
 return {at:c.at,id:c.id};
}
function fromRow(row){return {at:row.received,id:row.event_id};}
// Lossless versioned page dictionary. Occurrence identity and cursor remain separate.
export function packRows(rows){
 const bodies=[],seen=new Map(),items=[];
 for(const row of rows){
  const body=Object.create(null),extra=Object.create(null);for(const [k,v] of Object.entries(row.envelope))(dynamic.has(k)?extra:body)[k]=v;
  const key=JSON.stringify(body);let index=seen.get(key);if(index===undefined){index=bodies.length;seen.set(key,index);bodies.push(body)}
  items.push({body:index,extra,cursor:fromRow(row)});
 }
 return {version:1,bodies,items};
}
function pageOutput(result,size,reverse=false,known=null){
 const rows=result.rows,selected=rows.slice(0,size),extra=rows.length>size;
 const start=result.scanHead,finish=extra?fromRow(selected.at(-1)):result.scanTail;
 if(reverse)selected.reverse();
 // Existing log envelopes are append-only. Send the new order plus only
 // the bodies the client doesn't already hold; cursors reflect the fresh window.
 const changed=known?selected.filter(row=>!known.has(row.event_id)):selected;
 return {...packRows(changed),...(known?{order:selected.map(row=>row.event_id)}:{}),more:extra||result.scanMore,
  next:reverse?start:finish,head:reverse?finish:start};
}
async function audit(db,event,status){
 const item=systemEnvelope(null,event,status,{source:'backend/src/plugins/database-admin-api.mjs'});
 await db.recordSystemEvent({...item,plugin_id:'database-admin',task_id:'database.admin',chain_id:null,trace_id:null,span_id:null});
}
async function auditProbe(db,sample){
 if(!sample?.observedAt||!/^DB0[0-3]-[0-9]{2}$/.test(sample.id))return;
 const trace=crypto.randomUUID(),available=sample.health==='healthy';
 const envelope=systemEnvelope(null,'DATABASE_PROBE',available?'SUCCESS':'ERROR',{
  task:'database.probe',trace,chainId:'DATABASE_PROBE',plugin:'database',category:'EC',
  error:available?null:sample.health==='timeout'?'DB_PLUGIN_TIMEOUT':'DB_PLUGIN_UNAVAILABLE',source:'backend/src/plugins/database-admin-api.mjs',
 });
 await db.recordSystemEvent({...envelope,task_id:'database.probe.'+sample.id,
  parent_span_id:null,duration_ms:sample.durationMs,
  attributes:{...envelope.attributes,observation_source:'probe',provider_id:'neon',database_id:sample.cluster,node_id:sample.id,schema_status:sample.schemaStatus},
 });
}
// Cache aggregates only, not raw logs. SQL checks authorization on misses;
 // cache hits recheck the live session and cannot extend its lifetime.
async function readSummary(db,origin,hash,fs,and,marks,fresh){
 const key=JSON.stringify([origin,hash,fs,and,marks]);
 const running=pendingSummaries.get(key);
 if(running)return running;
 const now=Date.now();
 for(const [key,entry] of summaries)if(entry.until<=now)summaries.delete(key);
 const cached=summaries.get(key);
 if(!fresh&&cached){
  if(!await db.admin.valid(hash)){summaries.delete(key);throw Object.assign(Error(),{code:'28000'});}
  return cached.value;
 }
 if(pendingSummaries.size>=P.summaryConcurrent)throw Object.assign(Error(),{code:'ADMIN_BUSY'});
 const result=(async()=>{
  const value=await db.admin.summary(hash,fs,and,marks);
  if(summaries.size>=P.summaryCacheEntries)summaries.delete(summaries.keys().next().value);
  summaries.set(key,{value,until:Date.now()+P.summaryCacheMs});
  return value;
 })();
 pendingSummaries.set(key,result);
 try{return await result;}finally{pendingSummaries.delete(key);}
}
export async function databaseAdminRoute(request,env,db,pluginFor=databasePluginFor,catalogFor=adminCatalogsFor){
 const op=new URL(request.url).pathname.slice('/api/v1/database/'.length);
 const catalog=adminCatalogOperation(op);
 if(!catalog&&!adminSystemOps.has(op)&&!['login','session','logout','logs','summary','chain','export','management-overview','management-probe','management-probe-intent','management-metrics','management-registry','management-shards','management-backups'].includes(op))return error(404,'ROUTE_NOT_FOUND');
 if(request.method!=='POST')return error(405,'METHOD_NOT_ALLOWED');
 if(request.headers.get('Origin')!==env.O2_ORIGIN)return error(403,'ACCESS_DENIED');
 if(!configured(env)||!db?.admin)return error(503,'ADMIN_UNAVAILABLE');
 let body;
 if(!catalog)try{body=await jsonBody(request,op==='system-rates-write'?262144:P.bodyBytes);}catch(e){return error(e.message==='BODY_TOO_LARGE'?413:400,'INVALID_REQUEST');}
 try{
  const key=await macKey(env),token=getCookie(request,COOKIE);
  if(op==='login'){
   if(typeof body.password!=='string'||encoder.encode(body.password).length>P.passwordMaxBytes)return error(400,'INVALID_REQUEST');
   // Only the trusted Cloudflare-supplied client address; global gate also covers missing/spoofed values.
   const subject=hex(await mac(key,JSON.stringify(['database-login',request.headers.get('CF-Connecting-IP')||'unknown'])));
   if(!await db.admin.admit(subject))return error(429,'ADMIN_RATE_LIMIT',{'Retry-After':String(P.loginWindowSeconds)});
   const expected=await mac(key,JSON.stringify(['database-password',env.DATABASE_PASSWORD]));
   const authorized=await crypto.subtle.verify('HMAC',key,expected,encoder.encode(JSON.stringify(['database-password',body.password])));
   if(!authorized){await audit(db,'DATABASE_LOGIN','DENIED');return error(401,'ADMIN_INVALID_CREDENTIALS');}
   const fresh=hex(crypto.getRandomValues(new Uint8Array(32))),hash=await sessionHash(key,env,fresh);
   if(tokenPattern.test(token||''))await db.admin.revoke(await sessionHash(key,env,token));
   if(!await db.admin.issue(hash))return error(503,'ADMIN_UNAVAILABLE');
   try{await audit(db,'DATABASE_LOGIN','SUCCESS')}catch(e){await db.admin.revoke(hash);throw e;}
   return ok({role:'database-admin',name:'Database',limits:{page:P.pageSize,filters:P.filters,queryChars:P.queryChars,scrollLookaheadPx:P.scrollLookaheadPx}},{'Set-Cookie':cookie(fresh,P.sessionSeconds)});
  }
  if(!tokenPattern.test(token||'')){if(catalog)await audit(db,'ADMIN_CATALOG_ACCESS','DENIED').catch(()=>{});return authError();}
  const hash=await sessionHash(key,env,token);
  if(op==='session')return await db.admin.valid(hash)?ok({role:'database-admin',name:'Database',limits:{page:P.pageSize,filters:P.filters,queryChars:P.queryChars,scrollLookaheadPx:P.scrollLookaheadPx}}):authError();
  if(op==='logout'){
   await db.admin.revoke(hash);await audit(db,'DATABASE_LOGOUT','SUCCESS');return ok({revoked:true},clear);
  }
  if(adminSystemOps.has(op)){
   if(!await db.admin.valid(hash))return authError();
   const write=!['system-users','system-rates','system-jobs'].includes(op);
   if(write)await audit(db,'ADMIN_SYSTEM_'+op.slice(7).toUpperCase(),'STARTED');
   try{
    const result=await runAdminSystem({op,body,env,db,hash,pluginFor,catalogs:catalogFor(env,pluginFor),signal:request.signal});
    if(write)await audit(db,'ADMIN_SYSTEM_'+op.slice(7).toUpperCase(),'SUCCESS').catch(()=>{});
    if(!await db.admin.valid(hash))return authError();
    return ok(result);
   }catch(e){
    if(write)await audit(db,'ADMIN_SYSTEM_'+op.slice(7).toUpperCase(),'ERROR').catch(()=>{});
    const code=e.code==='P0001'?e.message:e.code;
    if(code==='ADMIN_AUTH_REQUIRED')return authError();
    if(code==='ADMIN_CONFLICT')return error(409,code);
    if(['ADMIN_INVALID','ADMIN_LIMIT','ADMIN_QUOTA_RANGE','ADMIN_RATE_FORMAT'].includes(code))return error(400,code);
    return error(503,code==='ADMIN_DB02_REQUIRED'?code:'ADMIN_UNAVAILABLE');
   }
  }
  if(catalog){
   if(!await db.admin.valid(hash)){await audit(db,'ADMIN_CATALOG_ACCESS','DENIED').catch(()=>{});return authError();}
   try{body=await jsonBody(request,op==='parameter-import'||op==='parameter-import-preview'?262144:P.bodyBytes);}catch(e){return error(e.message==='BODY_TOO_LARGE'?413:400,'INVALID_REQUEST');}
   if(catalog.write){
    await audit(db,catalog.audit,'STARTED');
    if(!await db.admin.valid(hash))return authError();
   }
   try{
    const result=await catalog.run(catalogFor(env,pluginFor),body,request.signal);
    if(catalog.audit)await audit(db,catalog.audit,'SUCCESS').catch(()=>console.warn('ADMIN_CATALOG_AUDIT_FAILED'));
    if(!await db.admin.valid(hash))return authError();
    return ok(result);
   }catch(e){
    await audit(db,catalog.audit||'ADMIN_CATALOG_REQUEST','ERROR').catch(()=>{});
    if(e.code==='PARAMETER_CONFLICT')return error(409,e.code);
    if(e.code==='PARAMETER_VALIDATION')return Response.json({status:'ERROR',error:{code:e.code,issues:e.details}},{status:400,headers});
    if(['CATALOG_INVALID','CATALOG_LIMIT','PARAMETER_FORMAT','PARAMETER_UNKNOWN','PARAMETER_READ_ONLY','PARAMETER_TYPE','PARAMETER_RANGE'].includes(e.code))return error(400,e.code);
    return error(503,'PARAMETER_STORAGE');
   }
  }
  if(op.startsWith('management-')){
   if(env.DATABASE_PLUGIN_ENABLED==='0')return error(503,'DB_PLUGIN_DISABLED');
   if(!await db.admin.valid(hash))return authError();
   const result=await pluginFor(env).execute(op.slice('management-'.length),body,{authorized:true,signal:request.signal});
   if(op==='management-probe'||op==='management-probe-intent'&&result.probed){
    const sample=op==='management-probe'?result:result.items.find(row=>row.id===result.probed);
    await auditProbe(db,sample).catch(()=>console.warn('DATABASE_PROBE_AUDIT_FAILED'));
   }
   // A revoked session must not receive a completed probe or metrics response.
   if(!await db.admin.valid(hash))return authError();
   return ok(result);
  }
  const fs=filters(body.filters),and=body.and===true;
  if(op==='summary')return ok({...await readSummary(db,env.O2_ORIGIN,hash,fs,and,filters(body.marks),body.fresh===true),hours:P.statisticsHours});
  const before=cursor(body.before),after=cursor(body.after);
  const chain=op==='chain'?body.chain:null;
  if(op==='chain'&&(typeof chain!=='string'||!chain||chain.length>P.queryChars))return error(400,'INVALID_REQUEST');
  const size=op==='export'?P.exportSize:P.pageSize;
  const reverse=op==='logs'&&body.previous===true;
  if(reverse&&(!after||before))return error(400,'INVALID_REQUEST');
  let known=null;
  if(body.reconcile!==undefined){
   if(op!=='logs'||before||after||reverse||!Array.isArray(body.reconcile)||body.reconcile.length>P.pageSize||
       body.reconcile.some(id=>typeof id!=='string'||!uuid.test(id)))return error(400,'INVALID_REQUEST');
   known=new Set(body.reconcile.map(id=>id.toLowerCase()));
   if(known.size!==body.reconcile.length)return error(400,'INVALID_REQUEST');
  }
  const rows=await db.admin.page(hash,{filters:op==='chain'?[]:fs,and,before,after,size,chain,reverse});
  if(op==='export')await audit(db,'DATABASE_LOG_EXPORT','SUCCESS');
  return ok(pageOutput(rows,size,reverse,known));
 }catch(e){
  if(e?.code==='28000')return authError();
  if(e?.code==='ADMIN_BUSY')return error(429,'ADMIN_BUSY',{'Retry-After':'1'});
  if(e?.code==='DB_PLUGIN_INVALID')return error(400,e.code);
  if(e?.code==='DB_PLUGIN_BUSY')return error(429,e.code);
  if(e?.code==='DB_PLUGIN_POLICY_INVALID'||e?.code==='DB_PLUGIN_ABORTED'||e?.code==='DB_PLUGIN_NOT_READY')return error(503,e.code);
  if(e.message==='BAD_INPUT')return error(400,'INVALID_REQUEST');
  // Never log request payloads, headers, secrets or database exception contents.
  return error(503,'ADMIN_UNAVAILABLE');
 }
}
