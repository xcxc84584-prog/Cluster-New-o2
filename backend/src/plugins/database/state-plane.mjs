import {neon} from '@neondatabase/serverless';
import {deriveExecutionPolicy} from './adaptive.mjs';
import {bootstrapRegistry,expectedIdentity,endpointIdentity} from './registry.mjs';

const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)?v.toLowerCase():null;
const bigint=v=>typeof v==='string'&&/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
const timestamp=v=>Number.isSafeInteger(v)&&v>0&&v<=8640000000000000;
const keys=(v,allow)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>allow.includes(k));
const kinds=['session','credential','task'];
const errors=new Set(['STATE_INPUT_INVALID','STATE_PERMIT_REJECTED','STATE_VERSION_CONFLICT','STATE_OPERATION_CONFLICT','STATE_SECURITY_DEADLINE','STATE_TRANSITION_REJECTED','SYNC_OUTBOX_CAPACITY','FENCE_REJECTED','SCHEDULER_TARGET_MISMATCH']);
const fail=code=>({status:'failed',code});
const SQL={
 read:'SELECT cluster_db_plugin.state_read($1::uuid,$2::uuid,$3::bigint,$4::text,$5::uuid,$6::uuid,$7::uuid,$8::bigint) AS value',
 mutate:'SELECT cluster_db_plugin.state_mutate($1::uuid,$2::uuid,$3::bigint,$4::uuid,$5::bigint,$6::uuid,$7::text,$8::uuid,$9::text,$10::bigint,$11::uuid,$12::uuid,$13::text,$14::timestamptz,$15::timestamptz,$16::uuid,$17::uuid,$18::bigint) AS value',
 lookup:'SELECT cluster_db_plugin.state_operation($1::uuid,$2::uuid,$3::bigint,$4::uuid,$5::uuid,$6::uuid,$7::bigint) AS value',
 outbox:'SELECT cluster_db_plugin.state_outbox_list($1::uuid,$2::uuid,$3::bigint,$4::bigint,$5::integer,$6::uuid,$7::uuid,$8::bigint) AS value'
};
export function neonStateAdapter(connectionString,createClient=neon){
 return Object.freeze({async run(mode,params,signal){
  const before=()=>Object.assign(Error('DB_PLUGIN_DEADLINE'),{dispatchState:'NOT_SUBMITTED'});
  if(signal?.aborted)throw before();
  let client;try{client=createClient(connectionString);}catch{throw before();}
  if(signal?.aborted)throw before();
  const rows=await client.query(SQL[mode],params,{fetchOptions:{signal}});
  if(rows?.length!==1||!Object.hasOwn(rows[0],'value'))throw Error('DB_PLUGIN_INVALID_PROVIDER_RESULT');
  return rows[0].value;
 }});
}
function until(p,signal){
 return new Promise((resolve,reject)=>{
  const abort=()=>{cleanup();reject(Error('DB_PLUGIN_DEADLINE'));};
  const cleanup=()=>signal.removeEventListener('abort',abort);
  Promise.resolve(p).then(v=>{cleanup();resolve(v)},e=>{cleanup();reject(e)});
  if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
 });
}
function validate(r){
 if(!keys(r,['version','requestId','traceId','operation','operationId','deadlineAt','input'])||
 r.version!==1||!uuid(r.requestId)||(r.traceId!==undefined&&!uuid(r.traceId))||!timestamp(r.deadlineAt))return null;
 const i=r.input,action=typeof r.operation==='string'&&r.operation.startsWith('state.')?r.operation.slice(6):null;
 const mutation=['create','renew','revoke','transition'].includes(action);
 if(mutation||action==='lookup'){if(!uuid(r.operationId))return null;}
 else if(r.operationId!==undefined)return null;
 if(action==='lookup')return keys(i,[])?{action,mode:'lookup'}:null;
 if(action==='outbox')return keys(i,['after','limit'])&&(i.after==='0'||bigint(i.after))&&Number.isInteger(i.limit)&&i.limit>=1&&i.limit<=1000?{action,mode:'outbox'}:null;
 const fields={read:[],create:['subjectId','credentialRef','expiresAt','securityDeadline'],renew:['expectedVersion','expiresAt'],revoke:['expectedVersion'],transition:['expectedVersion','status']};
 if(!Object.hasOwn(fields,action)||!keys(i,['kind','stateId',...fields[action]])||!kinds.includes(i.kind)||!uuid(i.stateId))return null;
 if(action==='create'&&(!uuid(i.subjectId)||(i.kind==='credential'?!uuid(i.credentialRef):i.credentialRef!==undefined)||
 !timestamp(i.expiresAt)||!timestamp(i.securityDeadline)||i.expiresAt>i.securityDeadline))return null;
 if(mutation&&action!=='create'&&!bigint(i.expectedVersion))return null;
 if(action==='renew'&&(i.kind==='task'||!timestamp(i.expiresAt)))return null;
 if(action==='revoke'&&i.kind==='task')return null;
 if(action==='transition'&&(i.kind!=='task'||!['running','succeeded','failed','cancelled'].includes(i.status)))return null;
 return {action,mode:mutation?'mutate':'read'};
}
const receipt=(v,id)=>keys(v,['operationId','eventId','kind','stateId','version'])&&uuid(v.operationId)===id&&uuid(v.eventId)&&kinds.includes(v.kind)&&uuid(v.stateId)&&bigint(v.version);
const date=v=>typeof v==='string'&&Number.isFinite(Date.parse(v));
function result(mode,v,r){
 if(mode==='mutate'||mode==='lookup'){
  if(v===null&&mode==='lookup')return {status:'unknown'};
  if(!receipt(v,uuid(r.operationId))||(mode==='mutate'&&(v.kind!==r.input.kind||uuid(v.stateId)!==uuid(r.input.stateId))))return null;
  return {status:'committed',output:v};
 }
 if(mode==='read'){
  if(v===null)return {status:'ok',output:null};
  if(!keys(v,['kind','stateId','subjectId','credentialRef','version','status','expiresAt','securityDeadline','changedAt','authoritativeAt','expired','usable'])||
  v.kind!==r.input.kind||uuid(v.stateId)!==uuid(r.input.stateId)||!uuid(v.subjectId)||!bigint(v.version)||
  (v.kind==='credential'?!uuid(v.credentialRef):v.credentialRef!==null)||
  !(v.kind==='task'?['pending','running','succeeded','failed','cancelled']:['active','revoked']).includes(v.status)||
  ![v.expiresAt,v.securityDeadline,v.changedAt,v.authoritativeAt].every(date)||
  Date.parse(v.expiresAt)>Date.parse(v.securityDeadline)||
  v.expired!==(Date.parse(v.expiresAt)<=Date.parse(v.authoritativeAt))||
  v.usable!==(v.status==='active'&&!v.expired))return null;
  return {status:'ok',output:v};
 }
 if(!Array.isArray(v)||v.length>r.input.limit)return null;
 let cursor=r.input.after;
 for(const row of v){
  if(!keys(row,['sequence','eventId','operationId','kind','stateId','version','authorityEpoch','action','createdAt'])||
   !bigint(row.sequence)||BigInt(row.sequence)<=BigInt(cursor)||!uuid(row.eventId)||!uuid(row.operationId)||!kinds.includes(row.kind)||
   !uuid(row.stateId)||!bigint(row.version)||!bigint(row.authorityEpoch)||!date(row.createdAt)||
   !['create','renew','revoke','transition'].includes(row.action))return null;
  cursor=row.sequence;
 }
 return {status:'ok',output:{items:v,nextCursor:cursor}};
}
// Internal only, never used as a browser authentication endpoint. No DB00,
// cached security decision, provider-provided credentials, or caller SQL.
export function createDatabaseStatePlane(env,{authorize,adapter=neonStateAdapter,permitCoordinator,telemetrySink=null,realtime=false,now=Date.now}={}){
 const entry=bootstrapRegistry(env).find(e=>e.id==='DB02'),instance=expectedIdentity(env,entry),connectionString=env[entry.binding];
 const policy=deriveExecutionPolicy(env),maxBudget=policy.operationBudgetMs;
 const ready=env.DATABASE_PLUGIN_STATE_ENABLED==='1'&&env.DATABASE_PLUGIN_SCHEDULER_ENABLED==='1'&&env.DATABASE_PLUGIN_ENABLED!=='0'&&
 entry.configuration==='configured'&&!!endpointIdentity(env.O2_DATABASE_URL)&&!!instance&&typeof authorize==='function'&&
 permitCoordinator?.ready===true&&permitCoordinator.poolId==='db02.state'&&uuid(permitCoordinator.ownerId)&&Number.isSafeInteger(maxBudget)&&maxBudget>0&&maxBudget<=2147483647;
 async function execute(request,context,{signal}={}){
  if(!ready)return fail('DB_PLUGIN_STATE_UNAVAILABLE');
  const op=validate(request);if(!op)return fail('STATE_INPUT_INVALID');
  let r;try{r=structuredClone(request);}catch{return fail('STATE_INPUT_INVALID');}
  const end=Math.min(r.deadlineAt,now()+maxBudget);
  if(end<=now()||signal?.aborted)return fail('DB_PLUGIN_DEADLINE');
  const abort=AbortSignal.any([AbortSignal.timeout(Math.max(1,end-now())),...(signal?[signal]:[])]);
  let a;
  try{a=await until(Promise.resolve().then(()=>authorize(r,context)),abort);}catch{return fail('STATE_DENIED');}
  if(!uuid(a?.tenantId)||!bigint(a?.epoch)||!timestamp(a?.deadlineAt)||
  (op.mode==='mutate'&&(!uuid(a.leaseOwner)||!bigint(a.leaseToken)))||
  (op.action==='create'&&(!timestamp(a.securityDeadlineAt)||r.input.securityDeadline>a.securityDeadlineAt)))return fail('STATE_DENIED');
  const deadline=Math.min(end,a.deadlineAt),i=r.input,tenant=uuid(a.tenantId);
  if(abort.aborted||deadline<=now())return fail('DB_PLUGIN_DEADLINE');
  const budget=Math.floor(deadline-now()),cleanup=Math.max(1,Math.floor(budget/5)),workEnd=deadline-cleanup;
  if(workEnd<=now())return fail('DB_PLUGIN_DEADLINE');
  const work=AbortSignal.any([abort,AbortSignal.timeout(Math.max(1,workEnd-now()))]);
  let grant,outcome='cancelled_before_dispatch',response,permitCalls=0,submitted=0,confirmed=0,releaseAck=false,releaseQuarantined=false,adapterCalls=0,unsubmitted=0;
  const ttl=Math.min(budget,policy.permitTtlMs),grantStarted=now();
  try{
   permitCalls++;
   grant=await until(permitCoordinator.acquirePermit({tenantId:tenant,operationId:op.mode==='mutate'?uuid(r.operationId):null,
    operationName:'state.'+op.mode,units:1,ttlMs:ttl,effectiveLimit:policy.maxConcurrency,realtime:realtime===true,signal:work}),work);
   if(!grant?.granted)return fail('POOL_EXHAUSTED');
   if(!uuid(grant.permitId)||!bigint(String(grant.token))||!date(grant.leaseUntil))return fail('DB_PLUGIN_SCHEDULER_UNAVAILABLE');
   const leaseEnd=Math.min(workEnd,Date.parse(grant.leaseUntil),grantStarted+ttl);
   if(work.aborted||leaseEnd<=now())return fail('DB_PLUGIN_DEADLINE');
   // Reauthorize after waiting for authority/capacity; reject changed identity.
   const b=await until(Promise.resolve().then(()=>authorize(r,context)),work);
   if(uuid(b?.tenantId)!==tenant||b.epoch!==a.epoch||!timestamp(b.deadlineAt)||b.deadlineAt<=now()||
    (op.mode==='mutate'&&(uuid(b.leaseOwner)!==uuid(a.leaseOwner)||b.leaseToken!==a.leaseToken))||
    (op.action==='create'&&(!timestamp(b.securityDeadlineAt)||i.securityDeadline>b.securityDeadlineAt)))return fail('STATE_DENIED');
   const dispatchEnd=Math.min(leaseEnd,b.deadlineAt);
   if(dispatchEnd<=now()||work.aborted)return fail('DB_PLUGIN_DEADLINE');
   const dispatch=AbortSignal.any([work,AbortSignal.timeout(Math.max(1,dispatchEnd-now()))]);
   const base=[instance,tenant,a.epoch],permit=[uuid(grant.permitId),uuid(permitCoordinator.ownerId),String(grant.token)];
   const params=op.mode==='read'?[...base,i.kind,uuid(i.stateId),...permit]:
    op.mode==='lookup'?[...base,uuid(r.operationId),...permit]:
    op.mode==='outbox'?[...base,i.after,i.limit,...permit]:
    [...base,uuid(a.leaseOwner),a.leaseToken,uuid(r.operationId),i.kind,uuid(i.stateId),op.action,i.expectedVersion??null,
     uuid(i.subjectId),uuid(i.credentialRef),i.status??null,i.expiresAt===undefined?null:new Date(i.expiresAt).toISOString(),
     i.securityDeadline===undefined?null:new Date(i.securityDeadline).toISOString(),...permit];
   const provider=adapter(connectionString);
   outcome='unknown';submitted++;adapterCalls++;
   const v=await until(grant.fencedExecution===true
    ?permitCoordinator.executeFenced({permitId:grant.permitId,token:String(grant.token),operationName:'state.'+op.mode,params,timeoutMs:Math.max(1,Math.min(300000,Math.floor(dispatchEnd-now()))),signal:dispatch})
    :provider.run(op.mode,params,dispatch),dispatch);
   confirmed++;
   if(grant.fencedExecution===true)releaseAck=true;
   response=result(op.mode,v,r);
   if(!response)return {status:'unknown'};
   outcome=op.mode==='mutate'?'committed':'ok';
   // A completed receipt query with no receipt does NOT confirm original execution.
   return response;
  }catch(e){
   if(e?.dispatchState==='NOT_SUBMITTED'){submitted=Math.max(0,submitted-1);unsubmitted++;outcome='cancelled_before_dispatch';return fail('DB_PLUGIN_DEADLINE');}
   if(e?.code==='P0001'&&errors.has(e.message)){confirmed++;outcome='failed';return fail(e.message);}
   return outcome==='unknown'?{status:'unknown'}:fail('DB_PLUGIN_SCHEDULER_UNAVAILABLE');
  }finally{
   if(grant?.granted&&uuid(grant.permitId)&&bigint(String(grant.token))&&!releaseAck&&(grant.fencedExecution===true||deadline>now())){
    const releaseSignal=AbortSignal.timeout(grant.fencedExecution===true?1000:Math.max(1,Math.floor(deadline-now())));
    try{permitCalls++;const ack=await until(permitCoordinator.releasePermit({permitId:grant.permitId,token:grant.token,outcome,signal:releaseSignal}),releaseSignal);releaseAck=ack?.status==='RELEASED'&&outcome!=='unknown';releaseQuarantined=ack?.status==='QUARANTINED';}catch{/* lease remains occupied */}
   }
   try{telemetrySink?.({operation:'state.'+op.action,sqlRoundTrips:submitted,confirmedSqlRoundTrips:confirmed,unknownSqlRoundTrips:Math.max(0,submitted-confirmed),permitRoundTrips:permitCalls,adapterCalls,unsubmittedAdapterCalls:unsubmitted,observedQuarantinedPermitUnits:Number(releaseQuarantined),possibleQuarantinedPermitUnits:permitCalls>0&&!releaseAck&&!releaseQuarantined&&(grant?.granted!==false)?1:0});}catch{}
  }
 }
 return Object.freeze({ready,execute});
}
