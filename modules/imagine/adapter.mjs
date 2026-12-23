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
export function createImageRefStore({maxEntries=64,maxThumbnailBytes=8*1024*1024}={}){
 const blobs=new Map(); // refId -> entry
 const thumbs=new Map(); // `${sha256}:${paramsKey}` -> { sha256, bytes, size }
 const byTask=new Map(); // taskId -> Set<refId>
 let authoritativeBytes=0;
 let thumbnailBytes=0;
 let cacheHits=0,cacheMisses=0,evictions=0;

 function thumbKey(sha,paramsKey='default'){
  return `${sha}:${String(paramsKey||'default')}`;
 }

 function evictThumbsToBudget(){
  while(thumbnailBytes>maxThumbnailBytes&&thumbs.size>0){
   const oldestKey=thumbs.keys().next().value;
   const old=thumbs.get(oldestKey);
   thumbs.delete(oldestKey);
   thumbnailBytes=Math.max(0,thumbnailBytes-(old?.size||0));
   evictions++;
  }
 }

 return Object.freeze({
  put({bytes,name=null,sourceRef=null,taskId=null,artifactId=null,version=1}){
   const meta=validateImageBytes(bytes);
   const refId=`img_${crypto.randomUUID().replaceAll('-','')}`;
   const copied=bytes.slice();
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
    bytes:copied,
   });
   blobs.set(refId,entry);
   authoritativeBytes+=copied.byteLength;
   if(taskId){
    if(!byTask.has(taskId))byTask.set(taskId,new Set());
    byTask.get(taskId).add(refId);
   }
   while(blobs.size>maxEntries){
    const oldest=blobs.keys().next().value;
    this.delete(oldest);
    evictions++;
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
  setThumbnail(sha,thumbBytes,paramsKey='default'){
   if(!(thumbBytes instanceof Uint8Array)){
    throw createLocatedError('IMAGINE_INVALID_THUMBNAIL','modules/imagine/adapter.mjs:setThumbnail','Thumbnail must be a Uint8Array');
   }
   const key=thumbKey(sha,paramsKey);
   if(thumbs.has(key)){
    const prev=thumbs.get(key);
    thumbnailBytes=Math.max(0,thumbnailBytes-prev.size);
    thumbs.delete(key);
   }
   const copied=thumbBytes.slice();
   thumbs.set(key,{sha256:sha,paramsKey:String(paramsKey||'default'),bytes:copied,size:copied.byteLength});
   thumbnailBytes+=copied.byteLength;
   evictThumbsToBudget();
  },
  getThumbnail(sha,paramsKey='default'){
   const key=thumbKey(sha,paramsKey);
   const t=thumbs.get(key);
   if(!t){
    cacheMisses++;
    return null;
   }
   // Refresh LRU recency
   thumbs.delete(key);
   thumbs.set(key,t);
   cacheHits++;
   return t.bytes.slice();
  },
  listForTask(taskId){
   const ids=byTask.get(taskId);
   return ids?Object.freeze([...ids].map(id=>blobs.get(id)).filter(Boolean)):Object.freeze([]);
  },
  delete(refId){
   const entry=blobs.get(refId);
   if(!entry)return false;
   blobs.delete(refId);
   authoritativeBytes=Math.max(0,authoritativeBytes-entry.bytes.byteLength);
   if(entry.task_id&&byTask.has(entry.task_id))byTask.get(entry.task_id).delete(refId);
   // Remove all derived thumbnails for sha256 if no remaining entry references it.
   const stillReferenced=[...blobs.values()].some(e=>e.sha256===entry.sha256);
   if(!stillReferenced){
    for(const [k,t] of [...thumbs.entries()]){
     if(t.sha256===entry.sha256){
      thumbs.delete(k);
      thumbnailBytes=Math.max(0,thumbnailBytes-t.size);
     }
    }
   }
   return true;
  },
  clearTask(taskId){
   const ids=[...(byTask.get(taskId)||[])];
   for(const id of ids)this.delete(id);
   byTask.delete(taskId);
  },
  size:()=>blobs.size,
  thumbnailCount:()=>thumbs.size,
  getStats:()=>Object.freeze({
   entries:blobs.size,
   thumbnail_entries:thumbs.size,
   authoritative_bytes:authoritativeBytes,
   thumbnail_bytes:thumbnailBytes,
   max_thumbnail_bytes:maxThumbnailBytes,
   cache_hits:cacheHits,
   cache_misses:cacheMisses,
   evictions,
  }),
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

/**
 * PRD-06: Controlled remote Imagine Provider Adapter (generate / edit / analyze).
 * Keeps API keys strictly inside the executing backend/trusted host, validates
 * returned binary image headers, enforces abort/timeout, reports split timing
 * (`provider_ms`, `validate_ms`, `storage_ms`), and fails explicitly with
 * `IMAGINE_PROVIDER_UNAVAILABLE` when unconfigured.
 */
function base64ToBytes(b64){
 const clean=String(b64||'').replace(/^data:[^;]+;base64,/i,'').trim();
 if(!clean)return new Uint8Array(0);
 const bin=atob(clean);
 const out=new Uint8Array(bin.length);
 for(let i=0;i<bin.length;i++)out[i]=bin.charCodeAt(i);
 return out;
}

export function createRemoteImagineProvider({
 endpoint=null,
 apiKey=null,
 model='default',
 fetcher=globalThis.fetch,
 timeoutMs=IMAGINE_WEB_POLICY.providerTimeoutMs??30000,
 now=()=>performance.now(),
}={}){
 function ensureConfigured(){
  if(!endpoint||!apiKey||typeof fetcher!=='function'){
   throw createLocatedError(
    'IMAGINE_PROVIDER_UNAVAILABLE',
    'modules/imagine/adapter.mjs:createRemoteImagineProvider',
    'Remote Imagine provider requires endpoint, apiKey, and fetcher'
   );
  }
 }

 async function callJson(path,body,signal){
  ensureConfigured();
  const timeoutCtrl=new AbortController();
  const timerId=setTimeout(()=>timeoutCtrl.abort(),timeoutMs);
  const combined=signal?AbortSignal.any([signal,timeoutCtrl.signal]):timeoutCtrl.signal;
  const started=now();
  let res;
  try{
   res=await fetcher(`${String(endpoint).replace(/\/+$/,'')}${path}`,{
    method:'POST',
    headers:{'Content-Type':'application/json',Authorization:`Bearer ${apiKey}`},
    body:JSON.stringify(body),
    signal:combined,
   });
  }catch(err){
   if(signal?.aborted)throw createLocatedError('PLUGIN_CANCELLED','modules/imagine/adapter.mjs:createRemoteImagineProvider','Provider call cancelled');
   if(timeoutCtrl.signal.aborted)throw createLocatedError('IMAGINE_PROVIDER_TIMEOUT','modules/imagine/adapter.mjs:createRemoteImagineProvider',`Provider timed out after ${timeoutMs} ms`);
   throw createLocatedError('IMAGINE_PROVIDER_ERROR','modules/imagine/adapter.mjs:createRemoteImagineProvider',err?.message||'Provider request failed');
  }finally{
   clearTimeout(timerId);
  }
  const provider_ms=Math.max(0,Math.round((now()-started)*1000)/1000);
  if(!res.ok){
   const errCode=res.status===401||res.status===403?'IMAGINE_AUTH_FAILED':res.status===429?'IMAGINE_RATE_LIMITED':`IMAGINE_HTTP_${res.status}`;
   throw createLocatedError(errCode,'modules/imagine/adapter.mjs:createRemoteImagineProvider',`Provider returned HTTP ${res.status}`);
  }
  const data=await res.json();
  return {data,provider_ms};
 }

 async function decodeAndValidateImages(rawItems,provider_ms){
  const vStart=now();
  const images=[];
  for(const item of (Array.isArray(rawItems)?rawItems:[]).slice(0,IMAGINE_WEB_POLICY.maxImagesPerTask)){
   let bytes=null;
   if(item?.bytes instanceof Uint8Array){
    bytes=item.bytes;
   }else if(typeof item?.b64_json==='string'){
    bytes=base64ToBytes(item.b64_json);
   }else{
    throw createLocatedError('IMAGINE_INVALID_PROVIDER_OUTPUT','modules/imagine/adapter.mjs:createRemoteImagineProvider','Provider image item must contain bytes or b64_json');
   }
   const meta=validateImageBytes(bytes);
   images.push(Object.freeze({bytes,meta,name:item?.name||null}));
  }
  const validate_ms=Math.max(0,Math.round((now()-vStart)*1000)/1000);
  if(!images.length){
   throw createLocatedError('IMAGINE_EMPTY_RESULT','modules/imagine/adapter.mjs:createRemoteImagineProvider','Provider returned no valid images');
  }
  return {images,timing:{provider_ms,validate_ms,storage_ms:0}};
 }

 return Object.freeze({
  configured:Boolean(endpoint&&apiKey),
  async generate({prompt,model:reqModel,size,format,count=1,seed,signal}={}){
   const {data,provider_ms}=await callJson('/images/generations',{
    model:reqModel||model,
    prompt,
    size,
    output_format:format,
    n:count,
    ...(seed!==undefined?{seed}:{}),
   },signal);
   const decoded=await decodeAndValidateImages(data?.data||data?.images,provider_ms);
   return {images:decoded.images,usage:data?.usage??null,timing:decoded.timing};
  },
  async edit({prompt,sourceBytes,sourceMeta,mask=null,model:reqModel,size,format,count=1,signal}={}){
   const {data,provider_ms}=await callJson('/images/edits',{
    model:reqModel||model,
    prompt,
    size,
    output_format:format,
    n:count,
    image_sha256:sourceMeta?.sha256??null,
    image_b64:sourceBytes?bytesToBase64(sourceBytes):null,
    ...(mask?{mask}:{}),
   },signal);
   const decoded=await decodeAndValidateImages(data?.data||data?.images,provider_ms);
   return {images:decoded.images,usage:data?.usage??null,timing:decoded.timing};
  },
  async analyze({bytes,meta,prompt,model:reqModel,signal}={}){
   const {data,provider_ms}=await callJson('/images/analyze',{
    model:reqModel||model,
    prompt,
    mime:meta?.mime??'image/png',
    image_b64:bytes?bytesToBase64(bytes):null,
   },signal);
   return {text:String(data?.text||data?.output_text||''),usage:data?.usage??null,timing:{provider_ms,validate_ms:0,storage_ms:0}};
  },
 });
}


