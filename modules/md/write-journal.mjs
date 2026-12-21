// Browser-local journal for an explicitly retried, already-authorized MD operation.
import {TRANSFER_POLICY as policy} from '../core/ai-main-core.mjs';
import {resourceDomains,estimateStorageFree} from '../core/resource-policy-linker.mjs';
import {digest,fail,scan} from '../stream/core.mjs';
import {sha256} from '../stream/vendor/sha256.mjs';
import {staging} from '../stream/storage.mjs';

export async function resumeMarkdownWrite({scope,base,descriptor,current,verifyMountedVersion,prepare,writer,verify,progress,markMutation,
 store=staging,locks=globalThis.navigator?.locks}){
 if(!locks?.request)throw fail('NOT_SUPPORTED');
 const id='md-'+digest(JSON.stringify([scope,base,descriptor]));
 return locks.request('cluster-o2:'+id,{ifAvailable:true},async lock=>{
  if(!lock)throw fail('COMMAND_BUSY');
  await verify();
  const area=await store(id,scope);
  try{
   const enforce=async m=>{await verify();if(m.expiry<=Date.now())throw fail('STREAM_SESSION_EXPIRED');};
   let m=await area.exists()?await area.read():null;
   if(m&&m.expiry<=Date.now()){
    if(m.state==='COMMITTING'||m.state==='COMMITTED')throw fail('UNKNOWN_OUTCOME');
    await area.clear();m=null;
   }
   const confirmVersion=verifyMountedVersion??(async expected=>{
    if(await scan(await current(),{verify})!==expected)throw fail('STREAM_VERSION_CONFLICT');
   });
   const receipt=(replayed=false)=>({bytes:m.resultBytes,totalBytes:m.size,written:true,mode:'STREAM',replayed});
   if(m?.state==='COMMITTING'||m?.state==='COMMITTED'){
    try{await confirmVersion(m.target)}catch{throw fail('UNKNOWN_OUTCOME')}
    await enforce(m);
    if(m.state!=='COMMITTED'){m.state='COMMITTED';await area.save(m);}
    try{await area.trimChunks?.(m.chunks.length);}catch{/* TTL cleanup remains in place */}
    return receipt(true);
   }
   const live=await current();
   if(await scan(live,{verify,progress})!==base)throw fail('STREAM_VERSION_CONFLICT');
   const {blob,resultBytes}=await prepare(live);
   if(blob.size>policy.stageBytes)throw fail('STREAM_SIZE_LIMIT');
   if(!m){
    const {transfer}=resourceDomains({artifactFileBytes:0,artifactRoomBytes:0},{storageFreeBytes:await estimateStorageFree()});
    if(blob.size>transfer.stageBytes)throw fail('STREAM_QUOTA_EXCEEDED');
    await area.start();
    m={schema:1,state:'STAGING',expiry:Date.now()+policy.sessionMs,size:blob.size,resultBytes,chunks:[]};
    await area.save(m);
   }
   if(m.state!=='STAGING'||m.schema!==1||m.size!==blob.size||m.resultBytes!==resultBytes||
      !Array.isArray(m.chunks)||m.chunks.length>Math.ceil(m.size/policy.chunkBytes))throw fail('STREAM_CHECKPOINT_INVALID');
   if(m.chunks.length)progress('TRANSFERRING',Math.min(m.size,m.chunks.length*policy.chunkBytes),m.size);
   for(let i=m.chunks.length,offset=i*policy.chunkBytes;offset<m.size;i++,offset+=policy.chunkBytes){
    await enforce(m);
    const block=new Uint8Array(await blob.slice(offset,offset+policy.chunkBytes).arrayBuffer());
    m.chunks.push(digest(block));await area.save(m,i,block);
    progress('TRANSFERRING',offset+block.length,m.size);
   }
   await enforce(m);
   const target=await writer();
   let closing=false;
   try{
    const checksum=sha256.create(),decode=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
    let done=0;
    for(let i=0;i<m.chunks.length;i++){
     await enforce(m);
     const block=await area.chunk(i);
     if(block.length!==Math.min(policy.chunkBytes,m.size-done)||digest(block)!==m.chunks[i])throw fail('STREAM_CHUNK_HASH_MISMATCH');
     let text;try{text=decode.decode(block,{stream:true});}catch{throw fail('UNSUPPORTED_ENCODING');}
     if(text.includes('\0'))throw fail('ARTIFACT_INVALID_MARKDOWN');
     checksum.update(block);await target.write(block);done+=block.length;progress('REASSEMBLING',done,m.size);
    }
    try{decode.decode();}catch{throw fail('UNSUPPORTED_ENCODING');}
    if(done!==m.size)throw fail('STREAM_MISSING_CHUNKS');
    await enforce(m);
    m.state='COMMITTING';m.target=checksum.hex();await area.save(m);
    // Negative, verified pre-close checks can leave staged bytes reusable.
    // Permission errors and ambiguous close results remain fail closed.
    try{
     await confirmVersion(base);
    }catch(error){
     if(error.code==='STREAM_VERSION_CONFLICT'||error.code==='CONFLICT'){
      m.state='STAGING';delete m.target;await area.save(m);
     }
     throw error;
    }
    await enforce(m);progress('COMMITTING',done,m.size);markMutation();
    closing=true;await target.close();
    await confirmVersion(m.target);
    m.state='COMMITTED';await area.save(m);
    try{await area.trimChunks?.(m.chunks.length);}catch{/* TTL cleanup remains in place */}
    return receipt();
   }catch(e){
    if(!closing)try{await target.abort();}catch{}
    if(closing)throw fail('UNKNOWN_OUTCOME');
    throw e;
   }
  }finally{area.close();}
 });
}
