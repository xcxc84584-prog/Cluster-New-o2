// Text Artifact CLI Plugin (S3: PRD-16..PRD-20)
// Shares the Artifact lifecycle and store budget while adding:
// - Direct Blob (<= 64 KiB) / immutable CoW Chunk Manifest (64 KiB..8 MiB) / Stream (> 8 MiB)
// - Incremental append with deferred full-file SHA-256 (verified on validate/commit)
// - Safe UTF-8 byte-range read-range and CoW patch
// - Standard 02 change records with explicit commit_seq
// - Standard 03 split integrity vs version_availability validation
// - Standard 04 HTML/SVG static safety metadata (never executed)
import {CHAT_POLICY} from '../core/ai-profile.mjs';
import {TEXT_PLUGIN_POLICY} from '../core/ai-main-core.mjs';
import {TEXT_COMMANDS,TEXT_NODES} from './registry.mjs';
import {buildChangeRecord,evaluateValidation,verifyCasGuards} from './lifecycle.mjs';
import {createLocatedError,inspectTextSecurity} from './text-security.mjs';
import {
 appendToManifest,
 buildChunkManifest,
 collectUnreferencedChunks,
 defaultTextFormats,
 encodeValidUtf8,
 extensionOf,
 patchManifestBytes,
 readManifestRange,
 reconstructFromManifest,
 selectStorageMode,
 sha256Hex,
 sliceUtf8Bytes,
 validateTextFilename,
 verifyAndSealManifest,
 verifiedManifestBlob,
} from './text-engine.mjs';

const MAX_DOCUMENTS=TEXT_PLUGIN_POLICY.maxDocuments;
const MAX_TOTAL_BYTES=CHAT_POLICY.artifactRoomBytes;
const decStrict=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});

function bytesToBase64(bytes){
 let raw='';
 for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
 return btoa(raw);
}
function base64ToBytes(str){
 const raw=atob(str);
 const out=new Uint8Array(raw.length);
 for(let i=0;i<raw.length;i++)out[i]=raw.charCodeAt(i);
 return out;
}

/**
 * Chunk adapter: legacy full-room states use JSON-safe base64; scoped binary
 * storage uses transient Uint8Arrays and never serializes them into documents.
 * Only requested legacy chunks are decoded, and scoped chunks are not re-encoded.
 */
function createDocChunkMap(backing,errors={},binary=false){
 const decoded=new Map();
 return {
  has:hash=>decoded.has(hash)||typeof backing[hash]==='string'||backing[hash] instanceof Uint8Array,
  get(hash){
   if(decoded.has(hash))return decoded.get(hash);
   if(errors[hash])throw createLocatedError(errors[hash],'modules/artifact/text.mjs:createDocChunkMap','Stored chunk failed verification');
   if(backing[hash] instanceof Uint8Array)return backing[hash];
   if(typeof backing[hash]!=='string')return undefined;
   const bytes=base64ToBytes(backing[hash]);
   decoded.set(hash,bytes);
   return bytes;
  },
  set(hash,bytes){
   const copy=bytes instanceof Uint8Array?bytes.slice():new Uint8Array(bytes);
   decoded.set(hash,copy);
   if(typeof backing[hash]!=='string'&&!(backing[hash] instanceof Uint8Array))backing[hash]=binary?copy:bytesToBase64(copy);delete errors[hash];
  },
  delete(hash){
   decoded.delete(hash);
   delete backing[hash];
  },
  keys:()=>Object.keys(backing),
 };
}

function docUsage(doc){
 return (doc.draftSize??0)+(doc.commit?.size??0)+(doc.rendered?.size??0)+(doc.historyBytes??(doc.history??[]).reduce((sum,v)=>sum+(v.size??0),0));
}
function securityFor(name,full,hash){
 const security=inspectTextSecurity(name,full);
 return {...security,stale:typeof full!=='string',sha256:typeof full==='string'?hash:null,...(typeof full!=='string'&&security.sandbox_required?{active_content_detected:null}:{})};
}
function invalidDraft(doc,err,params,now){
 const validation=evaluateValidation({integrityOk:false,integrityCode:err?.artifactCode||err?.code||'TEXT_INTEGRITY_FAILED',integrityLocation:err?.location||'modules/artifact/text.mjs:validate',integrityRepair:err?.repair_hint||'Fix corrupted content or re-write draft',requestedRevision:params['if-revision']!==undefined?Number(params['if-revision']):null,actualRevision:doc.revision,committed:true});
 return {doc:{...doc,state:'DRAFT',validated:null,validation,security:securityFor(doc.name,null,null),updated:now()},dirty:true,error:validation.integrity.error_code};
}
function checkRoomBudget(state,candidate,max=MAX_TOTAL_BYTES){
 let total=0;
 for(const item of state.docs){
  total+=docUsage(item.id===candidate.id?candidate:item);
 }
 if(total>max){
  throw createLocatedError('ARTIFACT_ROOM_LIMIT','modules/artifact/text.mjs:checkRoomBudget',`Room storage exceeds ${max} bytes`,'Delete unused artifacts or reduce document size');
 }
}

function parseNonNegInt(value,field){
 if(typeof value!=='string'||!/^(?:0|[1-9][0-9]{0,12})$/.test(value)){
  throw createLocatedError('ARTIFACT_INVALID_ARGUMENTS','modules/artifact/text.mjs:parseNonNegInt',`Invalid integer for --${field}`);
 }
 const n=Number(value);
 if(!Number.isSafeInteger(n)||n<0){
  throw createLocatedError('ARTIFACT_INVALID_ARGUMENTS','modules/artifact/text.mjs:parseNonNegInt',`Out-of-range integer for --${field}`);
 }
 return n;
}

function readFullDraft(doc){
 if(doc.storageMode==='DIRECT_BLOB'||!doc.manifest){
  const bytes=encodeValidUtf8(doc.draft??'',TEXT_PLUGIN_POLICY.maxFileBytes);
  if(bytes.byteLength!==doc.draftSize||doc.draftSha&&sha256Hex(bytes)!==doc.draftSha)throw createLocatedError('TEXT_SHA256_MISMATCH','modules/artifact/text.mjs:readFullDraft','Direct text content changed');
  return {bytes,text:doc.draft??'',manifest:null};
 }
 const chunks=createDocChunkMap(doc.textChunks||{},doc.textChunkErrors||{});
 const verified=verifyAndSealManifest(doc.manifest,chunks);
 if(verified.bytes.byteLength!==doc.draftSize||doc.draftSha&&doc.draftSha!==verified.manifest.sha256)throw createLocatedError('TEXT_SHA256_MISMATCH','modules/artifact/text.mjs:readFullDraft','Draft hash or size mismatch');
 return verified;
}

export function textMetadata(doc){
 return {
  kind:'text',
  mime_type:doc.mimeType??defaultTextFormats.mimeFor(doc.name),
  encoding:'utf-8',
  storage_mode:doc.storageMode??selectStorageMode(doc.draftSize??0),
  sha256_state:doc.manifest?.sha256_state??(doc.draftSha?'VERIFIED':'DEFERRED'),
  chunk_count:doc.manifest?.chunks?.length??0,
  security:doc.security??securityFor(doc.name,doc.storageMode==='DIRECT_BLOB'?doc.draft:null,doc.draftSha),
  validation:doc.validation??null,
  commit_seq:doc.commitSeq??0,
  history_count:doc.history?.length??0,
 };
}

function collectActiveManifests(doc){
 const list=[];
 if(doc.manifest)list.push(doc.manifest);
 if(doc.commit?.manifest)list.push(doc.commit.manifest);
 if(Array.isArray(doc.history)){
  for(const h of doc.history)if(h?.manifest)list.push(h.manifest);
 }
 return list;
}

async function execute({action},params,{state,content,request,exportAttachment,guard,now,binaryTextChunks=false}){
 const fileLimit=Math.min(request.profileLimits?.artifactFileBytes??TEXT_PLUGIN_POLICY.maxFileBytes,TEXT_PLUGIN_POLICY.maxFileBytes);
 const roomLimit=request.profileLimits?.artifactRoomBytes??MAX_TOTAL_BYTES;
 if(!fileLimit||!roomLimit){
  throw createLocatedError('ARTIFACT_PROFILE_DISABLED','modules/artifact/text.mjs:execute','Artifact storage is disabled for the active AI profile');
 }
 if(action==='create'){
  if(state.docs.length>=MAX_DOCUMENTS){
   throw createLocatedError('ARTIFACT_ROOM_LIMIT','modules/artifact/text.mjs:execute',`Document count reached ceiling ${MAX_DOCUMENTS}`);
  }
  const name=validateTextFilename(params.name);
  const mimeType=defaultTextFormats.mimeFor(name);
  const emptyBytes=new Uint8Array(0);
  const emptySha=sha256Hex(emptyBytes);
  const doc={
   id:'art_'+crypto.randomUUID().replaceAll('-',''),
   kind:'text',
   name,
   mimeType,
   encoding:'utf-8',
   storageMode:'DIRECT_BLOB',
   state:'DRAFT',
   draft:'',
   draftSize:0,
   draftSha:emptySha,
   manifest:null,
   textChunks:{},
   revision:0,
   commit:null,
   commitSeq:0,
   history:[],
   changeLog:[],
   validated:null,
   validation:null,
   security:securityFor(name,'',emptySha),
   updated:now(),
  };
  state.docs.push(doc);
  checkRoomBudget(state,doc,roomLimit);
  return {doc,dirty:true};
 }

 const i=state.docs.findIndex(d=>d.id===params.id&&d.kind==='text');
 if(i<0){
  throw createLocatedError('ARTIFACT_NOT_FOUND','modules/artifact/text.mjs:execute',`Text artifact ${params.id} not found`,'Check the artifact ID returned by artifact text create');
 }
 const doc=state.docs[i];
 verifyCasGuards(doc,params);

 if(action==='inspect'){
  return {doc};
 }
 if(action==='delete'){
  state.docs.splice(i,1);
  return {doc:{...doc,state:'DELETED'},dirty:true};
 }
 if(action==='read'){
  const loaded=readFullDraft(doc);
  return {doc,content:loaded.text};
 }
 if(action==='read-range'){
  const offset=parseNonNegInt(params.offset,'offset');
  const length=parseNonNegInt(params.length,'length');
  if(doc.storageMode==='DIRECT_BLOB'||!doc.manifest){
   const bytes=encodeValidUtf8(doc.draft??'',fileLimit);
   const sliced=sliceUtf8Bytes(bytes,offset,length);
   return {doc,content:sliced.text,range:{offset:sliced.offset,length:sliced.length,total_size:sliced.total_size,adjusted:sliced.adjusted,chunks_read:0}};
  }
  const chunkMap=createDocChunkMap(doc.textChunks||{},doc.textChunkErrors||{});
  const sliced=readManifestRange(doc.manifest,chunkMap,offset,length);
  return {doc,content:sliced.text,range:{offset:sliced.offset,length:sliced.length,total_size:sliced.total_size,adjusted:sliced.adjusted,chunks_read:sliced.chunks_read}};
 }

 if(action==='write'){
  const bytes=encodeValidUtf8(content,fileLimit);
  const mode=selectStorageMode(bytes.byteLength);
  const nextRevision=doc.revision+1;
  const textChunks={...(doc.textChunks||{})};
  const chunkMap=createDocChunkMap(textChunks,{...(doc.textChunkErrors||{})},binaryTextChunks);
  let draft='',manifest=null,draftSha=null;
  if(mode==='DIRECT_BLOB'){
   draft=content;
   draftSha=sha256Hex(bytes);
  }else{
   manifest=buildChunkManifest({artifactId:doc.id,filename:doc.name,revision:nextRevision,version:doc.commit?.version??0,bytes,chunkStore:chunkMap});
   draftSha=manifest.sha256;
  }
  const next={
   ...doc,
   storageMode:mode,
   draft,
   draftSize:bytes.byteLength,
   draftSha,
   manifest,
   textChunks,
   revision:nextRevision,
   state:'DRAFT',
   validated:null,
   validation:null,
   security:securityFor(doc.name,mode==='DIRECT_BLOB'?draft:content,draftSha),
   updated:now(),
  };
  if(next.textChunks)collectUnreferencedChunks(createDocChunkMap(next.textChunks),collectActiveManifests(next));
  checkRoomBudget(state,next,roomLimit);
  state.docs[i]=next;
  return {doc:next,dirty:true};
 }

 if(action==='append'){
  const appendBytes=encodeValidUtf8(content,fileLimit);
  const nextSize=(doc.draftSize??0)+appendBytes.byteLength;
  if(nextSize>fileLimit){
   throw createLocatedError('ARTIFACT_TOO_LARGE','modules/artifact/text.mjs:execute',`Appended file size ${nextSize} exceeds ${fileLimit} bytes`);
  }
  const nextRevision=doc.revision+1;
  const nextMode=selectStorageMode(nextSize);
  const textChunks={...(doc.textChunks||{})};
  const chunkMap=createDocChunkMap(textChunks,{...(doc.textChunkErrors||{})},binaryTextChunks);
  let draft='',manifest=null,draftSha=null;
  if(nextMode==='DIRECT_BLOB'&&!doc.manifest){
   draft=(doc.draft??'')+content;
   const fullBytes=encodeValidUtf8(draft,fileLimit);
   draftSha=sha256Hex(fullBytes);
  }else if(!doc.manifest){
   // Promote from DIRECT_BLOB to CHUNK_MANIFEST cleanly without re-reading anything else.
   const existingBytes=encodeValidUtf8(doc.draft??'',fileLimit);
   const combined=new Uint8Array(existingBytes.byteLength+appendBytes.byteLength);
   combined.set(existingBytes,0);
   combined.set(appendBytes,existingBytes.byteLength);
   manifest=buildChunkManifest({artifactId:doc.id,filename:doc.name,revision:nextRevision,version:doc.commit?.version??0,bytes:combined,chunkStore:chunkMap});
   draftSha=manifest.sha256;
  }else{
   // O(ck) incremental chunk append: only hashes newly appended bytes (and partial tail chunk).
   manifest=appendToManifest({manifest:doc.manifest,appendBytes,chunkStore:chunkMap,revision:nextRevision});
   draftSha=null; // Deferred until full-file streaming SHA-256 on validate/commit.
  }
  const next={
   ...doc,
   storageMode:nextMode,
   draft,
   draftSize:nextSize,
   draftSha,
   manifest,
   textChunks,
   revision:nextRevision,
   state:'DRAFT',
   validated:null,
   validation:null,
   security:securityFor(doc.name,nextMode==='DIRECT_BLOB'?draft:null,draftSha),
   updated:now(),
  };
  if(next.textChunks)collectUnreferencedChunks(createDocChunkMap(next.textChunks),collectActiveManifests(next));
  checkRoomBudget(state,next,roomLimit);
  state.docs[i]=next;
  return {doc:next,dirty:true};
 }

 if(action==='patch'){
  const offset=parseNonNegInt(params.offset,'offset');
  const deleteLength=parseNonNegInt(params['delete-length'],'delete-length');
  const insertBytes=encodeValidUtf8(content,fileLimit);
  const nextRevision=doc.revision+1;
  const textChunks={...(doc.textChunks||{})};
  const chunkMap=createDocChunkMap(textChunks,{...(doc.textChunkErrors||{})},binaryTextChunks);
  let draft='',manifest=null,draftSha=null,nextSize=0,nextMode='DIRECT_BLOB',security=doc.security;
  if(!doc.manifest){
   const original=encodeValidUtf8(doc.draft??'',fileLimit);
   if(offset+deleteLength>original.byteLength){
    throw createLocatedError('ARTIFACT_INVALID_RANGE','modules/artifact/text.mjs:execute','Patch range exceeds document size');
   }
   nextSize=original.byteLength-deleteLength+insertBytes.byteLength;
   if(nextSize>fileLimit){
    throw createLocatedError('ARTIFACT_TOO_LARGE','modules/artifact/text.mjs:execute',`Patched document exceeds ${fileLimit} bytes`);
   }
   const merged=new Uint8Array(nextSize);
   merged.set(original.subarray(0,offset),0);
   merged.set(insertBytes,offset);
   merged.set(original.subarray(offset+deleteLength),offset+insertBytes.byteLength);
   let mergedText;
   try{mergedText=decStrict.decode(merged);}catch{
    throw createLocatedError('TEXT_INVALID_UTF8','modules/artifact/text.mjs:execute','Patch would split a multi-byte UTF-8 character','Align patch offset and delete-length to UTF-8 codepoint boundaries');
   }
   nextMode=selectStorageMode(nextSize);
   if(nextMode==='DIRECT_BLOB'){
    draft=mergedText;
    draftSha=sha256Hex(merged);
   }else{
    manifest=buildChunkManifest({artifactId:doc.id,filename:doc.name,revision:nextRevision,version:doc.commit?.version??0,bytes:merged,chunkStore:chunkMap});
    draftSha=manifest.sha256;
   }
   security=securityFor(doc.name,mergedText,draftSha);
  }else{
   manifest=patchManifestBytes({manifest:doc.manifest,chunkStore:chunkMap,offset,deleteLength,insertBytes,revision:nextRevision});
   nextSize=manifest.size;
   if(nextSize>fileLimit)throw createLocatedError('ARTIFACT_TOO_LARGE','modules/artifact/text.mjs:patch','Patched document exceeds active file limit');
   security=securityFor(doc.name,null,null);
   nextMode=manifest.storage_mode;
   draftSha=manifest.sha256;
   if(nextSize<=TEXT_PLUGIN_POLICY.directBlobMaxBytes){
    const rebuilt=verifyAndSealManifest(manifest,chunkMap);
    draft=rebuilt.text;
    manifest=null;
    nextMode='DIRECT_BLOB';
    security=securityFor(doc.name,draft,draftSha);
   }
  }
  const next={
   ...doc,
   storageMode:nextMode,
   draft,
   draftSize:nextSize,
   draftSha,
   manifest,
   textChunks,
   revision:nextRevision,
   state:'DRAFT',
   validated:null,
   validation:null,
   security,
   updated:now(),
  };
  if(next.textChunks)collectUnreferencedChunks(createDocChunkMap(next.textChunks),collectActiveManifests(next));
  checkRoomBudget(state,next,roomLimit);
  state.docs[i]=next;
  return {doc:next,dirty:true};
 }

 if(action==='validate'){
  let verified;
  try{
   verified=readFullDraft(doc);
  }catch(err){
   const failed=invalidDraft(doc,err,params,now);state.docs[i]=failed.doc;return failed;
  }
  const format=defaultTextFormats.get(extensionOf(doc.name));
  const syntax=format?format.validate(verified.text):{ok:true,warnings:[]};
  const draftSha=verified.manifest?verified.manifest.sha256:sha256Hex(verified.bytes);
  const security=securityFor(doc.name,verified.text,draftSha);
  const validation=evaluateValidation({
   integrityOk:syntax.ok,
   integrityCode:syntax.ok?null:syntax.error_code,
   integrityLocation:syntax.ok?null:syntax.location,
   integrityRepair:syntax.ok?null:syntax.repair_hint,
   requestedRevision:params['if-revision']!==undefined?Number(params['if-revision']):null,
   actualRevision:doc.revision,
   committed:true,
  });
  const next={
   ...doc,
   draftSha,
   manifest:verified.manifest??doc.manifest,
   security,
   validation,
   updated:now(),
  };
  if(!syntax.ok){
   next.state='DRAFT';
   next.validated=null;
   state.docs[i]=next;
   return {doc:next,dirty:true,error:syntax.error_code};
  }
  if(doc.state==='READY'||doc.state==='EXPORTED'){
   state.docs[i]=next;
   return {doc:next,dirty:next.draftSha!==doc.draftSha||JSON.stringify(doc.security)!==JSON.stringify(next.security)||JSON.stringify(doc.validation)!==JSON.stringify(next.validation)};
  }
  next.state='VALIDATING';
  next.validated=draftSha;
  state.docs[i]=next;
  return {doc:next,dirty:true};
 }

 if(action==='commit'){
  if((doc.state==='READY'||doc.state==='EXPORTED')&&doc.commit){
   let verified;try{verified=readFullDraft(doc)}catch(err){const failed=invalidDraft(doc,err,params,now);state.docs[i]=failed.doc;return failed}
   const security=securityFor(doc.name,verified.text,doc.draftSha);
   if(JSON.stringify(security)!==JSON.stringify(doc.security)){const next={...doc,security};state.docs[i]=next;return {doc:next,dirty:true}}
   return {doc};
  }
  if(doc.state!=='VALIDATING'||!doc.validated||doc.validated!==doc.draftSha){
   throw createLocatedError('ARTIFACT_VALIDATE_REQUIRED','modules/artifact/text.mjs:commit','Validate the current draft before committing','Run artifact text validate --id '+doc.id);
  }
  let verified;
  try{verified=readFullDraft(doc);if((verified.manifest?.sha256??sha256Hex(verified.bytes))!==doc.validated)throw createLocatedError('TEXT_SHA256_MISMATCH','modules/artifact/text.mjs:commit','Draft changed after validation')}catch(err){const failed=invalidDraft(doc,err,params,now);state.docs[i]=failed.doc;return failed}
  const previous=doc.commit;
  const security=securityFor(doc.name,verified.text,doc.draftSha);
  if(previous?.sha256===doc.draftSha){
   const next={...doc,state:'READY',security,manifest:doc.manifest,updated:now()};
   state.docs[i]=next;return {doc:next,dirty:true};
  }
  const nextVersion=(previous?.version??0)+1;
  const nextCommitSeq=(doc.commitSeq??0)+1;
  let commitRecord=previous;
  if(!previous||previous.sha256!==doc.draftSha){
   const frozenManifest=doc.manifest?Object.freeze({
    ...doc.manifest,
    version:nextVersion,
    sha256:doc.draftSha,
    sha256_state:'VERIFIED',
    chunks:Object.freeze(doc.manifest.chunks.map(c=>Object.freeze({...c,version:nextVersion}))),
   }):null;
   commitRecord={
    version:nextVersion,
    size:doc.draftSize,
    sha256:doc.draftSha,
    mimeType:doc.mimeType,
    storageMode:doc.storageMode,
    text:doc.storageMode==='DIRECT_BLOB'?doc.draft:null,
    manifest:frozenManifest,
    committedAt:new Date(now()).toISOString(),
   };
  }
  const history=Array.isArray(doc.history)?doc.history.slice():[];
  if(previous&&(!history.length||history.at(-1).version!==previous.version)){
   history.push({version:previous.version,size:previous.size,sha256:previous.sha256,text:previous.text??null,manifest:previous.manifest??null,committedAt:previous.committedAt??null});
   if(history.length>TEXT_PLUGIN_POLICY.maxHistoryVersions)history.splice(0,history.length-TEXT_PLUGIN_POLICY.maxHistoryVersions);
  }
  const changeLog=Array.isArray(doc.changeLog)?doc.changeLog.slice():[];
  changeLog.push(buildChangeRecord({
   actorId:request.actorId,
   prevVersion:previous?.version??null,
   nextVersion:commitRecord.version,
   commitSeq:nextCommitSeq,
   operation:'COMMIT',
   changeRef:`rev:${doc.revision}`,
   digest:commitRecord.sha256,
   now,
  }));
  if(changeLog.length>TEXT_PLUGIN_POLICY.maxHistoryVersions)changeLog.splice(0,changeLog.length-TEXT_PLUGIN_POLICY.maxHistoryVersions);
  const next={
   ...doc,
   commit:commitRecord,
   security,
   commitSeq:nextCommitSeq,
   manifest:commitRecord.manifest??doc.manifest,
   history,
   changeLog,
   state:'READY',
   updated:now(),
  };
  if(next.textChunks)collectUnreferencedChunks(createDocChunkMap(next.textChunks),collectActiveManifests(next));
  checkRoomBudget(state,next,roomLimit);
  state.docs[i]=next;
  return {doc:next,dirty:true};
 }

 if(action==='export'){
  if(!doc.commit||doc.commit.sha256!==doc.draftSha||!['READY','EXPORTED','FAILED'].includes(doc.state)){
   throw createLocatedError('ARTIFACT_COMMIT_REQUIRED','modules/artifact/text.mjs:export','Commit the validated draft before exporting','Run artifact text commit --id '+doc.id);
  }
  if(typeof exportAttachment!=='function'){
   throw createLocatedError('ARTIFACT_EXPORT_UNAVAILABLE','modules/artifact/text.mjs:export','Chat attachment exporter is unavailable');
  }
  let exportedText=null,blob,security;
  try{
   if(doc.commit.storageMode==='DIRECT_BLOB'||!doc.commit.manifest){
    exportedText=doc.commit.text??doc.draft??'';
    const bytes=encodeValidUtf8(exportedText,fileLimit);
    if(bytes.byteLength!==doc.commit.size||sha256Hex(bytes)!==doc.commit.sha256)throw createLocatedError('TEXT_SHA256_MISMATCH','modules/artifact/text.mjs:export','Committed text integrity mismatch');
    blob=new Blob([bytes],{type:doc.mimeType});security=securityFor(doc.name,exportedText,doc.commit.sha256);
   }else{
    if(doc.commit.size>fileLimit||doc.commit.manifest.sha256!==doc.commit.sha256||doc.commit.manifest.size!==doc.commit.size)throw createLocatedError('TEXT_SHA256_MISMATCH','modules/artifact/text.mjs:export','Committed manifest does not match version');
    blob=verifiedManifestBlob(doc.commit.manifest,createDocChunkMap(doc.textChunks||{},doc.textChunkErrors||{}),doc.mimeType,guard);
    // Reuse only security tied to integrity-verified committed bytes. Older
    // sandboxed versions require one complete text scan before export.
    security=doc.security?.sha256===doc.commit.sha256&&!doc.security.stale
     ?doc.security:securityFor(doc.name,inspectTextSecurity(doc.name,null).sandbox_required?await blob.text():'',doc.commit.sha256);
   }
  }catch(err){guard();const failed=invalidDraft(doc,err,params,now);state.docs[i]=failed.doc;return failed}
  guard();
  try{
   await exportAttachment({
    artifact_id:doc.id,
    kind:'text',
    name:doc.name,
    mimeType:doc.mimeType,
    version:doc.commit.version,
    size:doc.commit.size,
    sha256:doc.commit.sha256,
    text:exportedText,
    blob,
    security,
    request,
    guard,
   });
  }catch{
   guard();
   const failed={...doc,state:'FAILED',updated:now()};
   state.docs[i]=failed;
   return {doc:failed,dirty:true,error:'ARTIFACT_EXPORT_FAILED'};
  }
  const exported={...doc,security,state:'EXPORTED',updated:now()};
  state.docs[i]=exported;
  return {doc:exported,dirty:true};
 }

 throw createLocatedError('ARTIFACT_UNKNOWN_COMMAND','modules/artifact/text.mjs:execute',`Unknown text command action: ${action}`);
}

export const textArtifactPlugin=Object.freeze({commands:TEXT_COMMANDS,nodes:TEXT_NODES,execute});
