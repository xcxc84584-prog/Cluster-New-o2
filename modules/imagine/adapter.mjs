// S2-S3 (PRD-06..PRD-15): Imagine Engine, Provider Adapter, Chat Attachment &
// Viewer Adapter, Thumbnail Cache, and Binary Image Artifact Lifecycle Adapter.
import {IMAGINE_WEB_POLICY,TRANSFER_POLICY} from '../core/ai-main-core.mjs';
import {buildChangeRecord,verifyCasGuards} from '../artifact/lifecycle.mjs';
import {createLocatedError} from '../artifact/text-security.mjs';
import {verifyLeaseFence,buildBoundedRuntimeSnapshot} from '../artifact/text-collab.mjs';
import {route,digest} from '../stream/core.mjs';
import {validateImageBytes,validateImageMetadata} from './image-validator.mjs';
import {createImageProcessor} from './image-processor.mjs';
import {decodeProviderImageStream,verifiedImage} from './image-stream.mjs';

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
   const count=Number(params.count??1);
   if(!Number.isSafeInteger(count)||count<1||count>IMAGINE_WEB_POLICY.maxImagesPerTask)throw imagineFailure('IMAGINE_INVALID_ARGUMENTS','PREFLIGHT','handleImagine');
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
    quality:params.quality,
    context,
    count,
    seed:params.seed!==undefined?Number(params.seed):undefined,
    signal,
   });
   if(signal?.aborted)throw imagineFailure('PLUGIN_CANCELLED','PROVIDER_RESPONSE','handleImagine');
   const items=Array.isArray(raw?.images)?raw.images:[];
   if(!items.length){
    throw createLocatedError('IMAGINE_EMPTY_RESULT','modules/imagine/adapter.mjs:handleImagine','Provider returned no images');
   }
   onProgress({phase:'SAVING_REFERENCE',state:'running',done:items.length,total:items.length,unit:'image'});
   const refs=[];
   try{
   for(const item of items.slice(0,IMAGINE_WEB_POLICY.maxImagesPerTask)){
    const imgBytes=item.bytes instanceof Uint8Array?item.bytes:null;
    if(!imgBytes)throw createLocatedError('IMAGINE_INVALID_PROVIDER_OUTPUT','modules/imagine/adapter.mjs:handleImagine','Provider output must supply binary bytes');
    const saved=refStore.put({bytes:imgBytes,name:item.name||null,sourceRef:action==='edit'?params['source-ref']:null,taskId:context.taskId});
    refs.push(Object.freeze({ref_id:saved.ref_id,name:saved.name,mime:saved.mime,width:saved.width,height:saved.height,size:saved.size,sha256:saved.sha256,source_ref:saved.source_ref}));
   }
   }catch(error){for(const ref of refs)refStore.delete(ref.ref_id);throw error;}
   return {
    phase:'DONE',
    status:'SUCCESS',
    result_ref:refs[0].ref_id,
    summary:{kind:'image_result',count:refs.length,images:refs},
    usage:{local_ops:refs.length,provider_calls:1,tokens:raw?.usage?.tokens??null,images:refs.length,...(raw?.usage?.provider?{provider:raw.usage.provider,model:raw.usage.model}:{}),...(Number.isFinite(raw?.usage?.preflight_ms)?{preflight_ms:raw.usage.preflight_ms}:{}),...(raw?.timing?{timing:raw.timing}:{})},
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

// The worker's current ModelServer uses the official OpenAI endpoint only.
// Chat model IDs are deliberately not accepted as image model IDs. The default
// is a separate known image model; static support never asserts key validity.
export const OPENAI_IMAGE_MODELS=IMAGINE_WEB_POLICY.imagineModels;
const OPENAI_IMAGE_FORMATS=new Set(['png','jpeg','webp']);
const OPENAI_IMAGE_SIZES=new Set(['auto','1024x1024','1024x1536','1536x1024']);
const OPENAI_IMAGE_QUALITIES=new Set(['auto','low','medium','high','xhigh','max']);
const IMAGINE_HINTS=Object.freeze({
 IMAGINE_PROVIDER_NOT_CONFIGURED:'Configure a personal ModelServer API key for image generation.',
 IMAGINE_MODEL_UNSUPPORTED:'Choose a supported GPT Image model, not a chat model.',
 IMAGINE_PROVIDER_UNAVAILABLE:'The configured image provider is unavailable.',
 IMAGINE_AUTH_FAILED:'Verify your personal API key and access to image generation.',
 IMAGINE_QUOTA_EXCEEDED:'Check the image provider quota and billing limits.',
 IMAGINE_RATE_LIMITED:'The provider rate limit was reached. Wait before retrying.',
 IMAGINE_PROVIDER_TIMEOUT:'The provider outcome may be unknown. Do not retry automatically.',
 IMAGINE_INVALID_RESPONSE:'The provider did not return a valid bounded image.',
 IMAGINE_INVALID_ARGUMENTS:'Use supported image model, size, quality, format and count; seed is not supported.',
 IMAGINE_PERMISSION_DENIED:'Image generation permission was denied.',
 IMAGINE_BUDGET_EXCEEDED:'The image request exceeds the configured resource or shared-model budget.',
 IMAGINE_DUPLICATE_REQUEST:'The same image operation was already submitted; avoid re-generating it.',
 IMAGINE_PROVIDER_REJECTED:'The provider rejected the image generation request.',
 PLUGIN_CANCELLED:'Image generation was cancelled; a submitted provider request may still be billed.',
});
export function imagineFailure(code,stage,location,{model=null,provider='openai',httpStatus=null,reasonCode=null,providerSubmitted=null,module='modules/imagine/adapter.mjs'}={}){
 const hint=IMAGINE_HINTS[code]||code;
 return createLocatedError(code,module+':'+location,code,hint,{
  diagnostic:{code,error_code:code,stage,module,location:module+':'+location,
   provider,model,retryable:false,repair_hint:hint,...(httpStatus!==null?{http_status:httpStatus}:{}),...(typeof reasonCode==='string'&&/^[A-Z_]{1,64}$/.test(reasonCode)?{reason_code:reasonCode}:{}),...(typeof providerSubmitted==='boolean'?{provider_request_submitted:providerSubmitted}:{})}
 });
}
export function preflightModelServerImage({agentMode,key,provider='openai',model=IMAGINE_WEB_POLICY.imagineModelDefault,prompt,size='1024x1024',format='png',quality='auto',count=1,seed}={}){
 const fail=code=>{throw imagineFailure(code,'PREFLIGHT','preflightModelServerImage',{model:OPENAI_IMAGE_MODELS.includes(model)?model:null,provider:provider==='openai'?'openai':null});};
 if(!['luna','sol','custom'].includes(agentMode)){
  if(agentMode==='web')fail('IMAGINE_BUDGET_EXCEEDED');
  fail('IMAGINE_PROVIDER_NOT_CONFIGURED');
 }
 if(typeof key!=='string'||!key||key.trim()!==key||key.length>1024||/[\r\n]/.test(key))fail('IMAGINE_PROVIDER_NOT_CONFIGURED');
 if(provider!=='openai')fail('IMAGINE_PROVIDER_UNAVAILABLE');
 if(!OPENAI_IMAGE_MODELS.includes(model))fail('IMAGINE_MODEL_UNSUPPORTED');
 if(format==='jpg')format='jpeg';
 if(typeof prompt!=='string'||!prompt.trim()||prompt.length>IMAGINE_WEB_POLICY.imaginePromptMaxChars||
  !OPENAI_IMAGE_SIZES.has(size)||!OPENAI_IMAGE_FORMATS.has(format)||!OPENAI_IMAGE_QUALITIES.has(quality)||(model.startsWith('gpt-image-2-')||model==='gpt-image-2')&&['xhigh','max'].includes(quality)||
  !Number.isSafeInteger(count)||count<1||count>IMAGINE_WEB_POLICY.maxImagesPerTask||seed!==undefined)fail('IMAGINE_INVALID_ARGUMENTS');
 return Object.freeze({provider:'openai',model,prompt,size,format,quality,count,key_status:'PRESENT_UNVERIFIED',capability:'SUPPORTED_STATIC'});
}
// Bounded strict fallback for runtimes without Uint8Array.fromBase64.
// Direct decoding avoids allocating an intermediate full-size binary string.
const b64Alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const b64Table=(()=>{const t=new Uint8Array(128);t.fill(255);for(let i=0;i<64;i++)t[b64Alphabet.charCodeAt(i)]=i;return t;})();
function decodeStrictBase64(value){
 const pad=value.endsWith('==')?2:value.endsWith('=')?1:0,last=value.length-4;
 const bytes=new Uint8Array(value.length/4*3-pad);
 let out=0;
 for(let i=0;i<last;i+=4){
  const x=value.charCodeAt(i),y=value.charCodeAt(i+1),z=value.charCodeAt(i+2),w=value.charCodeAt(i+3);
  const a=b64Table[x],b=b64Table[y],c=b64Table[z],d=b64Table[w];
  if((x|y|z|w)>127||(a|b|c|d)>63)throw Error('invalid Base64');
  bytes[out++]=a<<2|b>>4;bytes[out++]=b<<4|c>>2;bytes[out++]=c<<6|d;
 }
 const x=value.charCodeAt(last),y=value.charCodeAt(last+1),z=value.charCodeAt(last+2),w=value.charCodeAt(last+3);
 const a=b64Table[x],b=b64Table[y],c=pad===2?0:b64Table[z],d=pad?0:b64Table[w];
 if((x|y|z|w)>127||(a|b|c|d)>63||(pad===2&&(b&15))||(pad===1&&(c&3)))throw Error('invalid Base64');
 bytes[out++]=a<<2|b>>4;if(pad<2)bytes[out++]=b<<4|c>>2;if(!pad)bytes[out++]=c<<6|d;
 return bytes;
}
export function decodeModelServerImageBase64(value,{computeDigest=true}={}){
 if(typeof value!=='string'||!value.length||value.length>IMAGINE_WEB_POLICY.imagineWorkerResponseBytes||value.length%4!==0)
  throw imagineFailure('IMAGINE_INVALID_RESPONSE','PROVIDER_RESPONSE','decodeModelServerImageBase64',{reasonCode:typeof value==='string'&&value.length>IMAGINE_WEB_POLICY.imagineWorkerResponseBytes?'RESPONSE_SIZE_LIMIT':'INVALID_BASE64'});
 let bytes;try{
  bytes=typeof Uint8Array.fromBase64==='function'
   ?Uint8Array.fromBase64(value,{lastChunkHandling:'strict'})
   :decodeStrictBase64(value);
 }catch{throw imagineFailure('IMAGINE_INVALID_RESPONSE','PROVIDER_RESPONSE','decodeModelServerImageBase64',{reasonCode:'INVALID_BASE64'})}
 try{
  // Same header/size/dimension validation. The Worker uses WebCrypto SHA-256
  // below instead of the synchronous JS hash to reduce paid-path CPU.
  const meta=computeDigest?validateImageBytes(bytes):validateImageMetadata(bytes);
  const end=bytes.length;
  if(meta.format==='png'&&![0,0,0,0,73,69,78,68,174,66,96,130].every((b,i)=>bytes[end-12+i]===b) ||
   meta.format==='jpeg'&&(bytes[end-2]!==255||bytes[end-1]!==217) ||
   meta.format==='webp'&&(new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(4,true)+8!==end))
    throw Error('incomplete image framing');
  return {bytes,meta};
 }catch{throw imagineFailure('IMAGINE_INVALID_RESPONSE','PROVIDER_RESPONSE','decodeModelServerImageBase64',{reasonCode:'INVALID_IMAGE_BYTES'});}
}
async function boundedImagineJson(response,signal,maxBytes){
 const reader=response.body?.getReader();
 if(!reader)throw imagineFailure('IMAGINE_INVALID_RESPONSE','PROVIDER_RESPONSE','boundedImagineJson',{reasonCode:'RESPONSE_BODY_MISSING',providerSubmitted:true});
 const decoder=new TextDecoder('utf-8',{fatal:true}),parts=[];
 let size=0;
 try{
  if(Number(response.headers.get('content-length'))>maxBytes)throw imagineFailure('IMAGINE_INVALID_RESPONSE','PROVIDER_RESPONSE','boundedImagineJson',{reasonCode:'RESPONSE_SIZE_LIMIT',providerSubmitted:true});
  while(true){
   signal.throwIfAborted();
   const {value,done}=await reader.read();
   if(done)break;
   size+=value.byteLength;
   if(size>maxBytes)throw imagineFailure('IMAGINE_INVALID_RESPONSE','PROVIDER_RESPONSE','boundedImagineJson',{reasonCode:'RESPONSE_SIZE_LIMIT',providerSubmitted:true});
   parts.push(decoder.decode(value,{stream:true}));
  }
  parts.push(decoder.decode());
  try{return JSON.parse(parts.join(''))}catch{throw imagineFailure('IMAGINE_INVALID_RESPONSE','PROVIDER_RESPONSE','boundedImagineJson',{reasonCode:'INVALID_JSON',providerSubmitted:true})}
 }finally{
  try{await reader.cancel();}catch{}
  reader.releaseLock();
 }
}
export function createRemoteImagineProvider({
 endpoint=null,
 apiKey=null,
 model='default',
 fetcher=globalThis.fetch,
 timeoutMs=IMAGINE_WEB_POLICY.imagineTimeoutMs,
 protocol='legacy',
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

 async function callJson(path,body,signal,{binaryTransport=false,onSubmitted=null}={}){
  ensureConfigured();
  const strict=protocol==='openai_images';
  const timeoutCtrl=new AbortController();
  const timerId=setTimeout(()=>timeoutCtrl.abort(),timeoutMs);
  const combined=signal?AbortSignal.any([signal,timeoutCtrl.signal]):timeoutCtrl.signal;
  const started=now(),model=body.model||null;let submitted=false;
  const fail=(code,stage='PROVIDER_REQUEST',httpStatus=null,extra=null)=>{
   const err=imagineFailure(code,stage,'createRemoteImagineProvider',{model,httpStatus,providerSubmitted:submitted});
   if(extra&&typeof extra==='object')Object.assign(err.diagnostic,extra);
   throw err;
  };
  try{
   combined.throwIfAborted();
   if(typeof onSubmitted==='function')await onSubmitted();
   combined.throwIfAborted();
   submitted=true;
   const res=await fetcher(`${String(endpoint).replace(/\/+$/,'')}${path}`,{
    method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${apiKey}`},
    body:JSON.stringify(body),signal:combined,redirect:'manual',
   });
   if(!res.ok){
    if(strict){
     let data=null;
     try{data=await boundedImagineJson(res,combined,8192);}catch{}
     const status=res.status,providerCode=data?.error?.code;
     fail(status===401||status===403?'IMAGINE_AUTH_FAILED':status===404?'IMAGINE_MODEL_UNSUPPORTED':
      status===429?(providerCode==='insufficient_quota'||providerCode==='billing_hard_limit_reached'?'IMAGINE_QUOTA_EXCEEDED':'IMAGINE_RATE_LIMITED'):
      status>=500?'IMAGINE_PROVIDER_UNAVAILABLE':'IMAGINE_PROVIDER_REJECTED','PROVIDER_RESPONSE',status);
    }
    try{await res.body?.cancel();}catch{}
    fail(res.status===401||res.status===403?'IMAGINE_AUTH_FAILED':res.status===429?'IMAGINE_RATE_LIMITED':`IMAGINE_HTTP_${res.status}`,'PROVIDER_RESPONSE',res.status);
   }
   let data;
   try{data=strict&&binaryTransport?await decodeProviderImageStream(res,combined,body.n):await boundedImagineJson(res,combined,IMAGINE_WEB_POLICY.imagineWorkerResponseBytes);}
   catch(e){
    if(combined.aborted)throw e;
    if(e?.diagnostic){
     if(!e.diagnostic.model&&model)e.diagnostic.model=model;
     if(e.diagnostic.http_status===undefined&&Number.isSafeInteger(res.status))e.diagnostic.http_status=res.status;
     e.diagnostic.provider_request_submitted=true;
     throw e;
    }
    throw imagineFailure('IMAGINE_INVALID_RESPONSE','PROVIDER_RESPONSE','createRemoteImagineProvider',{model,httpStatus:res.status,reasonCode:'RESPONSE_BODY_INTERRUPTED',providerSubmitted:true});
   }
   return {data,provider_ms:Math.max(0,Math.round((now()-started)*1000)/1000)};
  }catch(e){
   if(signal?.aborted)fail('PLUGIN_CANCELLED');
   if(timeoutCtrl.signal.aborted)fail('IMAGINE_PROVIDER_TIMEOUT');
   if(e?.diagnostic)throw e;
   fail('IMAGINE_PROVIDER_UNAVAILABLE');
  }finally{clearTimeout(timerId);}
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
  async generate({prompt,model:reqModel,size,format,quality,count=1,seed,signal,binaryTransport=false,onSubmitted=null}={}){
   if(protocol==='openai_images'&&endpoint!=='https://api.openai.com/v1')throw imagineFailure('IMAGINE_PROVIDER_UNAVAILABLE','PREFLIGHT','generate');
   const {data,provider_ms}=await callJson('/images/generations',{
    model:reqModel||model,prompt,size,output_format:format,n:count,
    ...(quality!==undefined?{quality}:{}),...(seed!==undefined?{seed}:{}),
   },signal,{binaryTransport,onSubmitted});
   if(protocol==='openai_images'){
    const started=now();
    if(!Array.isArray(data?.data)||data.data.length!==count)throw imagineFailure('IMAGINE_INVALID_RESPONSE','PROVIDER_RESPONSE','generate',{model:reqModel||model,reasonCode:'IMAGE_COUNT_MISMATCH',providerSubmitted:true});
    const images=[];
    for(const item of data.data){
     if(binaryTransport){images.push(await verifiedImage(item.bytes,format));signal?.throwIfAborted();continue}
     let bytes,meta;try{({bytes,meta}=decodeModelServerImageBase64(item?.b64_json,{computeDigest:false}))}catch(e){throw imagineFailure('IMAGINE_INVALID_RESPONSE','PROVIDER_RESPONSE','generate',{model:reqModel||model,reasonCode:e?.diagnostic?.reason_code||'INVALID_IMAGE_BYTES',providerSubmitted:true})}
     if(format&&meta.format!==format)throw imagineFailure('IMAGINE_INVALID_RESPONSE','PROVIDER_RESPONSE','generate',{model:reqModel||model,reasonCode:'FORMAT_MISMATCH',providerSubmitted:true});
     const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
     const sha256=Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('');
     signal?.throwIfAborted();
     images.push({bytes,meta:Object.freeze({...meta,sha256}),base64:item.b64_json});
    }
    const safeUsage={};
    for(const k of ['input_tokens','output_tokens','total_tokens'])if(Number.isSafeInteger(data.usage?.[k])&&data.usage[k]>=0)safeUsage[k]=data.usage[k];
    return {images,usage:safeUsage,timing:{provider_ms,validate_ms:Math.max(0,now()-started),storage_ms:0},...(binaryTransport&&data.diagnostics?{responseDiagnostic:data.diagnostics}:{})};
   }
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


