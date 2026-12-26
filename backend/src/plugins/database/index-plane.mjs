import {neon} from '@neondatabase/serverless';
import {bootstrapRegistry,endpointIdentity,expectedIdentity} from './registry.mjs';

const SQL=Object.freeze({
 mapping:'SELECT cluster_db_plugin.index_mapping($1::uuid,$2::text,$3::text) AS value',
 page:'SELECT cluster_db_plugin.index_page($1::uuid,$2::uuid,$3::text,$4::bigint,$5::uuid,$6::integer) AS value',
 apply:'SELECT cluster_db_plugin.index_apply($1::uuid,$2::uuid,$3::text,$4::uuid,$5::bigint,$6::text,$7::boolean) AS value'
});
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const version=v=>typeof v==='string'&&/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
const name=(v,len)=>typeof v==='string'&&v.length<=len&&/^[a-z][a-z0-9._-]*$/.test(v);
const kind=v=>v==='resource'||v==='state';
const fail=code=>Object.assign(new Error(code),{code});
export function neonIndexAdapter(connectionString,createClient=neon){
 const run=async(key,params,signal)=>{
  const rows=await createClient(connectionString).query(SQL[key],params,{fetchOptions:{signal}});
  if(rows?.length!==1||!Object.hasOwn(rows[0],'value'))throw fail('INDEX_PROVIDER_INVALID');
  return rows[0].value;
 };
 return Object.freeze({mapping:(p,s)=>run('mapping',p,s),page:(p,s)=>run('page',p,s),apply:(p,s)=>run('apply',p,s)});
}
// Private trusted service only. A tenant ID is obtained from the authenticated
// caller in the service layer; no direct browser endpoint or owner rebuild API.
// Neither lookup nor page results can authorize source reads or writes.
export function createIndexPlane(env,{adapter=neonIndexAdapter,authorize}={}){
 const entry=bootstrapRegistry(env).find(e=>e.id==='DB02');
 const instance=expectedIdentity(env,entry);
 const ready=env.DATABASE_PLUGIN_ENABLED!=='0'&&entry?.configuration==='configured'&&!!endpointIdentity(env.O2_DATABASE_URL)&&!!instance;
 async function run(key,params,signal,context,request){
  if(!ready)throw fail('DB_PLUGIN_INDEX_UNAVAILABLE');
  if(signal?.aborted)throw fail('DB_PLUGIN_DEADLINE');
  let authority;
  try{authority=await authorize(Object.freeze({operation:'index.'+key,...request}),context);}catch{throw fail('INDEX_DENIED');}
  if(!uuid(authority?.tenantId)||(request.tenantId!==null&&authority.tenantId.toLowerCase()!==request.tenantId.toLowerCase())||(key==='mapping'&&authority.mapping!==true))throw fail('INDEX_DENIED');
  if(signal?.aborted)throw fail('DB_PLUGIN_DEADLINE');
  try{
   const value=await adapter(env[entry.binding])[key]([instance,...params],signal);
   if(signal?.aborted)throw fail('DB_PLUGIN_DEADLINE');
   if((value===null&&key!=='mapping')||(value!==null&&value?.authoritative!==false))throw fail('INDEX_PROVIDER_INVALID');
   return value;
  }catch(err){
   if(err?.code==='P0001'&&typeof err.message==='string'&&/^INDEX_[A-Z_]+$/.test(err.message))throw fail(err.message);
   if(err?.code==='DB_PLUGIN_DEADLINE'||err?.code==='INDEX_PROVIDER_INVALID')throw err;
   throw fail('DB_PLUGIN_INDEX_UNAVAILABLE');
  }
 }
 return Object.freeze({
  mapping({namespace,shard=null,signal}={},context){
   if(!name(namespace,128)||(shard!==null&&(typeof shard!=='string'||shard.length<1||shard.length>256)))throw fail('INDEX_INPUT_INVALID');
   return run('mapping',[namespace,shard],signal,context,{tenantId:null,namespace,shard});
  },
  page({tenantId,kind:indexKind,cursor=null,limit=20,signal}={},context){
   if(!uuid(tenantId)||!kind(indexKind)||!Number.isInteger(limit)||limit<1||limit>100||
    (cursor!==null&&(!version(cursor?.generation)||!uuid(cursor?.after))))throw fail('INDEX_INPUT_INVALID');
   return run('page',[tenantId,indexKind,cursor?.generation??null,cursor?.after??null,limit],signal,context,{tenantId,kind:indexKind,generation:cursor?.generation??null,after:cursor?.after??null,limit});
  },
  apply({tenantId,kind:indexKind,id,sourceVersion,status,deleted=false,signal}={},context){
   if(!uuid(tenantId)||!kind(indexKind)||!uuid(id)||!version(sourceVersion)||!name(status,64)||typeof deleted!=='boolean')throw fail('INDEX_INPUT_INVALID');
   return run('apply',[tenantId,indexKind,id,sourceVersion,status,deleted],signal,context,{tenantId,kind:indexKind,id,sourceVersion,status,deleted});
  }
 });
}
