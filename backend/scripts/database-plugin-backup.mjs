import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {Client} from 'pg';
import {bootstrapRegistry,endpointIdentity,expectedIdentity,expectedSchemaVersion,matchesIdentity} from '../src/plugins/database/registry.mjs';

const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const MAX_CHUNK=1048576;
const MAX_DEPTH=16;
const encoder=value=>Buffer.from(JSON.stringify(value));
const failure=code=>Object.assign(Error(code),{safeCode:code});
const checked=(condition,code)=>{if(!condition)throw failure(code);};
const TABLES=Object.freeze({
 DB01:[['operation_ledger','tenant_id::text||\'/\'||operation_id::text','tenant_id,operation_id,payload_hash,receipt,committed_at'],
  ['outbox','event_id::text','event_id,tenant_id,operation_id,namespace,partition_key,resource_id,resource_version::text,authority_epoch::text,event_type,payload,created_at'],
  ['resource_catalog','tenant_id::text||\'/\'||resource_id::text','tenant_id,resource_id,kind,title,version::text,deleted']],
 DB02:[['authority_state','tenant_id::text||\'/\'||kind||\'/\'||state_id::text','tenant_id,kind,state_id,subject_id,credential_ref,status,version::text,expires_at,security_deadline,changed_at'],
  ['state_operation_ledger','tenant_id::text||\'/\'||operation_id::text','tenant_id,operation_id,payload_hash,receipt'],
  ['state_outbox','event_id::text','event_id,sequence_id::text,tenant_id,operation_id,kind,state_id,version::text,authority_epoch::text,action,created_at']]
});

const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?
 Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const metadata=version=>[1,version.id,version.source,version.sourceInstance,version.schema,version.kind,version.parent,version.depth,version.keyId];
function seal(key,version,ordinal,value){
 const nonce=randomBytes(12);
 const cipher=createCipheriv('aes-256-gcm',key,nonce);
 cipher.setAAD(encoder([...metadata(version),ordinal]));
 return Buffer.concat([nonce,cipher.update(encoder(value)),cipher.final(),cipher.getAuthTag()]);
}
function open(key,version,ordinal,bytes){
 checked(Buffer.isBuffer(bytes)&&bytes.length>=28&&bytes.length<=MAX_CHUNK+28,'BACKUP_ENVELOPE_INVALID');
 try{
  const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
  decipher.setAAD(encoder([...metadata(version),ordinal]));
  decipher.setAuthTag(bytes.subarray(-16));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]));
 }catch{throw failure('BACKUP_INTEGRITY_FAILURE');}
}

function db03(client,instance){
 const invoke=async(name,args)=>{
  const {rows}=await client.query(`SELECT cluster_db_plugin.${name}(${[instance,...args].map((_,i)=>'$'+(i+1)).join(',')}) AS value`,[instance,...args]);
  return rows[0].value;
 };
 return {
  next:v=>invoke('backup_next',[v.source,v.sourceInstance,v.schema,v.keyId]),
  begin:v=>invoke('backup_begin',[v.id,v.source,v.sourceInstance,v.schema,v.kind,v.keyId]),
  put:(id,index,envelope)=>invoke('backup_put',[id,index,envelope]),
  info:id=>invoke('backup_info',[id]),
  chunk:(id,index)=>invoke('backup_chunk',[id,index]),
  capture:(id,count,manifest)=>invoke('backup_capture',[id,count,manifest]),
  complete:id=>invoke('backup_complete',[id])
 };
}

async function* snapshot(client,source,pageSize,checkTime){
 for(const [table,key,fields] of TABLES[source]){
  let after='';
  for(;;){
   checkTime();
   const {rows}=await client.query(`SELECT (${key}) AS key,to_jsonb(r) AS data
    FROM (SELECT ${fields} FROM cluster_db_plugin.${table} WHERE (${key}) COLLATE "C">$1 COLLATE "C"
      ORDER BY (${key}) COLLATE "C" LIMIT $2) r ORDER BY (${key}) COLLATE "C"`,[after,pageSize]);
   for(const row of rows){
    after=row.key;
    yield [table+'/'+row.key,canonical(row.data)];
   }
   if(rows.length<pageSize)break;
  }
 }
}

async function* versionRecords(store,version,key,manifest,checkTime){
 let prior='',records=0;
 const hash=createHash('sha256');
 for(let index=0;index<manifest.count;index++){
  checkTime();
  const bytes=await store.chunk(version.id,index);
  const payload=open(key,version,index,bytes);
  checked(Array.isArray(payload)&&payload.length>0,'BACKUP_CHUNK_INVALID');
  hash.update(bytes);
  for(const entry of payload){
   checked(Array.isArray(entry)&&entry.length===2&&typeof entry[0]==='string'&&entry[0]>prior&&
    (entry[1]===null?version.kind!=='full':typeof entry[1]==='object'&&!Array.isArray(entry[1])),'BACKUP_RECORD_INVALID');
   prior=entry[0];records++;
   yield entry;
  }
 }
 checked(records===manifest.records&&hash.digest('hex')===manifest.digest,'BACKUP_CONTENT_MISMATCH');
}

// A streaming merge preserves key order across full images and deltas. A
// null value is a deletion, including rows removed by source maintenance.
async function* merge(before,after,diff){
 const left=before[Symbol.asyncIterator](),right=after[Symbol.asyncIterator]();
 try{
  let a=await left.next(),b=await right.next();
  while(!a.done||!b.done){
   if(b.done||!a.done&&a.value[0]<b.value[0]){
    yield diff?[a.value[0],null]:a.value;
    a=await left.next();
   }else if(a.done||b.value[0]<a.value[0]){
    checked(diff||b.value[1]!==null,'BACKUP_DELETE_WITHOUT_BASE');
    yield b.value;
    b=await right.next();
   }else{
    if(diff?JSON.stringify(a.value[1])!==JSON.stringify(b.value[1]):b.value[1]!==null)yield b.value;
    a=await left.next();b=await right.next();
   }
  }
 }finally{await Promise.allSettled([left.return?.(),right.return?.()]);}
}

async function materialize(store,id,expected,key,depth,checkTime,allowCaptured=false){
 checkTime();
 const v=await store.info(id);
 checked(v?.id===id&&v.source===expected.source&&v.sourceInstance===expected.sourceInstance&&v.schema===expected.schema&&
  v.keyId===expected.keyId&&v.depth===depth&&depth>=0&&depth<=MAX_DEPTH&&typeof v.manifest==='string'&&(v.completed===true||allowCaptured)&&
  (depth===0?v.kind==='full'&&v.parent===null:UUID.test(v.parent)&&['incremental','differential'].includes(v.kind))&&
  (v.kind!=='differential'||depth===1),'BACKUP_CHAIN_INVALID');
 const manifest=open(key,v,'manifest',Buffer.from(v.manifest,'hex'));
 checked(manifest.consistency==='per-source-repeatable-read'&&manifest.count===v.count&&Number.isSafeInteger(manifest.count)&&manifest.count>=0&&
  Number.isSafeInteger(manifest.records)&&manifest.records>=0&&/^[0-9a-f]{64}$/.test(manifest.digest),'BACKUP_MANIFEST_INVALID');
 const records=versionRecords(store,v,key,manifest,checkTime);
 return depth===0?records:merge(await materialize(store,v.parent,expected,key,depth-1,checkTime),records,false);
}

async function writeChunks(store,version,key,records,maxChunk,checkTime){
 let batch=[],size=2,count=0,total=0;
 const hash=createHash('sha256');
 const flush=async()=>{
  checkTime();
  const bytes=seal(key,version,count,batch);
  await store.put(version.id,count,bytes);
  hash.update(bytes);count++;batch=[];size=2;
 };
 let previous='';
 for await(const record of records){
  checked(record[0]>previous,'BACKUP_RECORD_ORDER');previous=record[0];
  const length=encoder(record).length;
  checked(length+2<=maxChunk,'BACKUP_RECORD_TOO_LARGE');
  if(size+length+(batch.length?1:0)>maxChunk)await flush();
  size+=length+(batch.length?1:0);batch.push(record);total++;
 }
 if(batch.length)await flush();
 return {count,records:total,digest:hash.digest('hex')};
}

export async function runDatabaseBackup(source,target,plan,{now=Date.now}={}){
 const deadline=now()+plan.budget;
 const checkTime=()=>checked(now()<deadline,'BACKUP_DEADLINE');
 const version={id:plan.id,source:plan.entry.id,sourceInstance:plan.sourceId,schema:expectedSchemaVersion[plan.entry.id],kind:plan.kind,keyId:plan.keyId};
 const store=db03(target,plan.targetId);
 try{
  await target.query('BEGIN');
  if(version.kind==='auto'){
   const schedule=await store.next(version);
   if(schedule.kind===null){await target.query('ROLLBACK');return {status:'not_due',source:version.source,dueAt:schedule.dueAt};}
   version.kind=schedule.kind;
  }
  Object.assign(version,await store.begin(version));
  await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await source.query("SET LOCAL TIME ZONE 'UTC'");
  const {rows:[identity]}=await source.query('SELECT *,transaction_timestamp() AS started,pg_current_snapshot()::text AS snapshot FROM cluster_db_plugin.identity()');
  checked(matchesIdentity(identity,plan.entry,plan.sourceId),'BACKUP_SOURCE_MISMATCH');
  const rows=snapshot(source,version.source,plan.pageSize,checkTime);
  const records=version.parent?merge(await materialize(store,version.parent,version,plan.key,version.depth-1,checkTime),rows,true):rows;
  const result=await writeChunks(store,version,plan.key,records,plan.chunkBytes,checkTime);
  const manifest={...result,consistency:'per-source-repeatable-read',eventContinuity:'retained-outbox-only',
   started:identity.started,snapshot:identity.snapshot,scope:TABLES[version.source].map(([table])=>table)};
  await source.query('COMMIT');
  await store.capture(version.id,result.count,seal(plan.key,version,'manifest',manifest));
  checkTime();
  await target.query('COMMIT');
  await verifyDatabaseBackup(target,{...plan,action:'resume',budget:deadline-now()},{now});
  return {id:version.id,source:version.source,kind:version.kind,parent:version.parent,chunks:result.count,records:result.records,
   consistency:manifest.consistency,eventContinuity:manifest.eventContinuity};
 }catch(error){
  await Promise.allSettled([source.query('ROLLBACK'),target.query('ROLLBACK')]);
  if(error?.code==='P0001'&&/^BACKUP_[A-Z_]+$/.test(error.message))throw failure(error.message);
  throw error;
 }
}

export async function verifyDatabaseBackup(target,plan,{now=Date.now}={}){
 const deadline=now()+plan.budget,checkTime=()=>checked(now()<deadline,'BACKUP_DEADLINE');
 const store=db03(target,plan.targetId);
 const resume=plan.action==='resume';
 checkTime();
 await target.query(resume?'BEGIN ISOLATION LEVEL REPEATABLE READ':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 try{
  const info=await store.info(plan.id);
  const expected={source:plan.entry.id,sourceInstance:plan.sourceId,schema:info?.schema,keyId:plan.keyId};
  const verified=await materialize(store,plan.id,expected,plan.key,info?.depth,checkTime,resume);
  let records=0;
  for await(const entry of verified){void entry;records++;}
  checkTime();
  if(resume&&!info.completed)await store.complete(plan.id);
  await target.query('COMMIT');
  return {status:'verified',id:plan.id,source:expected.source,records};
 }catch(error){
  await target.query('ROLLBACK').catch(()=>{});
  throw error;
 }
}

export function backupPlan(env){
 const entries=bootstrapRegistry(env),entry=entries.find(item=>item.id===env.DATABASE_PLUGIN_BACKUP_SOURCE&&Object.hasOwn(TABLES,item.id));
 const target=entries.find(item=>item.id==='DB03');
 checked(env.DATABASE_PLUGIN_BACKUP_ENABLED==='1'&&entry?.configuration==='configured'&&target.configuration==='configured'&&endpointIdentity(env.O2_DATABASE_URL),'BACKUP_NOT_CONFIGURED');
 const sourceId=expectedIdentity(env,entry),targetId=expectedIdentity(env,target);
 const sourceUrl=env.DATABASE_PLUGIN_BACKUP_READER_URL,targetUrl=env.DATABASE_PLUGIN_BACKUP_WRITER_URL;
 for(const [connection,item] of [[sourceUrl,entry],[targetUrl,target]]){
  checked(endpointIdentity(connection)===endpointIdentity(env[item.binding]),'BACKUP_ENDPOINT_MISMATCH');
  const url=new URL(connection);
  checked(!url.hostname.includes('-pooler.')&&url.searchParams.getAll('sslmode').length===1&&url.searchParams.get('sslmode')==='verify-full'&&
   [...url.searchParams.keys()].every(k=>['sslmode','channel_binding'].includes(k))&&decodeURIComponent(url.username)!==decodeURIComponent(new URL(env[item.binding]).username),'BACKUP_ROLE_OR_TRANSPORT_INVALID');
 }
 const id=env.DATABASE_PLUGIN_BACKUP_ID,kind=env.DATABASE_PLUGIN_BACKUP_KIND,keyId=env.DATABASE_PLUGIN_BACKUP_KEY_ID;
 const action=env.DATABASE_PLUGIN_BACKUP_ACTION??'create';
 checked(sourceId&&targetId&&UUID.test(id)&&['create','verify','resume'].includes(action)&&
  (action!=='create'||['auto','full','incremental','differential'].includes(kind))&&typeof keyId==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(keyId)&&
  typeof env.DATABASE_PLUGIN_BACKUP_KEY==='string'&&/^[0-9a-f]{64}$/i.test(env.DATABASE_PLUGIN_BACKUP_KEY),'BACKUP_INPUT_INVALID');
 checked(env.DATABASE_PLUGIN_BACKUP_CONFIRM===`${entry.id}:${sourceId}:DB03:${targetId}`,'BACKUP_CONFIRMATION_REQUIRED');
 const budget=Number(env.DATABASE_PLUGIN_BACKUP_BUDGET_MS),pageSize=Number(env.DATABASE_PLUGIN_BACKUP_PAGE_SIZE??128),chunkBytes=Number(env.DATABASE_PLUGIN_BACKUP_CHUNK_BYTES??262144);
 checked(Number.isSafeInteger(budget)&&budget>0&&budget<=2147483647&&Number.isSafeInteger(pageSize)&&pageSize>=1&&pageSize<=256&&
  Number.isSafeInteger(chunkBytes)&&chunkBytes>=8192&&chunkBytes<=MAX_CHUNK,'BACKUP_BUDGET_INVALID');
 return {id,action,kind,keyId,sourceId,targetId,entry,sourceUrl,targetUrl,budget,pageSize,chunkBytes,key:Buffer.from(env.DATABASE_PLUGIN_BACKUP_KEY,'hex')};
}

async function main(){
 const plan=backupPlan(process.env);
 const settings={connectionTimeoutMillis:plan.budget,statement_timeout:plan.budget,query_timeout:plan.budget,idle_in_transaction_session_timeout:plan.budget};
 const source=plan.action==='create'?new Client({...settings,connectionString:plan.sourceUrl}):null;
 const target=new Client({...settings,connectionString:plan.targetUrl});
 try{
  await Promise.all([source?.connect(),target.connect()]);
  console.log(JSON.stringify(source?await runDatabaseBackup(source,target,plan):await verifyDatabaseBackup(target,plan)));
 }finally{await Promise.allSettled([source?.end(),target.end()]);}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 main().catch(error=>{console.error(JSON.stringify({status:'not_verified',error:error.safeCode||'BACKUP_FAILED_OR_OUTCOME_UNKNOWN'}));process.exitCode=1;});
}
