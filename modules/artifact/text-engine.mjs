// Text Engine (S2: PRD-11..PRD-15, PRD-41, PRD-42)
// Aligned with Twelve Standards:
// - 01: Binary chunking, decoupled manifest, out-of-order lossless reconstruction
// - 03: Split integrity vs version availability validation
// - 08: Single Logic Core with pluggable format Component registry
// - 09: Fast Path / Transpiler without silent truncation
// - 10: Plugin lifecycle (install/enable/pause/disable/uninstall/replace/restore)
//       without deleting user data
// - 11: All thresholds read from MainCore TEXT_PLUGIN_POLICY
import {TEXT_PLUGIN_POLICY} from '../core/ai-main-core.mjs';
import {sha256} from '../stream/vendor/sha256.mjs';
import {createLocatedError,inspectTextSecurity} from './text-security.mjs';

const enc=new TextEncoder();
const decStrict=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});

export const DEFAULT_MIME_MAP=Object.freeze({
 '.txt':'text/plain',
 '.log':'text/plain',
 '.csv':'text/csv',
 '.c':'text/x-c',
 '.cpp':'text/x-c++src',
 '.h':'text/x-c',
 '.hpp':'text/x-c++hdr',
 '.py':'text/x-python',
 '.js':'text/javascript',
 '.mjs':'text/javascript',
 '.cjs':'text/javascript',
 '.ts':'text/typescript',
 '.tsx':'text/typescript',
 '.jsx':'text/javascript',
 '.html':'text/html',
 '.htm':'text/html',
 '.css':'text/css',
 '.svg':'image/svg+xml',
 '.json':'application/json',
 '.jsonl':'application/x-ndjson',
 '.xml':'application/xml',
 '.yaml':'application/yaml',
 '.yml':'application/yaml',
 '.toml':'application/toml',
 '.ini':'text/plain',
 '.conf':'text/plain',
 '.cfg':'text/plain',
 '.sql':'application/sql',
 '.sh':'text/x-shellscript',
 '.bat':'text/plain',
 '.rs':'text/x-rustsrc',
 '.go':'text/x-go',
 '.java':'text/x-java-source',
 '.kt':'text/x-kotlin',
 '.swift':'text/x-swift',
 '.cs':'text/x-csharp',
 '.rb':'text/x-ruby',
 '.php':'text/x-php',
 '.typ':'text/plain',
 '.tex':'text/x-tex',
});

/**
 * Standard 08.4 — Component registry for text format adapters.
 * Adding a new compatible text format registers a Component without modifying
 * the Text Engine Logic Core.
 */
export function createTextFormatRegistry(seed=DEFAULT_MIME_MAP){
 const components=new Map();
 const register=(ext,config)=>{
  const normalized=String(ext||'').toLowerCase();
  if(!/^\.[a-z0-9]{1,12}$/.test(normalized)){
   throw createLocatedError('TEXT_INVALID_FORMAT_EXTENSION','modules/artifact/text-engine.mjs:register','Invalid format extension');
  }
  if(normalized==='.md'||normalized==='.markdown'){
   throw createLocatedError('TEXT_RESERVED_FOR_MARKDOWN','modules/artifact/text-engine.mjs:register','Markdown extensions remain owned by the Markdown Plugin');
  }
  components.set(normalized,Object.freeze({
   extension:normalized,
   mimeType:config.mimeType||'text/plain',
   sandboxRequired:Boolean(config.sandboxRequired??TEXT_PLUGIN_POLICY.sandboxExtensions.includes(normalized)),
   validate:typeof config.validate==='function'?config.validate:()=>Object.freeze({ok:true,warnings:Object.freeze([])}),
  }));
 };
 for(const [ext,mimeType] of Object.entries(seed)){
  if(ext==='.md'||ext==='.markdown')continue;
  register(ext,{mimeType});
 }
 // Built-in lightweight syntax validators (never execute untrusted content).
 register('.json',{
  mimeType:'application/json',
  validate(text){
   if(!text.trim())return Object.freeze({ok:false,error_code:'TEXT_INVALID_JSON',location:'modules/artifact/text-engine.mjs:jsonValidator',reason:'Empty JSON document',repair_hint:'Provide a valid JSON value such as {} or []'});
   try{JSON.parse(text);return Object.freeze({ok:true,warnings:Object.freeze([])});}
   catch(err){return Object.freeze({ok:false,error_code:'TEXT_INVALID_JSON',location:'modules/artifact/text-engine.mjs:jsonValidator',reason:err?.message||'Malformed JSON',repair_hint:'Fix JSON syntax error and retry validate'});}
  },
 });
 register('.jsonl',{
  mimeType:'application/x-ndjson',
  validate(text){
   const lines=text.split(/\r?\n/);
   for(let i=0;i<lines.length;i++){
    const line=lines[i].trim();
    if(!line)continue;
    try{JSON.parse(line);}catch(err){
     return Object.freeze({ok:false,error_code:'TEXT_INVALID_JSONL',location:`line:${i+1}`,reason:err?.message||'Malformed JSONL line',repair_hint:`Fix JSON syntax on line ${i+1}`});
    }
   }
   return Object.freeze({ok:true,warnings:Object.freeze([])});
  },
 });
 register('.xml',{
  mimeType:'application/xml',
  validate(text){
   if(text.includes('\0'))return Object.freeze({ok:false,error_code:'TEXT_INVALID_XML',location:'modules/artifact/text-engine.mjs:xmlValidator',reason:'XML contains NUL byte'});
   const warnings=[];
   if(/<!DOCTYPE\b[^>]*ENTITY\b/i.test(text)){
    return Object.freeze({ok:false,error_code:'TEXT_UNSAFE_XML_ENTITY',location:'modules/artifact/text-engine.mjs:xmlValidator',reason:'XML entity declarations are disallowed',repair_hint:'Remove DTD ENTITY declarations'});
   }
   return Object.freeze({ok:true,warnings:Object.freeze(warnings)});
  },
 });
 return Object.freeze({
  register,
  has:ext=>components.has(String(ext||'').toLowerCase()),
  get:ext=>components.get(String(ext||'').toLowerCase())||null,
  list:()=>Object.freeze([...components.keys()]),
  mimeFor(filename){
   const ext=extensionOf(filename);
   return components.get(ext)?.mimeType||'text/plain';
  },
 });
}

export const defaultTextFormats=createTextFormatRegistry();

export function extensionOf(filename){
 const name=String(filename||'');
 const dot=name.lastIndexOf('.');
 return dot>0?name.slice(dot).toLowerCase():'';
}

const RESERVED_WINDOWS=/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const FORBIDDEN_NAME_CHARS=/[\/\\<>:"|?*\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;

/**
 * Validate a text filename against path traversal, control/bidi chars,
 * Windows reserved names, Markdown ownership (.md/.markdown), and registered extensions.
 */
export function validateTextFilename(value,formats=defaultTextFormats){
 if(typeof value!=='string')throw createLocatedError('ARTIFACT_INVALID_NAME','modules/artifact/text-engine.mjs:validateTextFilename','Filename must be a string');
 const name=value.normalize('NFC');
 if(!name||name!==name.trim()||name.length>128||name.startsWith('.')||name.includes('..')||FORBIDDEN_NAME_CHARS.test(name)||RESERVED_WINDOWS.test(name)){
  throw createLocatedError('ARTIFACT_INVALID_NAME','modules/artifact/text-engine.mjs:validateTextFilename','Filename rejected by path/character safety check','Use a plain filename with an allowed text extension');
 }
 const ext=extensionOf(name);
 if(ext==='.md'||ext==='.markdown'){
  throw createLocatedError('ARTIFACT_INVALID_NAME','modules/artifact/text-engine.mjs:validateTextFilename','Markdown files belong to artifact md commands','Use artifact md create for .md files');
 }
 if(!ext||!formats.has(ext)){
  throw createLocatedError('ARTIFACT_UNSUPPORTED_EXTENSION','modules/artifact/text-engine.mjs:validateTextFilename',`Unsupported text extension: ${ext||'(none)'}`,'Use a supported plain text extension such as .txt, .cpp, .py, or .json');
 }
 return name;
}

export function isValidTextAttachment(file,formats=defaultTextFormats){
 if(!file||typeof file.name!=='string')return false;
 if(!Number.isSafeInteger(file.size)||file.size<0||file.size>TEXT_PLUGIN_POLICY.maxFileBytes)return false;
 const ext=extensionOf(file.name);
 if(!ext||ext==='.md'||ext==='.markdown')return false;
 return formats.has(ext);
}

/**
 * Strictly validate UTF-8 text string or Uint8Array.
 */
export function encodeValidUtf8(input,maxBytes=TEXT_PLUGIN_POLICY.maxFileBytes){
 if(input instanceof Uint8Array){
  if(input.byteLength>maxBytes){
   throw createLocatedError('ARTIFACT_TOO_LARGE','modules/artifact/text-engine.mjs:encodeValidUtf8',`Payload exceeds ${maxBytes} bytes`);
  }
  if(input.includes(0)){
   throw createLocatedError('TEXT_INVALID_UTF8','modules/artifact/text-engine.mjs:encodeValidUtf8','Text payload must not contain NUL bytes');
  }
  try{decStrict.decode(input);}catch{
   throw createLocatedError('TEXT_INVALID_UTF8','modules/artifact/text-engine.mjs:encodeValidUtf8','Invalid UTF-8 byte sequence','Ensure content is valid UTF-8');
  }
  return input.slice();
 }
 if(typeof input!=='string'){
  throw createLocatedError('ARTIFACT_CONTENT_REQUIRED','modules/artifact/text-engine.mjs:encodeValidUtf8','Text content must be a string or Uint8Array');
 }
 if(input.includes('\0')||/[\uD800-\uDFFF]/u.test(input)){
  throw createLocatedError('TEXT_INVALID_UTF8','modules/artifact/text-engine.mjs:encodeValidUtf8','Text contains NUL or unpaired UTF-16 surrogate');
 }
 // Quick upper bound before encoding
 if(input.length>maxBytes){
  throw createLocatedError('ARTIFACT_TOO_LARGE','modules/artifact/text-engine.mjs:encodeValidUtf8',`Payload exceeds ${maxBytes} bytes`);
 }
 const bytes=enc.encode(input);
 if(bytes.byteLength>maxBytes){
  throw createLocatedError('ARTIFACT_TOO_LARGE','modules/artifact/text-engine.mjs:encodeValidUtf8',`Payload exceeds ${maxBytes} bytes`);
 }
 return bytes;
}

/**
 * Select storage strategy from MainCore thresholds (PRD §3.3).
 */
export function selectStorageMode(byteLength,policy=TEXT_PLUGIN_POLICY){
 if(byteLength<=policy.directBlobMaxBytes)return 'DIRECT_BLOB';
 if(byteLength<=policy.streamThresholdBytes)return 'CHUNK_MANIFEST';
 return 'STREAM_MANIFEST';
}

export function sha256Hex(bytes){
 return sha256(bytes);
}

/**
 * Compute full-file streaming SHA-256 across ordered chunk byte arrays without
 * concatenating the entire file into a single contiguous buffer (PRD §3.3).
 */
export function computeFullStreamSha256(chunkArray){
 const hasher=sha256.create();
 let total=0;
 for(const part of chunkArray){
  hasher.update(part);
  total+=part.byteLength;
 }
 return {size:total,sha256:hasher.hex()};
}

/**
 * Safe UTF-8 byte-range slicing (PRD §3.1).
 * offset and length are defined in BYTES. If offset or offset+length falls in the
 * middle of a multi-byte UTF-8 sequence, the slice boundaries are adjusted outward/inward
 * so a complete codepoint is never split into corrupted replacement chars.
 */
function isUtf8Continuation(byte){return (byte&0xc0)===0x80;}

export function sliceUtf8Bytes(bytes,offset,length,maxRange=TEXT_PLUGIN_POLICY.maxReadRangeBytes){
 if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(length)||length<0){
  throw createLocatedError('ARTIFACT_INVALID_RANGE','modules/artifact/text-engine.mjs:sliceUtf8Bytes','offset and length must be non-negative safe integers');
 }
 if(length>maxRange){
  throw createLocatedError('TEXT_RANGE_LIMIT','modules/artifact/text-engine.mjs:sliceUtf8Bytes',`Requested range exceeds limit of ${maxRange} bytes`,`Request at most ${maxRange} bytes per read-range call`);
 }
 const size=bytes.byteLength;
 if(offset>=size||length===0){
  return Object.freeze({offset:Math.min(offset,size),length:0,total_size:size,adjusted:false,text:'',bytes:new Uint8Array(0)});
 }
 let start=offset;
 let end=Math.min(size,offset+length);
 let adjusted=false;
 // Move start back past any continuation bytes so we start at a codepoint leader.
 while(start>0&&isUtf8Continuation(bytes[start])){start--;adjusted=true;}
 // If end sits inside a multi-byte codepoint, pull back to the leader byte so we never cut it.
 if(end<size&&isUtf8Continuation(bytes[end])){
  while(end>start&&isUtf8Continuation(bytes[end]))end--;
  adjusted=true;
 }
 const slice=bytes.subarray(start,end);
 const text=decStrict.decode(slice);
 return Object.freeze({offset:start,length:slice.byteLength,total_size:size,adjusted,text,bytes:slice.slice()});
}

/**
 * Split a Uint8Array into immutable content-addressed chunks and build a Manifest.
 * Stores chunk bytes in the provided Map/object chunkStore (Copy-on-Write).
 */
export function buildChunkManifest({
 artifactId,
 filename,
 revision=0,
 version=0,
 bytes,
 chunkStore,
 chunkBytes=TEXT_PLUGIN_POLICY.chunkBytes,
 policy=TEXT_PLUGIN_POLICY,
}){
 const chunks=[];
 const hasher=sha256.create();
 let offset=0,index=0;
 while(offset<bytes.byteLength){
  const slice=bytes.subarray(offset,Math.min(bytes.byteLength,offset+chunkBytes));
  const chunkHash=sha256Hex(slice);
  hasher.update(slice);
  if(chunkStore&&!chunkStore.has(chunkHash))chunkStore.set(chunkHash,slice.slice());
  chunks.push(Object.freeze({index,offset,length:slice.byteLength,sha256:chunkHash,version}));
  offset+=slice.byteLength;
  index++;
 }
 const fullSha=hasher.hex();
 return Object.freeze({
  schema:policy.schemaVersion,
  artifact_id:artifactId,
  kind:'text',
  filename,
  encoding:'utf-8',
  storage_mode:selectStorageMode(bytes.byteLength,policy),
  revision,
  version,
  size:bytes.byteLength,
  chunk_bytes:chunkBytes,
  sha256:fullSha,
  sha256_state:'VERIFIED',
  chunks:Object.freeze(chunks),
 });
}

/**
 * Incremental chunk append (PRD-15).
 * Only hashes and writes the newly appended tail (plus the partial last chunk if
 * smaller than chunkBytes), making k equal appends O(ck) instead of O(ck²).
 * Marks sha256_state='DEFERRED' until full-file streaming SHA-256 runs at validate/commit.
 */
export function appendToManifest({
 manifest,
 appendBytes,
 chunkStore,
 revision,
 chunkBytes=TEXT_PLUGIN_POLICY.chunkBytes,
 policy=TEXT_PLUGIN_POLICY,
}){
 if(appendBytes.byteLength===0){
  return Object.freeze({...manifest,revision});
 }
 const nextChunks=manifest.chunks.slice();
 let cursor=0;
 // If the previous last chunk is smaller than chunkBytes, coalesce into a new CoW chunk
 // without mutating the old chunk entry in chunkStore.
 if(nextChunks.length>0){
  const last=nextChunks[nextChunks.length-1];
  if(last.length<chunkBytes){
   const prevBytes=chunkStore.get(last.sha256);
   if(!prevBytes)throw createLocatedError('TEXT_CHUNK_MISSING','modules/artifact/text-engine.mjs:appendToManifest',`Missing chunk ${last.sha256} during append`);
   if(prevBytes.byteLength!==last.length||sha256Hex(prevBytes)!==last.sha256)throw createLocatedError('TEXT_CHUNK_CORRUPT','modules/artifact/text-engine.mjs:appendToManifest','Current tail integrity mismatch');
   const take=Math.min(chunkBytes-last.length,appendBytes.byteLength);
   const merged=new Uint8Array(last.length+take);
   merged.set(prevBytes,0);
   merged.set(appendBytes.subarray(0,take),last.length);
   const mergedHash=sha256Hex(merged);
   if(!chunkStore.has(mergedHash))chunkStore.set(mergedHash,merged);
   nextChunks[nextChunks.length-1]=Object.freeze({index:last.index,offset:last.offset,length:merged.byteLength,sha256:mergedHash,version:manifest.version});
   cursor=take;
  }
 }
 let offset=manifest.size+cursor;
 while(cursor<appendBytes.byteLength){
  const slice=appendBytes.subarray(cursor,Math.min(appendBytes.byteLength,cursor+chunkBytes));
  const hash=sha256Hex(slice);
  if(!chunkStore.has(hash))chunkStore.set(hash,slice.slice());
  nextChunks.push(Object.freeze({index:nextChunks.length,offset,length:slice.byteLength,sha256:hash,version:manifest.version}));
  offset+=slice.byteLength;
  cursor+=slice.byteLength;
 }
 const nextSize=manifest.size+appendBytes.byteLength;
 return Object.freeze({
  ...manifest,
  revision,
  size:nextSize,
  storage_mode:selectStorageMode(nextSize,policy),
  sha256:null,
  sha256_state:'DEFERRED',
  chunks:Object.freeze(nextChunks),
 });
}

/**
 * Standard 01.3 / 01.5 — Reconstruct exact bytes from a Manifest and chunk collection.
 * Tolerates arbitrary arrival order; rejects missing, duplicate, wrong-version,
 * wrong-length, or hash-mismatched chunks.
 */
export function reconstructFromManifest(manifest,chunkEntries,{expectedVersion=null,verifyFullSha=true}={}){
 if(!manifest||manifest.schema!==TEXT_PLUGIN_POLICY.schemaVersion||!Array.isArray(manifest.chunks)){
  throw createLocatedError('TEXT_MANIFEST_INVALID','modules/artifact/text-engine.mjs:reconstructFromManifest','Invalid chunk manifest schema');
 }
 if(expectedVersion!==null&&manifest.version!==expectedVersion){
  throw createLocatedError('ARTIFACT_VERSION_CONFLICT','modules/artifact/text-engine.mjs:reconstructFromManifest',`Manifest version ${manifest.version} does not match expected ${expectedVersion}`);
 }
 const lookup=new Map();
 for(const entry of chunkEntries){
  if(!entry||!Number.isInteger(entry.index))continue;
  if(lookup.has(entry.index)){
   throw createLocatedError('TEXT_CHUNK_DUPLICATE','modules/artifact/text-engine.mjs:reconstructFromManifest',`Duplicate chunk index ${entry.index}`,'Deduplicate chunks and verify against manifest');
  }
  if(entry.version!==undefined&&entry.version!==manifest.version){
   throw createLocatedError('TEXT_CHUNK_VERSION_MISMATCH','modules/artifact/text-engine.mjs:reconstructFromManifest',`Chunk ${entry.index} version ${entry.version} != manifest version ${manifest.version}`);
  }
  lookup.set(entry.index,entry);
 }
 const ordered=manifest.chunks.slice().sort((a,b)=>a.index-b.index);
 const output=new Uint8Array(manifest.size);
 const hasher=sha256.create();
 let expectedOffset=0;
 for(let i=0;i<ordered.length;i++){
  const meta=ordered[i];
  if(meta.index!==i||meta.offset!==expectedOffset){
   throw createLocatedError('TEXT_MANIFEST_GAP','modules/artifact/text-engine.mjs:reconstructFromManifest',`Chunk ordering/offset mismatch at index ${i}`);
  }
  const found=lookup.get(meta.index);
  if(!found||!(found.bytes instanceof Uint8Array)){
   throw createLocatedError('TEXT_CHUNK_MISSING','modules/artifact/text-engine.mjs:reconstructFromManifest',`Missing chunk index ${meta.index}`,'Re-fetch missing chunk before rebuilding');
  }
  if(found.bytes.byteLength!==meta.length){
   throw createLocatedError('TEXT_CHUNK_LENGTH_MISMATCH','modules/artifact/text-engine.mjs:reconstructFromManifest',`Chunk ${meta.index} length ${found.bytes.byteLength} != expected ${meta.length}`);
  }
  const actualHash=sha256Hex(found.bytes);
  if(actualHash!==meta.sha256){
   throw createLocatedError('TEXT_CHUNK_CORRUPT','modules/artifact/text-engine.mjs:reconstructFromManifest',`Chunk ${meta.index} SHA-256 mismatch`,'Restore uncorrupted chunk from replica');
  }
  output.set(found.bytes,expectedOffset);
  hasher.update(found.bytes);
  expectedOffset+=meta.length;
 }
 if(expectedOffset!==manifest.size){
  throw createLocatedError('TEXT_SIZE_MISMATCH','modules/artifact/text-engine.mjs:reconstructFromManifest',`Reconstructed size ${expectedOffset} != manifest size ${manifest.size}`);
 }
 const fullSha=hasher.hex();
 if(verifyFullSha&&manifest.sha256_state==='VERIFIED'&&manifest.sha256&&fullSha!==manifest.sha256){
  throw createLocatedError('TEXT_SHA256_MISMATCH','modules/artifact/text-engine.mjs:reconstructFromManifest','Full-file SHA-256 mismatch after reconstruction');
 }
 return Object.freeze({bytes:output,sha256:fullSha,size:expectedOffset});
}

// Native export: verify bounded blocks and full SHA without constructing a
// contiguous Uint8Array or decoding the entire document to a JS string.
export function verifiedManifestBlob(manifest,chunkStore,mimeType,guard=()=>{}){
 if(!manifest||manifest.schema!==TEXT_PLUGIN_POLICY.schemaVersion||!Array.isArray(manifest.chunks)||manifest.sha256_state!=='VERIFIED')throw createLocatedError('TEXT_MANIFEST_INVALID','modules/artifact/text-engine.mjs:verifiedManifestBlob','Unverified export manifest');
 const parts=[],hash=sha256.create();let offset=0;
 for(const [index,c] of manifest.chunks.entries()){
  guard();
  if(c.index!==index||c.offset!==offset||c.version!==manifest.version||!Number.isSafeInteger(c.length)||c.length<1||c.length>manifest.chunk_bytes)throw createLocatedError('TEXT_MANIFEST_GAP','modules/artifact/text-engine.mjs:verifiedManifestBlob','Invalid export manifest layout');
  const bytes=chunkStore.get(c.sha256);
  if(!bytes||bytes.length!==c.length)throw createLocatedError('TEXT_CHUNK_MISSING','modules/artifact/text-engine.mjs:verifiedManifestBlob','Export chunk missing');
  if(sha256Hex(bytes)!==c.sha256)throw createLocatedError('TEXT_CHUNK_CORRUPT','modules/artifact/text-engine.mjs:verifiedManifestBlob','Export chunk hash mismatch');
  hash.update(bytes);parts.push(new Blob([bytes]));offset+=c.length;
 }
 guard();if(offset!==manifest.size||hash.hex()!==manifest.sha256)throw createLocatedError('TEXT_SHA256_MISMATCH','modules/artifact/text-engine.mjs:verifiedManifestBlob','Export hash or size mismatch');
 return new Blob(parts,{type:mimeType});
}

/**
 * Verify a manifest against chunkStore and return a fully hashed Manifest (for validate/commit).
 */
export function verifyAndSealManifest(manifest,chunkStore){
 const entries=manifest.chunks.map(c=>({index:c.index,version:c.version,bytes:chunkStore.get(c.sha256)}));
 const rebuilt=reconstructFromManifest(manifest,entries,{verifyFullSha:true});
 return {
  bytes:rebuilt.bytes,
  text:decStrict.decode(rebuilt.bytes),
  manifest:Object.freeze({...manifest,sha256:rebuilt.sha256,sha256_state:'VERIFIED'}),
 };
}

/**
 * Read a bounded byte range directly from chunkStore without loading untouched chunks.
 */
export function readManifestRange(manifest,chunkStore,offset,length,maxRange=TEXT_PLUGIN_POLICY.maxReadRangeBytes){
 if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(length)||length<0){
  throw createLocatedError('ARTIFACT_INVALID_RANGE','modules/artifact/text-engine.mjs:readManifestRange','offset and length must be non-negative safe integers');
 }
 if(length>maxRange){
  throw createLocatedError('TEXT_RANGE_LIMIT','modules/artifact/text-engine.mjs:readManifestRange',`Requested range exceeds ${maxRange} bytes`);
 }
 const size=manifest.size;
 if(offset>=size||length===0){
  return Object.freeze({offset:Math.min(offset,size),length:0,total_size:size,adjusted:false,text:'',chunks_read:0});
 }
 // Metadata must describe every byte exactly once, even when only a small
 // range is needed. A missing span must never be returned as zero-filled text.
 if(manifest.schema!==TEXT_PLUGIN_POLICY.schemaVersion||!Array.isArray(manifest.chunks))throw createLocatedError('TEXT_MANIFEST_INVALID','modules/artifact/text-engine.mjs:readManifestRange','Invalid manifest');
 let covered=0;for(const [index,chunk] of manifest.chunks.entries()){
  if(chunk.index!==index||chunk.offset!==covered||!Number.isSafeInteger(chunk.length)||chunk.length<1||chunk.length>manifest.chunk_bytes||chunk.version!==manifest.version||!(/^[0-9a-f]{64}$/).test(chunk.sha256))throw createLocatedError('TEXT_MANIFEST_GAP','modules/artifact/text-engine.mjs:readManifestRange','Incomplete or invalid range manifest');
  covered+=chunk.length;
 }
 if(covered!==size)throw createLocatedError('TEXT_SIZE_MISMATCH','modules/artifact/text-engine.mjs:readManifestRange','Manifest size mismatch');
 // Expand slightly by up to 3 bytes on either side so multi-byte UTF-8 boundaries stay clean.
 const fetchStart=Math.max(0,offset-3);
 const fetchEnd=Math.min(size,offset+length+3);
 const window=new Uint8Array(fetchEnd-fetchStart);
 let chunksRead=0;
 for(const meta of manifest.chunks){
  const cEnd=meta.offset+meta.length;
  if(cEnd<=fetchStart||meta.offset>=fetchEnd)continue;
  const bytes=chunkStore.get(meta.sha256);
  if(!bytes||bytes.byteLength!==meta.length){
   throw createLocatedError('TEXT_CHUNK_MISSING','modules/artifact/text-engine.mjs:readManifestRange',`Missing chunk ${meta.index}`);
  }
  if(sha256Hex(bytes)!==meta.sha256)throw createLocatedError('TEXT_CHUNK_CORRUPT','modules/artifact/text-engine.mjs:readManifestRange','Chunk hash mismatch');
  const lo=Math.max(fetchStart,meta.offset);
  const hi=Math.min(fetchEnd,cEnd);
  window.set(bytes.subarray(lo-meta.offset,hi-meta.offset),lo-fetchStart);
  chunksRead++;
 }
 const localOffset=offset-fetchStart;
 const localLength=Math.min(length,size-offset);
 const sliced=sliceUtf8Bytes(window,localOffset,localLength,maxRange+6);
 return Object.freeze({
  offset:fetchStart+sliced.offset,
  length:sliced.length,
  total_size:size,
  adjusted:sliced.adjusted,
  text:sliced.text,
  chunks_read:chunksRead,
 });
}

/**
 * Copy-on-Write byte-range patch (PRD-14 & PRD-19).
 * Leaves the input manifest and all previously referenced chunk blobs intact.
 */
export function patchManifestBytes({manifest,chunkStore,offset,deleteLength,insertBytes,revision,chunkBytes=TEXT_PLUGIN_POLICY.chunkBytes}){
 if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(deleteLength)||deleteLength<0){
  throw createLocatedError('ARTIFACT_INVALID_RANGE','modules/artifact/text-engine.mjs:patchManifestBytes','offset and delete-length must be non-negative safe integers');
 }
 if(offset+deleteLength>manifest.size){
  throw createLocatedError('ARTIFACT_INVALID_RANGE','modules/artifact/text-engine.mjs:patchManifestBytes','Patch range exceeds document size');
 }
 const original=reconstructFromManifest(manifest,manifest.chunks.map(c=>({index:c.index,version:c.version,bytes:chunkStore.get(c.sha256)})),{verifyFullSha:true}).bytes;
 const nextSize=original.byteLength-deleteLength+insertBytes.byteLength;
 if(nextSize>TEXT_PLUGIN_POLICY.maxFileBytes){
  throw createLocatedError('ARTIFACT_TOO_LARGE','modules/artifact/text-engine.mjs:patchManifestBytes',`Patched document exceeds ${TEXT_PLUGIN_POLICY.maxFileBytes} bytes`);
 }
 const merged=new Uint8Array(nextSize);
 merged.set(original.subarray(0,offset),0);
 merged.set(insertBytes,offset);
 merged.set(original.subarray(offset+deleteLength),offset+insertBytes.byteLength);
 // Strict UTF-8 check after splicing so patch never corrupts multi-byte characters.
 try{decStrict.decode(merged);}catch{
  throw createLocatedError('TEXT_INVALID_UTF8','modules/artifact/text-engine.mjs:patchManifestBytes','Patch would split a multi-byte UTF-8 character','Align patch offset and delete-length to UTF-8 codepoint boundaries');
 }
 return buildChunkManifest({
  artifactId:manifest.artifact_id,
  filename:manifest.filename,
  revision,
  version:manifest.version,
  bytes:merged,
  chunkStore,
  chunkBytes,
 });
}

/**
 * Safe reference-counted Chunk GC (PRD-42).
 * Never deletes any chunk hash still referenced by any live draft, commit, or
 * historical version manifest passed in activeManifests.
 */
export function collectUnreferencedChunks(chunkStore,activeManifests,{dryRun=false}={}){
 const referenced=new Set();
 for(const manifest of activeManifests){
  if(!manifest?.chunks)continue;
  for(const chunk of manifest.chunks)referenced.add(chunk.sha256);
 }
 const removed=[];
 for(const hash of [...chunkStore.keys()]){
  if(!referenced.has(hash)){
   removed.push(hash);
   if(!dryRun)chunkStore.delete(hash);
  }
 }
 return Object.freeze({
  referenced_count:referenced.size,
  removed_count:removed.length,
  removed_hashes:Object.freeze(removed),
  dry_run:Boolean(dryRun),
 });
}

/**
 * Standard 09 — Fast Path vs Transpiler adapter between Text records and Chat attachments.
 * Prohibits silent truncation or fabricated fields.
 */
export function transpileToAttachmentModel(record,{maxBytes=TEXT_PLUGIN_POLICY.maxFileBytes,allowLossy=false}={}){
 if(!record||typeof record.name!=='string'||typeof record.text!=='string'){
  throw createLocatedError('TRANSPILER_INVALID_INPUT','modules/artifact/text-engine.mjs:transpileToAttachmentModel','Missing required name/text fields');
 }
 const bytes=encodeValidUtf8(record.text,Number.MAX_SAFE_INTEGER);
 if(bytes.byteLength>maxBytes&&!allowLossy){
  throw createLocatedError('TRANSPILER_LOSSY_REJECTED','modules/artifact/text-engine.mjs:transpileToAttachmentModel','Attachment exceeds target byte limit; refusing silent truncation');
 }
 const security=inspectTextSecurity(record.name,record.text);
 return Object.freeze({
  mode:'FAST_PATH',
  lossy:false,
  name:record.name,
  mimeType:record.mimeType||defaultTextFormats.mimeFor(record.name),
  size:bytes.byteLength,
  sha256:record.sha256||sha256Hex(bytes),
  security,
  bytes,
 });
}

/**
 * Standard 10 — Plugin lifecycle controller ("design uninstall before install").
 * Supports install, register, enable, pause, disable, unregister, uninstall, replace, restore.
 * Uninstalling drains active work and NEVER deletes user data.
 */
const LIFECYCLE_STATES=new Set(['UNINSTALLED','INSTALLED','REGISTERED','ENABLED','PAUSED','DISABLED']);
export function createPluginLifecycleController({pluginId='text',version='1.3.0'}={}){
 let state='UNINSTALLED',activeTasks=0,installedVersion=version;
 const history=[];
 const record=(action,next)=>history.push(Object.freeze({action,from:state,to:next,version:installedVersion,at:new Date().toISOString()}));
 const transition=(action,allowedFrom,next)=>{
  if(!allowedFrom.includes(state)){
   throw createLocatedError('PLUGIN_INVALID_TRANSITION','modules/artifact/text-engine.mjs:lifecycle',`Cannot ${action} plugin ${pluginId} from state ${state}`);
  }
  record(action,next);
  state=next;
  return state;
 };
 return Object.freeze({
  pluginId,
  getState:()=>state,
  getVersion:()=>installedVersion,
  getActiveTasks:()=>activeTasks,
  getHistory:()=>Object.freeze([...history]),
  acceptsNewWork:()=>state==='ENABLED',
  beginTask(){
   if(state!=='ENABLED')throw createLocatedError('PLUGIN_UNAVAILABLE','modules/artifact/text-engine.mjs:beginTask',`Plugin ${pluginId} is ${state}`);
   activeTasks++;
   let ended=false;
   return ()=>{if(!ended){ended=true;activeTasks=Math.max(0,activeTasks-1);}};
  },
  install:()=>transition('install',['UNINSTALLED'],'INSTALLED'),
  register:()=>transition('register',['INSTALLED'],'REGISTERED'),
  enable:()=>transition('enable',['REGISTERED','PAUSED','DISABLED'],'ENABLED'),
  pause:()=>transition('pause',['ENABLED'],'PAUSED'),
  disable:()=>transition('disable',['ENABLED','PAUSED','REGISTERED'],'DISABLED'),
  unregister:()=>transition('unregister',['DISABLED','REGISTERED'],'INSTALLED'),
  uninstall(){
   if(activeTasks>0){
    throw createLocatedError('PLUGIN_BUSY','modules/artifact/text-engine.mjs:uninstall',`Cannot uninstall ${pluginId} with ${activeTasks} active task(s)`);
   }
   transition('uninstall',['INSTALLED','DISABLED','REGISTERED','PAUSED'],'UNINSTALLED');
   return Object.freeze({state,user_data_deleted:false});
  },
  replace(nextVersion){
   if(activeTasks>0)throw createLocatedError('PLUGIN_BUSY','modules/artifact/text-engine.mjs:replace',`Cannot replace ${pluginId} while ${activeTasks} active task(s) running`);
   const prev=state;
   installedVersion=String(nextVersion);
   record('replace',prev);
   return Object.freeze({state,version:installedVersion,user_data_deleted:false});
  },
  restore(){
   if(!LIFECYCLE_STATES.has(state))throw createLocatedError('PLUGIN_INVALID_STATE','modules/artifact/text-engine.mjs:restore','Corrupt plugin lifecycle state');
   return transition('restore',['UNINSTALLED','DISABLED','PAUSED'],'ENABLED');
  },
 });
}
