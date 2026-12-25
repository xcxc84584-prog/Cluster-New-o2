import {EXTENSION_POLICY} from '../core/ai-main-core.mjs';
import {extError} from './api-registry.mjs';

const decoder=new TextDecoder('utf-8',{fatal:false});
const crcTable=Uint32Array.from({length:256},(_,v)=>{
 for(let b=0;b<8;b++)v=(v>>>1)^(v&1?0xedb88320:0);
 return v>>>0;
});

function crc32(bytes){
 let crc=0xffffffff;
 for(let i=0;i<bytes.length;i++)crc=(crc>>>8)^crcTable[(crc^bytes[i])&255];
 return (~crc)>>>0;
}

const MIME_MAP={
 '.html':'text/html; charset=utf-8',
 '.htm':'text/html; charset=utf-8',
 '.css':'text/css; charset=utf-8',
 '.js':'text/javascript; charset=utf-8',
 '.mjs':'text/javascript; charset=utf-8',
 '.json':'application/json; charset=utf-8',
 '.svg':'image/svg+xml',
 '.png':'image/png',
 '.jpg':'image/jpeg',
 '.jpeg':'image/jpeg',
 '.webp':'image/webp',
 '.gif':'image/gif',
 '.ico':'image/x-icon',
 '.woff2':'font/woff2',
 '.woff':'font/woff',
 '.ttf':'font/ttf',
 '.txt':'text/plain; charset=utf-8',
 '.md':'text/markdown; charset=utf-8',
};

export function extensionOf(path){
 const i=path.lastIndexOf('.');
 return i>=0?path.slice(i).toLowerCase():'';
}

export function mimeForPath(path){
 return MIME_MAP[extensionOf(path)]||'application/octet-stream';
}

export async function sha256Hex(bytes){
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}

async function toBytes(input){
 if(input instanceof Uint8Array)return input;
 if(input instanceof ArrayBuffer)return new Uint8Array(input);
 if(ArrayBuffer.isView(input))return new Uint8Array(input.buffer,input.byteOffset,input.byteLength);
 if(typeof input?.arrayBuffer==='function')return new Uint8Array(await input.arrayBuffer());
 throw extError('INVALID_PACKAGE_INPUT','Expected Blob, File, ArrayBuffer, or Uint8Array');
}

function validateRawPath(rawPath,limits){
 if(typeof rawPath!=='string'||!rawPath.length)throw extError('INVALID_PATH','Empty file path');
 if(/[\u0000-\u001f\u007f]/.test(rawPath))throw extError('INVALID_PATH','Control character in path');
 const slash=rawPath.replace(/\\/g,'/');
 if(slash.startsWith('/')||/^[A-Za-z]:/.test(slash))throw extError('PATH_TRAVERSAL',`Absolute path rejected: ${slash}`);
 const trimmed=slash.replace(/^\.\//,'');
 const parts=trimmed.split('/');
 if(parts.some(p=>p==='..'||p===''||p==='.')){
  throw extError('PATH_TRAVERSAL',`Unsafe path segment rejected: ${slash}`);
 }
 if(trimmed.length>limits.maxPathLength)throw extError('INVALID_PATH',`Path too long: ${trimmed}`);
 if(parts.length>limits.maxPathDepth)throw extError('INVALID_PATH',`Path too deep: ${trimmed}`);
 return trimmed;
}

/**
 * Shared normalization pipeline for both ZIP and Folder imports (PRD-19, PRD-21).
 */
export async function normalizePackageFiles(rawEntries,limits=EXTENSION_POLICY){
 if(!Array.isArray(rawEntries)||!rawEntries.length)throw extError('EMPTY_PACKAGE','Package contains no files');
 const allowed=new Set(limits.allowedExtensions.map(e=>e.toLowerCase()));
 const normalized=[];
 for(const entry of rawEntries){
  const clean=validateRawPath(entry.path,limits);
  const bytes=await toBytes(entry.bytes);
  normalized.push({clean,parts:clean.split('/'),bytes});
 }
 // Strip a single common wrapper directory (e.g. "my-ext/manifest.json" -> "manifest.json").
 const firstSegs=new Set(normalized.map(e=>e.parts[0]));
 const hasNestedAll=normalized.every(e=>e.parts.length>1);
 const stripTop=firstSegs.size===1&&hasNestedAll;

 const files=new Map();
 const seenLower=new Set();
 let totalBytes=0;
 const hashPairs=[];
 for(const item of normalized){
  const finalPath=stripTop?item.parts.slice(1).join('/'):item.clean;
  if(!finalPath)throw extError('INVALID_PATH','Empty path after normalization');
  if(finalPath.length>limits.maxPathLength)throw extError('INVALID_PATH',`Path too long: ${finalPath}`);
  const depth=finalPath.split('/').length;
  if(depth>limits.maxPathDepth)throw extError('INVALID_PATH',`Path too deep: ${finalPath}`);
  const lower=finalPath.toLowerCase();
  if(seenLower.has(lower))throw extError('DUPLICATE_PATH',`Duplicate path: ${finalPath}`);
  seenLower.add(lower);
  if(files.size>=limits.maxFiles)throw extError('TOO_MANY_FILES',`Package exceeds maxFiles (${limits.maxFiles})`);
  const ext=extensionOf(finalPath);
  if(!allowed.has(ext))throw extError('DISALLOWED_FILE_TYPE',`File extension not allowed: ${finalPath}`);
  if(item.bytes.byteLength>limits.maxFileBytes)throw extError('FILE_TOO_LARGE',`File exceeds maxFileBytes: ${finalPath}`);
  totalBytes+=item.bytes.byteLength;
  if(totalBytes>limits.maxUnpackedBytes)throw extError('PACKAGE_TOO_LARGE',`Package exceeds maxUnpackedBytes (${limits.maxUnpackedBytes})`);
  const copy=item.bytes.slice();
  const sha256=await sha256Hex(copy);
  files.set(finalPath,{path:finalPath,bytes:copy,mime:mimeForPath(finalPath),size:copy.byteLength,sha256});
  hashPairs.push(`${finalPath}:${sha256}`);
 }
 const manifestFile=files.get('manifest.json');
 if(!manifestFile)throw extError('MISSING_MANIFEST','Package must contain manifest.json');
 if(manifestFile.size>limits.maxManifestBytes)throw extError('MANIFEST_TOO_LARGE','manifest.json exceeds maxManifestBytes');
 hashPairs.sort();
 const packageHash=await sha256Hex(new TextEncoder().encode(hashPairs.join('\n')));
 const manifestText=decoder.decode(manifestFile.bytes);
 return {files,manifestText,totalBytes,fileCount:files.size,packageHash};
}

async function inflateBounded(compressed,expectedSize,maxFileBytes,maxRemainingBytes,maxRatio){
 if(typeof DecompressionStream!=='function'){
  throw extError('DEFLATE_UNSUPPORTED','DecompressionStream deflate-raw is unavailable');
 }
 const ds=new DecompressionStream('deflate-raw');
 const writer=ds.writable.getWriter();
 const reader=ds.readable.getReader();
 const writePromise=writer.write(compressed).then(()=>writer.close()).catch(()=>{});
 const chunks=[];
 let total=0;
 try{
  while(true){
   const {value,done}=await reader.read();
   if(done)break;
   total+=value.byteLength;
   if(total>maxFileBytes)throw extError('FILE_TOO_LARGE','Decompressed file exceeds maxFileBytes');
   if(total>maxRemainingBytes)throw extError('PACKAGE_TOO_LARGE','Package exceeds maxUnpackedBytes');
   if(compressed.byteLength>0&&total>65536&&total/compressed.byteLength>maxRatio){
    throw extError('ZIP_BOMB_DETECTED','Compression ratio exceeds safety limit');
   }
   if(compressed.byteLength===0&&total>1024)throw extError('ZIP_BOMB_DETECTED','Invalid zero-length compressed entry');
   chunks.push(value);
  }
 }catch(err){
  try{await reader.cancel();}catch{}
  await writePromise;
  throw err?.code?err:extError('INVALID_ZIP','Failed to decompress ZIP entry');
 }
 await writePromise;
 if(expectedSize>=0&&total!==expectedSize){
  // Still verify ratio check even on mismatched headers.
  if(compressed.byteLength>0&&total/compressed.byteLength>maxRatio)throw extError('ZIP_BOMB_DETECTED','Compression ratio exceeds safety limit');
  throw extError('INVALID_ZIP','ZIP entry size mismatch');
 }
 const out=new Uint8Array(total);
 let offset=0;
 for(const c of chunks){out.set(c,offset);offset+=c.byteLength;}
 return out;
}

/**
 * Shared ZIP32 raw extraction with strict bounds, ZIP64/encryption/symlink rejection,
 * Stored + Deflate streaming ZIP-bomb defense, and CRC32 verification (PRD-07, PRD-21).
 */
export async function extractZipRawEntries(input,limits=EXTENSION_POLICY){
 const bytes=await toBytes(input);
 if(bytes.byteLength>limits.maxZipBytes)throw extError('ZIP_TOO_LARGE',`ZIP exceeds maxZipBytes (${limits.maxZipBytes})`);
 if(bytes.byteLength<22)throw extError('INVALID_ZIP','ZIP archive too small');
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 let eocd=-1;
 const minPos=Math.max(0,bytes.byteLength-65557);
 for(let i=bytes.byteLength-22;i>=minPos;i--){
  if(view.getUint32(i,true)===0x06054b50){eocd=i;break;}
 }
 if(eocd<0)throw extError('INVALID_ZIP','ZIP EOCD signature missing');
 const entryCount=view.getUint16(eocd+10,true);
 const cdSize=view.getUint32(eocd+12,true);
 const cdOffset=view.getUint32(eocd+16,true);
 if(entryCount===0xffff||cdSize===0xffffffff||cdOffset===0xffffffff){
  throw extError('ZIP_UNSUPPORTED_FORMAT','ZIP64 archives are not supported');
 }
 if(entryCount>limits.maxFiles*2)throw extError('TOO_MANY_FILES','ZIP contains too many entries');
 if(cdOffset+cdSize>bytes.byteLength)throw extError('INVALID_ZIP','ZIP central directory out of bounds');

 let ptr=cdOffset;
 let unpackedSoFar=0;
 const rawEntries=[];
 for(let i=0;i<entryCount;i++){
  if(ptr+46>bytes.byteLength||view.getUint32(ptr,true)!==0x02014b50){
   throw extError('INVALID_ZIP','Corrupt ZIP central directory header');
  }
  const flags=view.getUint16(ptr+8,true);
  const method=view.getUint16(ptr+10,true);
  const expectedCrc=view.getUint32(ptr+16,true);
  const compSize=view.getUint32(ptr+20,true);
  const uncompSize=view.getUint32(ptr+24,true);
  const nameLen=view.getUint16(ptr+28,true);
  const extraLen=view.getUint16(ptr+30,true);
  const commentLen=view.getUint16(ptr+32,true);
  const externalAttr=view.getUint32(ptr+38,true);
  const localOffset=view.getUint32(ptr+42,true);
  const nameStart=ptr+46;
  const nextPtr=nameStart+nameLen+extraLen+commentLen;
  if(nextPtr>bytes.byteLength)throw extError('INVALID_ZIP','ZIP entry metadata out of bounds');
  const rawName=decoder.decode(bytes.subarray(nameStart,nameStart+nameLen));
  ptr=nextPtr;

  if(flags&0x1)throw extError('ZIP_ENCRYPTED_UNSUPPORTED','Encrypted ZIP entries are not supported');
  const unixType=(externalAttr>>>16)&0o170000;
  if(unixType===0o120000)throw extError('UNSAFE_SYMLINK',`Symlink rejected: ${rawName}`);
  if(rawName.endsWith('/'))continue;
  if(uncompSize===0xffffffff||compSize===0xffffffff)throw extError('ZIP_UNSUPPORTED_FORMAT','ZIP64 entry rejected');
  if(uncompSize>limits.maxFileBytes)throw extError('FILE_TOO_LARGE',`Entry exceeds maxFileBytes: ${rawName}`);
  if(unpackedSoFar+uncompSize>limits.maxUnpackedBytes)throw extError('PACKAGE_TOO_LARGE','Package exceeds maxUnpackedBytes');
  if(compSize>0&&uncompSize>65536&&uncompSize/compSize>limits.maxCompressionRatio){
   throw extError('ZIP_BOMB_DETECTED',`Compression ratio exceeds limit: ${rawName}`);
  }
  if(localOffset+30>bytes.byteLength||view.getUint32(localOffset,true)!==0x04034b50){
   throw extError('INVALID_ZIP','Corrupt ZIP local file header');
  }
  const lNameLen=view.getUint16(localOffset+26,true);
  const lExtraLen=view.getUint16(localOffset+28,true);
  const dataStart=localOffset+30+lNameLen+lExtraLen;
  const dataEnd=dataStart+compSize;
  if(dataEnd>bytes.byteLength)throw extError('INVALID_ZIP','ZIP entry data out of bounds');
  const compressed=bytes.subarray(dataStart,dataEnd);
  let content;
  if(method===0){
   if(compSize!==uncompSize)throw extError('INVALID_ZIP','Stored entry size mismatch');
   content=compressed.slice();
  }else if(method===8){
   content=await inflateBounded(compressed,uncompSize,limits.maxFileBytes,limits.maxUnpackedBytes-unpackedSoFar,limits.maxCompressionRatio);
  }else{
   throw extError('ZIP_UNSUPPORTED_METHOD',`Unsupported ZIP compression method: ${method}`);
  }
  if(crc32(content)!==expectedCrc)throw extError('ZIP_CRC_MISMATCH',`CRC mismatch for ${rawName}`);
  unpackedSoFar+=content.byteLength;
  rawEntries.push({path:rawName,bytes:content});
 }
 return {rawEntries,unpackedSoFar};
}

/**
 * Parses a ZIP32 archive safely (stored method 0 + deflate method 8), with
 * streaming ZIP-bomb defense, CRC32 check, symlink/encryption rejection (PRD-17, PRD-21).
 */
export async function parseZipArchive(input,limits=EXTENSION_POLICY){
 const {rawEntries}=await extractZipRawEntries(input,limits);
 return normalizePackageFiles(rawEntries,limits);
}

/**
 * Parses a Cluster extension backup ZIP reusing the shared ZIP32 security extractor.
 * Rejects extra entries, traversal paths, CRC errors, encryption, symlinks, and ZIP bombs.
 */
export async function parseBackupZipArchive(input,limits=EXTENSION_POLICY){
 const backupLimits={
  ...limits,
  maxZipBytes:limits.maxUnpackedBytes*2,
  maxFileBytes:limits.maxUnpackedBytes*2,
  maxUnpackedBytes:limits.maxUnpackedBytes*4,
 };
 const {rawEntries}=await extractZipRawEntries(input,backupLimits);
 if(rawEntries.length!==1){
  throw extError('INVALID_BACKUP','Backup archive must contain exactly extension-backup.json');
 }
 const cleanPath=validateRawPath(rawEntries[0].path,backupLimits);
 if(cleanPath!=='extension-backup.json'){
  throw extError('INVALID_BACKUP',`Unexpected backup entry: ${cleanPath}`);
 }
 let backup;
 try{
  backup=JSON.parse(decoder.decode(rawEntries[0].bytes));
 }catch{
  throw extError('INVALID_BACKUP','Backup JSON corrupt');
 }
 return backup;
}

async function walkDirectoryHandle(handle,prefix,out,limits){
 for await (const [name,entry] of handle.entries()){
  const path=prefix?`${prefix}/${name}`:name;
  if(entry.kind==='directory'){
   if(path.split('/').length>limits.maxPathDepth)throw extError('INVALID_PATH',`Directory too deep: ${path}`);
   await walkDirectoryHandle(entry,path,out,limits);
  }else if(entry.kind==='file'){
   if(out.length>=limits.maxFiles*2)throw extError('TOO_MANY_FILES','Folder contains too many files');
   const file=await entry.getFile();
   if(file.size>limits.maxFileBytes)throw extError('FILE_TOO_LARGE',`File exceeds maxFileBytes: ${path}`);
   out.push({path,bytes:new Uint8Array(await file.arrayBuffer())});
  }
 }
}

/**
 * Reads a FileList/Array of Files (webkitdirectory) or FileSystemDirectoryHandle (PRD-18).
 */
export async function readFolderEntries(source,limits=EXTENSION_POLICY){
 const rawEntries=[];
 if(source&&typeof source.entries==='function'&&source.kind==='directory'){
  await walkDirectoryHandle(source,'',rawEntries,limits);
 }else if(source&&typeof source.length==='number'){
  let total=0;
  for(let i=0;i<source.length;i++){
   const file=source[i];
   if(!file)continue;
   if(rawEntries.length>=limits.maxFiles*2)throw extError('TOO_MANY_FILES','Folder contains too many files');
   const path=file.webkitRelativePath||file.relativePath||file.name;
   if(file.size>limits.maxFileBytes)throw extError('FILE_TOO_LARGE',`File exceeds maxFileBytes: ${path}`);
   total+=file.size;
   if(total>limits.maxUnpackedBytes)throw extError('PACKAGE_TOO_LARGE','Folder exceeds maxUnpackedBytes');
   rawEntries.push({path,bytes:new Uint8Array(await file.arrayBuffer())});
  }
 }else{
  throw extError('INVALID_FOLDER_INPUT','Unsupported folder input');
 }
 return normalizePackageFiles(rawEntries,limits);
}
