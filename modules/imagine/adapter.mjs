// S2-S3 (PRD-06..PRD-15): Imagine Engine, Provider Adapter, Chat Attachment &
// Viewer Adapter, Thumbnail Cache, and Binary Image Artifact Lifecycle Adapter.
import {IMAGINE_WEB_POLICY,TRANSFER_POLICY} from '../core/ai-main-core.mjs';
import {buildChangeRecord,verifyCasGuards} from '../artifact/lifecycle.mjs';
import {createLocatedError} from '../artifact/text-security.mjs';
import {verifyLeaseFence,buildBoundedRuntimeSnapshot} from '../artifact/text-collab.mjs';
import {route,digest} from '../stream/core.mjs';
import {validateImageBytes} from './image-validator.mjs';
import {createImageProcessor} from './image-processor.mjs';

function bytesToBase64(bytes){
 let raw='';
 for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
 return btoa(raw);
}

/**
 * PRD-09 / PRD-13 / PRD-14: Convert an Imagine result into a Chat attachment
 * directly consumable by `modules/chat/image-viewer.mjs` & `attachment-cards.mjs`.
 */
export function toChatImageAttachment({id,name,bytes,meta,sourceRef=null,taskId=null,artifactId=null,version=1}){
 const checked=meta||validateImageBytes(bytes);
 const safeName=name||`imagine-${(id||checked.sha256.slice(0,12))}.${checked.format==='jpeg'?'jpg':checked.format}`;
 return Object.freeze({
  _file:id||`img_${checked.sha256.slice(0,24)}`,
  name:safeName,
  type:checked.mime,
  size:checked.size,
  width:checked.width,
  height:checked.height,
  sha256:checked.sha256,
  ...(artifactId?{artifactId,artifactVersion:version,artifactHash:checked.sha256}:{}),
  ...(sourceRef?{sourceRef}:{}),
  ...(taskId?{taskId}:{}),
  _viewable:true,
  data:`data:${checked.mime};base64,${bytesToBase64(bytes)}`,
 });
}

/**
 * PRD-10: Versioned thumbnail/image cache keyed by SHA-256 hash so deleted or
 * superseded images never leave stale readable thumbnails behind.
 */
export function createImageRefStore({maxEntries=64}={}){
 const blobs=new Map(); // refId -> { refId, sha256, mime, width, height, size, name, bytes, artifactId, version }
 const thumbs=new Map(); // sha256 -> thumbnailBytes
 const byTask=new Map(); // taskId -> Set<refId>

 return Object.freeze({
  put({bytes,name=null,sourceRef=null,taskId=null,artifactId=null,version=1}){
   const meta=validateImageBytes(bytes);
   const refId=`img_${crypto.randomUUID().replaceAll('-','')}`;
   const entry=Object.freeze({
    ref_id:refId,
    name:name||`${refId}.${meta.format==='jpeg'?'jpg':meta.format}`,
    mime:meta.mime,
    format:meta.format,
    width:meta.width,
    height:meta.height,
    size:meta.size,
    sha256:meta.sha256,
    source_ref:sourceRef,
    task_id:taskId,
    artifact_id:artifactId,
    version,
    bytes:bytes.slice(),
   });
   blobs.set(refId,entry);
   if(taskId){
    if(!byTask.has(taskId))byTask.set(taskId,new Set());
    byTask.get(taskId).add(refId);
   }
   while(blobs.size>maxEntries){
    const oldest=blobs.keys().next().value;
    this.delete(oldest);
   }
   return entry;
  },
  get(refId){
   return blobs.get(refId)||null;
  },
  getBytes(refId){
   const e=blobs.get(refId);
   return e?e.bytes.slice():null;
  },
  setThumbnail(sha,thumbBytes){
   thumbs.set(sha,thumbBytes.slice());
  },
  getThumbnail(sha){
   const t=thumbs.get(sha);
   return t?t.slice():null;
  },
  listForTask(taskId){
   const ids=byTask.get(taskId);
   return ids?Object.freeze([...ids].map(id=>blobs.get(id)).filter(Boolean)):Object.freeze([]);
  },
  delete(refId){
   const entry=blobs.get(refId);
   if(!entry)return false;
   blobs.delete(refId);
   if(entry.task_id&&byTask.has(entry.task_id))byTask.get(entry.task_id).delete(refId);
   // Remove thumbnail if no other entry shares the same sha256.
   const stillReferenced=[...blobs.values()].some(e=>e.sha256===entry.sha256);
   if(!stillReferenced)thumbs.delete(entry.sha256);
   return true;
  },
  clearTask(taskId){
   const ids=[...(byTask.get(taskId)||[])];
   for(const id of ids)this.delete(id);
   byTask.delete(taskId);
  },
  size:()=>blobs.size,
  thumbnailCount:()=>thumbs.size,
 });
}

/**
 * PRD-15: Binary Image Artifact Lifecycle Adapter (never embeds binary images inside Text Artifacts).
 * Stores binary Blob once by reference and uses CAS + changeLog from Artifact Lifecycle Core.
 */
export function createImageArtifactStore({refStore=createImageRefStore(),now=Date.now}={}){
 const docs=new Map();
 return Object.freeze({
  create({name,bytes,actorId='system'}){
   const stored=refStore.put({bytes,name});
   const id='art_'+crypto.randomUUID().replaceAll('-','');
   const doc={
    id,
    kind:'image',
    name:stored.name,
    mimeType:stored.mime,
    state:'DRAFT',
    revision:0,
    draftRef:stored.ref_id,
    draftSize:stored.size,
    draftSha:stored.sha256,
    width:stored.width,
    height:stored.height,
    commit:null,
    commitSeq:0,
    changeLog:[],
    updated:now(),
    owner:actorId,
   };
   docs.set(id,doc);
   return structuredClone(doc);
  },
  update({id,bytes,ifRevision,ifVersion,actorId='system'}){
   const doc=docs.get(id);
   if(!doc)throw createLocatedError('ARTIFACT_NOT_FOUND','modules/imagine/adapter.mjs:imageArtifact.update',`Image artifact ${id} not found`);
   verifyCasGuards(doc,{'if-revision':ifRevision,'if-version':ifVersion});
   const stored=refStore.put({bytes,name:doc.name,sourceRef:doc.draftRef});
   const next={
    ...doc,
    revision:doc.revision+1,
    state:'DRAFT',
    draftRef:stored.ref_id,
    draftSize:stored.size,
    draftSha:stored.sha256,
    width:stored.width,
    height:stored.height,
    updated:now(),
    owner:actorId,
   };
   docs.set(id,next);
   return structuredClone(next);
  },
  commit({id,ifRevision,actorId='system'}){
   const doc=docs.get(id);
   if(!doc)throw createLocatedError('ARTIFACT_NOT_FOUND','modules/imagine/adapter.mjs:imageArtifact.commit',`Image artifact ${id} not found`);
   verifyCasGuards(doc,{'if-revision':ifRevision});
   const prev=doc.commit;
   const nextVer=(prev?.version??0)+1;
   const nextSeq=(doc.commitSeq??0)+1;
   const commit={version:nextVer,ref_id:doc.draftRef,size:doc.draftSize,sha256:doc.draftSha,mimeType:doc.mimeType,width:doc.width,height:doc.height};
   const change=buildChangeRecord({actorId,prevVersion:prev?.version??null,nextVersion:nextVer,commitSeq:nextSeq,operation:'COMMIT',changeRef:`rev:${doc.revision}`,digest:doc.draftSha,now});
   const next={...doc,state:'READY',commit,commitSeq:nextSeq,changeLog:[...doc.changeLog,change],updated:now()};
   docs.set(id,next);
   return structuredClone(next);
  },
  exportAttachment({id}){
   const doc=docs.get(id);
   if(!doc)throw createLocatedError('ARTIFACT_NOT_FOUND','modules/imagine/adapter.mjs:imageArtifact.export',`Image artifact ${id} not found`);
   if(!doc.commit||doc.commit.sha256!==doc.draftSha)throw createLocatedError('ARTIFACT_COMMIT_REQUIRED','modules/imagine/adapter.mjs:imageArtifact.export','Commit image artifact before exporting');
   const bytes=refStore.getBytes(doc.commit.ref_id);
   if(!bytes)throw createLocatedError('IMAGINE_BLOB_MISSING','modules/imagine/adapter.mjs:imageArtifact.export','Referenced image blob missing');
   return toChatImageAttachment({id:doc.commit.ref_id,name:doc.name,bytes,artifactId:doc.id,version:doc.commit.version});
  },
  get:id=>docs.has(id)?structuredClone(docs.get(id)):null,
 });
}

/**
 * S2-S3 Imagine Gateway Handler.
 */
export function createImagineHandler({
 provider=null,
 processor=createImageProcessor(),
 refStore=createImageRefStore(),
 resolveSource=null,
}={}){
 async function loadSourceBytes(sourceRef,context){
  const local=refStore.getBytes(sourceRef);
  if(local)return {bytes:local,sourceRef};
  if(typeof resolveSource==='function'){
   const resolved=await resolveSource(sourceRef,context);
   if(resolved instanceof Uint8Array)return {bytes:resolved,sourceRef};
   if(resolved?.bytes instanceof Uint8Array)return {bytes:resolved.bytes,sourceRef};
  }
  throw createLocatedError('IMAGINE_SOURCE_NOT_FOUND','modules/imagine/adapter.mjs:loadSourceBytes',`Image source not found or unauthorized: ${sourceRef}`);
 }

 return async function handleImagine({spec,params,payload,context,signal,onProgress}){
  const action=spec.action;
  onProgress({phase:'VALIDATING_INPUT',state:'running'});
  if(signal?.aborted)throw createLocatedError('PLUGIN_CANCELLED','modules/imagine/adapter.mjs:handleImagine','Cancelled');

  if(action==='inspect'||action==='convert'||action==='resize'||action==='crop'){
   const {bytes}=await loadSourceBytes(params['source-ref'],context);
   onProgress({phase:'PROCESSING_IMAGE',state:'running'});
   if(action==='inspect'){
    const meta=processor.inspect(bytes);
    return {phase:'DONE',status:'SUCCESS',result_ref:params['source-ref'],summary:meta,usage:{local_ops:1,provider_calls:0}};
   }
   const out=await processor.transform({bytes,op:action,params,signal});
   const saved=refStore.put({bytes:out.bytes,sourceRef:params['source-ref'],taskId:context.taskId});
   return {
    phase:'DONE',
    status:'SUCCESS',
    result_ref:saved.ref_id,
    summary:{ref_id:saved.ref_id,name:saved.name,mime:saved.mime,width:saved.width,height:saved.height,size:saved.size,sha256:saved.sha256,source_ref:params['source-ref']},
    usage:{local_ops:1,provider_calls:0},
   };
  }

  if(action==='analyze'){
   const {bytes}=await loadSourceBytes(params['source-ref'],context);
   const meta=validateImageBytes(bytes);
   if(!provider||typeof provider.analyze!=='function'){
    throw createLocatedError('IMAGINE_PROVIDER_UNAVAILABLE','modules/imagine/adapter.mjs:handleImagine','Vision provider is not configured');
   }
   onProgress({phase:'ANALYZING',state:'running'});
   const analysis=await provider.analyze({bytes,meta,prompt:params.prompt||'Describe this image.',provider:params.provider,model:params.model,signal});
   return {
    phase:'DONE',
    status:'SUCCESS',
    result_ref:params['source-ref'],
    summary:{kind:'vision_analysis',source_ref:params['source-ref'],text:String(analysis?.text||'').slice(0,IMAGINE_WEB_POLICY.maxToolRefSummaryChars)},
    usage:{local_ops:1,provider_calls:1,tokens:analysis?.usage?.tokens??null},
   };
  }

  if(action==='generate'||action==='edit'){
   if(!provider||typeof provider[action]!=='function'){
    throw createLocatedError('IMAGINE_PROVIDER_UNAVAILABLE','modules/imagine/adapter.mjs:handleImagine',`Imagine provider does not support ${action}`);
   }
   const count=Math.min(IMAGINE_WEB_POLICY.maxImagesPerTask,Math.max(1,Number(params.count||1)));
   let sourceBytes=null,sourceMeta=null;
   if(action==='edit'){
    const loaded=await loadSourceBytes(params['source-ref'],context);
    sourceBytes=loaded.bytes;
    sourceMeta=validateImageBytes(sourceBytes);
   }
   onProgress({phase:'PREPARING_PROVIDER',state:'running'});
   onProgress({phase:action==='generate'?'GENERATING':'EDITING',state:'running',done:0,total:count,unit:'image'});
   const raw=await provider[action]({
    prompt:params.prompt,
    sourceBytes,
    sourceMeta,
    mask:payload?.mask??null,
    provider:params.provider,
    model:params.model,
    size:params.size,
    format:params.format,
    count,
    seed:params.seed!==undefined?Number(params.seed):undefined,
    signal,
   });
   const items=Array.isArray(raw?.images)?raw.images:[];
   if(!items.length){
    throw createLocatedError('IMAGINE_EMPTY_RESULT','modules/imagine/adapter.mjs:handleImagine','Provider returned no images');
   }
   onProgress({phase:'SAVING_REFERENCE',state:'running',done:items.length,total:items.length,unit:'image'});
   const refs=[];
   for(const item of items.slice(0,IMAGINE_WEB_POLICY.maxImagesPerTask)){
    const imgBytes=item.bytes instanceof Uint8Array?item.bytes:null;
    if(!imgBytes)throw createLocatedError('IMAGINE_INVALID_PROVIDER_OUTPUT','modules/imagine/adapter.mjs:handleImagine','Provider output must supply binary bytes');
    const saved=refStore.put({bytes:imgBytes,name:item.name||null,sourceRef:action==='edit'?params['source-ref']:null,taskId:context.taskId});
    refs.push(Object.freeze({ref_id:saved.ref_id,name:saved.name,mime:saved.mime,width:saved.width,height:saved.height,size:saved.size,sha256:saved.sha256,source_ref:saved.source_ref}));
   }
   return {
    phase:'DONE',
    status:'SUCCESS',
    result_ref:refs[0].ref_id,
    summary:{kind:'image_result',count:refs.length,images:refs},
    usage:{local_ops:refs.length,provider_calls:1,tokens:raw?.usage?.tokens??null,images:refs.length},
   };
  }

  throw createLocatedError('PLUGIN_UNSUPPORTED_CAPABILITY','modules/imagine/adapter.mjs:handleImagine',`Unsupported imagine action: ${action}`);
 };
}

/**
 * PRD-31: Stage validated image bytes into Stream-compatible chunks with
 * per-chunk SHA-256 and full-image SHA-256 verification.
 */
export async function stageImageStreamChunks(bytes,{chunkBytes=TRANSFER_POLICY.chunkBytes,verify=async()=>{},onProgress=()=>{}}={}){
 const meta=validateImageBytes(bytes);
 if(!Number.isSafeInteger(chunkBytes)||chunkBytes<=0){
  throw createLocatedError('IMAGINE_INVALID_CHUNK_SIZE','modules/imagine/adapter.mjs:stageImageStreamChunks','chunkBytes must be a positive safe integer');
 }
 const chunks=[];
 let offset=0,index=0;
 while(offset<bytes.byteLength){
  await verify();
  const slice=bytes.subarray(offset,Math.min(bytes.byteLength,offset+chunkBytes));
  const chunkSha=digest(slice);
  chunks.push(Object.freeze({index,offset,length:slice.byteLength,sha256:chunkSha}));
  offset+=slice.byteLength;
  index++;
  try{onProgress({phase:'SLICING',done:offset,total:bytes.byteLength,unit:'B'});}catch{}
 }
 await verify();
 return Object.freeze({
  mode:route({size:bytes.byteLength}),
  total_bytes:bytes.byteLength,
  sha256:meta.sha256,
  mime:meta.mime,
  width:meta.width,
  height:meta.height,
  chunks:Object.freeze(chunks),
 });
}

/**
 * PRD-33: Build a fenced, reference-only Collab runtime handoff snapshot for
 * Imagine/Web tasks. Rejects stale leases and embedded raw binary/HTML payloads.
 */
export function createCollabPluginHandoff({taskId,plugin,action,resultRef=null,summary=null,lease,currentFence=0,now=Date.now()}={}){
 verifyLeaseFence({lease,currentFence,now});
 if(summary&&typeof summary==='object'){
  for(const forbidden of ['text','content','chunks','blob','bytes','data']){
   if(Object.hasOwn(summary,forbidden)&&summary[forbidden]!==undefined){
    throw createLocatedError('COLLAB_SNAPSHOT_FORBIDDEN_PAYLOAD','modules/imagine/adapter.mjs:createCollabPluginHandoff',`Embedded payload field "${forbidden}" is forbidden in Collab handoff`);
   }
  }
 }
 const base={
  task_id:taskId,
  plugin,
  action,
  result_ref:resultRef,
  agent_id:lease.agentId,
  fence:lease.fence,
  summary:summary?{...summary}:null,
  handed_off_at:new Date(now).toISOString(),
 };
 return buildBoundedRuntimeSnapshot(base);
}

