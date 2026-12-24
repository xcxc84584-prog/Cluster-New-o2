import {TRANSFER_POLICY as p} from '../core/ai-main-core.mjs';
import {resourceDomains,estimateStorageFree,capResource} from '../core/resource-policy-linker.mjs';
import {fail,chunkRange,digest,scan,encode,readMountedSnapshot} from './core.mjs';
import {staging} from './storage.mjs';
import {sha256} from './vendor/sha256.mjs';
export const MERGE_STAGE_BYTES=512*1024*1024;
const MERGE_STAGE_MS=24*3600000;
const valid=x=>/^[a-f0-9]{64}$/.test(x);
export async function transfer(action,args,{scope,file,verify,progress,markMutation,store=staging,strictMerge=false,mergeScope='OWNER_LOCAL'}){
 const opening=action==='open',id=opening?crypto.randomUUID():args.session;
 if(!/^[0-9a-f-]{36}$/.test(id))throw fail('INVALID_ARGUMENT');
 const area=await store(id,scope);
 try{
  await verify();
  const handle=await file(),get=()=>handle.getFile();
  const version=async()=>{
   let hash;
   await readMountedSnapshot({handle,resolve:file,verify,conflict:'STREAM_VERSION_CONFLICT',compare:async snapshot=>{hash=await scan(snapshot,{verify,progress})}});
   return hash;
  };
  let m;
  if(opening){
   const size=Number(args.size);
   if(!valid(args.sha256)||!valid(args['if-version'])||!Number.isSafeInteger(size)||size<0||size>(strictMerge?MERGE_STAGE_BYTES:p.stageBytes))throw fail('INVALID_ARGUMENT');
   const storageFreeBytes=await estimateStorageFree();
   const maxStage=strictMerge?capResource(null,MERGE_STAGE_BYTES,Number.isSafeInteger(storageFreeBytes)?{DEVICE_STORAGE:Math.max(0,storageFreeBytes-p.stagingReserveBytes)}:{}).effective:
    resourceDomains({artifactFileBytes:0,artifactRoomBytes:0},{storageFreeBytes}).transfer.stageBytes;
   if(size>maxStage)throw fail('STREAM_QUOTA_EXCEEDED');
   if(await version()!==args['if-version'])throw fail('STREAM_VERSION_CONFLICT');
   await area.start();
   m={schema:1,session:id,expiry:Date.now()+(strictMerge?MERGE_STAGE_MS:p.sessionMs),size,hash:args.sha256,base:args['if-version'],chunks:{},revision:0,bytes:0,state:'TRANSFERRING'};
   await area.save(m);
  }else m=await area.read();
  const count=Math.ceil(m.size/p.chunkBytes);
  const status=()=>({session:id,state:m.state,bytes:m.bytes,size:m.size,chunkBytes:p.chunkBytes,revision:m.revision,expiry:m.expiry,
   ...(strictMerge?{base:m.base,sha256:m.hash,mergeScope,stageLimit:MERGE_STAGE_BYTES,commitKey:m.key??null}:{}),
   missing:Array.from({length:count},(_,i)=>i).filter(i=>!m.chunks[i])});
  if(m.expiry<=Date.now()&&!(strictMerge&&m.state==='COMMITTING'))throw fail('STREAM_SESSION_EXPIRED');
  if(strictMerge&&action==='commit'&&(args['if-version']!==m.base||args.sha256!==m.hash))throw fail('COLLAB_MERGE_MANIFEST_MISMATCH');
  if(strictMerge&&action==='reconcile'){
   const observed=await version();
   if(m.state==='COMMITTING'&&observed===m.hash){
    m.state='COMMITTED';await area.save(m);await area.trimChunks(count);
   }
   return {...status(),observed,verified:observed===m.hash&&m.state==='COMMITTED',recoveryRequired:m.state==='COMMITTING'||m.state==='COMMITTED'&&observed!==m.hash};
  }
  if(['status','checkpoint','open'].includes(action))return status();
  if(m.state==='COMMITTING'){
   if(action!=='commit'||args['idempotency-key']!==m.key)throw fail('UNKNOWN_OUTCOME');
   try{if(await version()!==m.hash)throw fail('UNKNOWN_OUTCOME')}catch{throw fail('UNKNOWN_OUTCOME')}
   m.state='COMMITTED';await area.save(m);if(strictMerge)await area.trimChunks(count);
  }
  if(m.state==='COMMITTED'){
   if(action==='close'){await area.clear();return {state:'CLOSED'}}
   if(action==='commit'&&args['idempotency-key']===m.key){if(strictMerge&&await version()!==m.hash)throw fail('UNKNOWN_OUTCOME');return status();}
   throw fail('CONFLICT');
  }
  if(action==='cancel'||action==='close'){
   await area.clear();return {state:'CANCELLED'};
  }
  if(action==='pause'||action==='resume'){
   if(action==='resume'&&await version()!==m.base)throw fail('STREAM_VERSION_CONFLICT');
   m.state=action==='pause'?'PAUSED':'TRANSFERRING';await area.save(m);return status();
  }
  if(m.state!=='TRANSFERRING')throw fail('STREAM_PAUSED');
  if(action==='write'){
   const i=Number(args.index),{offset,length}=chunkRange(i,m.size);
   if(Number(args.offset)!==offset||args.data.length!==4*Math.ceil(length/3))throw fail('INVALID_RANGE');
   const b=Uint8Array.from(atob(args.data),c=>c.charCodeAt(0));
   if(b.length!==length||digest(b)!==args.sha256)throw fail('STREAM_CHUNK_HASH_MISMATCH');
   if(m.chunks[i]&&m.chunks[i]!==args.sha256)throw fail('CONFLICT');
   if(!m.chunks[i]){
    m.chunks[i]=args.sha256;m.revision++;m.bytes+=length;
    await verify();await area.save(m,i,b);
   }
   progress('TRANSFERRING',m.bytes,m.size);
   return {...status(),ack:'DURABLE',index:i};
  }
  if(action!=='commit'||!args['idempotency-key']||args['idempotency-key'].length>128)throw fail('INVALID_ARGUMENT');
  if(status().missing.length)throw fail('STREAM_MISSING_CHUNKS');
  if(await version()!==m.base)throw fail('STREAM_VERSION_CONFLICT');
  const writer=await handle.createWritable({keepExistingData:false,mode:'exclusive'});
  let done=false;
  try{
   const hash=sha256.create();
   for(let i=0;i<count;i++){
    await verify();const b=await area.chunk(i);
    if(digest(b)!==m.chunks[i])throw fail('STREAM_CHUNK_HASH_MISMATCH');
    hash.update(b);await writer.write(b);
    progress('REASSEMBLING',Math.min((i+1)*p.chunkBytes,m.size),m.size);
   }
   if(hash.hex()!==m.hash)throw fail('STREAM_HASH_MISMATCH');
   if(!await handle.isSameEntry(await file())||await version()!==m.base)throw fail('STREAM_VERSION_CONFLICT');
   m.state='COMMITTING';m.key=args['idempotency-key'];
   // Retain unresolved merge evidence for reconciliation; never silently retry
   // a possibly-published native operation. The scope remains account/mount/path bound.
   if(strictMerge)m.expiry=Date.now()+30*24*3600000;
   await area.save(m);
   try{if(await version()!==m.base)throw fail('STREAM_VERSION_CONFLICT')}catch(error){
    if(error.code==='STREAM_VERSION_CONFLICT'){m.state='TRANSFERRING';delete m.key;if(strictMerge)m.expiry=Date.now()+MERGE_STAGE_MS;await area.save(m)}
    throw error;
   }
   if(m.expiry<=Date.now())throw fail('STREAM_SESSION_EXPIRED');
   markMutation();
   try{
    progress('COMMITTING',m.size,m.size);await writer.close();done=true;
    if(await version()!==m.hash)throw fail('UNKNOWN_OUTCOME');
    m.state='COMMITTED';await area.save(m);if(strictMerge)await area.trimChunks(count);
   }catch{throw fail('UNKNOWN_OUTCOME')}
   return status();
  }finally{if(!done)await writer.abort().catch(()=>{})}
 }finally{area.close()}
}
export async function readRange(blob,args,verify,progress){
 const offset=Number(args.offset),length=Number(args.length);
 if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||length<1||length>p.chunkBytes||offset+length>blob.size)throw fail('INVALID_RANGE');
 const b=new Uint8Array(await blob.slice(offset,offset+length).arrayBuffer());
 await verify();progress('SLICING',b.length,length);
 return {offset,bytes:b.length,size:blob.size,sha256:digest(b),data:encode(b),encoding:'base64'};
}

// MCP create/delete use a separate encrypted intent namespace. The only
// native mutation is at the explicitly authorized commit boundary. The
// browser API cannot provide a filesystem-wide atomic transaction.
export async function transferCrud(action,args,{kind,scope,mergeScope='MCP_SESSION',observe,create,remove,verify,progress=()=>{},markMutation,store=staging}){
 if(!['CREATE','DELETE'].includes(kind)||typeof observe!=='function'||typeof verify!=='function'||typeof markMutation!=='function')throw fail('COLLAB_MERGE_INVALID');
 const opening=action==='open',id=opening?crypto.randomUUID():args.session;
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id||''))throw fail('INVALID_ARGUMENT');
 const area=await store(id,scope);
 try{
  await verify();let m;
  const version=async()=>(await observe()).version;
  if(opening){
   const size=kind==='CREATE'?Number(args.size):0,hash=kind==='CREATE'?args.sha256:null,base=kind==='DELETE'?args['if-version']:null;
   if(kind==='CREATE'?(!valid(hash)||!Number.isSafeInteger(size)||size<0||size>MERGE_STAGE_BYTES):!valid(base))throw fail('INVALID_ARGUMENT');
   const free=await estimateStorageFree(),cap=capResource(null,MERGE_STAGE_BYTES,Number.isSafeInteger(free)?{DEVICE_STORAGE:Math.max(0,free-p.stagingReserveBytes)}:{}).effective;
   if(size>cap)throw fail('STREAM_QUOTA_EXCEEDED');
   if(await version()!==base)throw fail('STREAM_VERSION_CONFLICT');
   await area.start();m={schema:1,kind,session:id,expiry:Date.now()+MERGE_STAGE_MS,size,hash,base,chunks:{},revision:0,bytes:0,state:'TRANSFERRING'};
   await verify();await area.save(m);
  }else m=await area.read();
  if(m.kind!==kind||m.session!==id)throw fail('STREAM_SESSION_NOT_FOUND');
  const count=Math.ceil(m.size/p.chunkBytes);
  const status=()=>({session:id,kind,state:m.state,bytes:m.bytes,size:m.size,base:m.base,sha256:m.hash,chunkBytes:p.chunkBytes,expiry:m.expiry,revision:m.revision,mergeScope,stageLimit:MERGE_STAGE_BYTES,commitKey:m.key??null,missing:Array.from({length:count},(_,i)=>i).filter(i=>!m.chunks[i])});
  if(m.expiry<=Date.now()&&m.state!=='COMMITTING')throw fail('STREAM_SESSION_EXPIRED');
  if(action==='commit'&&(kind==='CREATE'?args.sha256!==m.hash:args['if-version']!==m.base))throw fail('COLLAB_MERGE_MANIFEST_MISMATCH');
  const reconcile=async()=>{
   const observed=await version();
   if(m.state==='COMMITTING'&&observed===m.hash){m.state='COMMITTED';await verify();await area.save(m);await area.trimChunks(count)}
   return {...status(),observed,verified:m.state==='COMMITTED'&&observed===m.hash,recoveryRequired:m.state==='COMMITTING'||m.state==='COMMITTED'&&observed!==m.hash};
  };
  if(action==='reconcile')return reconcile();
  if(['open','status','checkpoint'].includes(action))return status();
  if(m.state==='COMMITTING'){
   if(action!=='commit'||args['idempotency-key']!==m.key)throw fail('UNKNOWN_OUTCOME');
   const r=await reconcile();if(!r.verified)throw fail('UNKNOWN_OUTCOME');return r;
  }
  if(m.state==='COMMITTED'){
   if(action==='close'){await verify();await area.clear();return {state:'CLOSED'}}
   if(action==='commit'&&args['idempotency-key']===m.key){if(await version()!==m.hash)throw fail('UNKNOWN_OUTCOME');return status()}
   throw fail('CONFLICT');
  }
  if(['cancel','close'].includes(action)){await verify();await area.clear();return {state:'CANCELLED'}}
  if(kind==='CREATE'&&['pause','resume'].includes(action)){
   if(action==='resume'&&await version()!==null)throw fail('STREAM_VERSION_CONFLICT');
   m.state=action==='pause'?'PAUSED':'TRANSFERRING';await verify();await area.save(m);return status();
  }
  if(m.state!=='TRANSFERRING')throw fail('STREAM_PAUSED');
  if(kind==='CREATE'&&action==='write'){
   const i=Number(args.index),{offset,length}=chunkRange(i,m.size);
   if(Number(args.offset)!==offset||args.data.length!==4*Math.ceil(length/3))throw fail('INVALID_RANGE');
   const b=Uint8Array.from(atob(args.data),c=>c.charCodeAt(0));
   if(b.length!==length||digest(b)!==args.sha256)throw fail('STREAM_CHUNK_HASH_MISMATCH');
   if(m.chunks[i]&&m.chunks[i]!==args.sha256)throw fail('CONFLICT');
   if(!m.chunks[i]){m.chunks[i]=args.sha256;m.revision++;m.bytes+=length;await verify();await area.save(m,i,b)}
   return {...status(),ack:'DURABLE',index:i};
  }
  if(action!=='commit'||!args['idempotency-key']||args['idempotency-key'].length>128)throw fail('INVALID_ARGUMENT');
  if(status().missing.length)throw fail('STREAM_MISSING_CHUNKS');
  // Integrity is verified before any native reservation or mutation.
  if(kind==='CREATE'){
   const h=sha256.create();
   for(let i=0;i<count;i++){await verify();const b=await area.chunk(i);if(digest(b)!==m.chunks[i])throw fail('STREAM_CHUNK_HASH_MISMATCH');h.update(b)}
   if(h.hex()!==m.hash)throw fail('STREAM_HASH_MISMATCH');
  }
  const prior=await observe();if(prior.version!==m.base)throw fail('STREAM_VERSION_CONFLICT');
  m.state='COMMITTING';m.key=args['idempotency-key'];m.expiry=Date.now()+30*24*3600000;
  await verify();await area.save(m);
  // Do not automatically replay from COMMITTING; an uncertain native create
  // may leave an empty file, and an uncertain delete may already be complete.
  try{
   await verify();
   if(kind==='CREATE'){
    if(typeof create!=='function')throw fail('COLLAB_MERGE_PORT_REQUIRED');
    async function* parts(){for(let i=0;i<count;i++){await verify();const b=await area.chunk(i);if(digest(b)!==m.chunks[i])throw fail('STREAM_CHUNK_HASH_MISMATCH');yield b}}
    await create({parts:parts(),size:m.size,hash:m.hash,verify,markMutation,progress});
   }else{
    if(typeof remove!=='function')throw fail('COLLAB_MERGE_PORT_REQUIRED');
    await remove({prior,base:m.base,verify,markMutation});
   }
   if(await version()!==m.hash)throw fail('UNKNOWN_OUTCOME');
   m.state='COMMITTED';await area.save(m);await area.trimChunks(count);return status();
  }catch{throw fail('UNKNOWN_OUTCOME')}
 }finally{area.close()}
}
