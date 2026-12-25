// Binary image transport, independent of the legacy JSON envelope. Keeps
// Provider metadata bounded, streams base64 decoding, and verifies every
// transport chunk plus the full image before returning any attachment.
import {IMAGINE_WEB_POLICY as policy} from '../core/ai-main-core.mjs';
import {createLocatedError} from '../artifact/text-security.mjs';
import {validateImageMetadata} from './image-validator.mjs';
import {safeMediaType,safePath,safeFieldName,sanitizeStreamDiagnostic} from './stream-diagnostic.mjs';
export {sanitizeStreamDiagnostic} from './stream-diagnostic.mjs';

export const IMAGINE_STREAM_TYPE='application/x-cluster-imagine-stream';
const chunkSize=policy.imagineStreamChunkBytes,maxMeta=policy.imagineStreamMetadataBytes,maxBatch=policy.imagineStreamBatchBytes,maxEditState=policy.imagineStreamEditStateBytes;
const utf8=new TextEncoder(),text=()=>new TextDecoder('utf-8',{fatal:true});
const fail=(reason,extra=null)=>{
 const details=sanitizeStreamDiagnostic(extra)||{};
 return createLocatedError('IMAGINE_INVALID_RESPONSE','modules/imagine/image-stream.mjs',reason,null,{
  diagnostic:{code:'IMAGINE_INVALID_RESPONSE',stage:'PROVIDER_RESPONSE',reason_code:reason,provider_request_submitted:true,retryable:false,...details}
 });
};
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const hash=async bytes=>new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
const u32=n=>{const a=new Uint8Array(4);new DataView(a.buffer).setUint32(0,n);return a};
const readU32=a=>new DataView(a.buffer,a.byteOffset,4).getUint32(0);
const positive=n=>Number.isSafeInteger(n)&&n>0;
const safeUsage=u=>({tokens:Number.isSafeInteger(u?.tokens)&&u.tokens>=0?u.tokens:null,provider:'openai',model:policy.imagineModels.includes(u?.model)?u.model:null,...(Number.isFinite(u?.preflight_ms)&&u.preflight_ms>=0?{preflight_ms:u.preflight_ms}:{})});
const safeTiming=t=>Object.fromEntries(['provider_ms','validate_ms','storage_ms'].filter(k=>Number.isFinite(t?.[k])&&t[k]>=0).map(k=>[k,t[k]]));
const isJsonWs=c=>c===' '||c==='\t'||c==='\n'||c==='\r';
const isJsonMediaType=raw=>{
 const mt=safeMediaType(raw);
 return !mt||mt==='application/json'||mt.endsWith('+json');
};
function utf8BytesOfCharCode(code){
 if(code<0x80)return 1;
 if(code<0x800)return 2;
 if(code>=0xd800&&code<=0xdbff)return 4; // high surrogate counted with pair
 if(code>=0xdc00&&code<=0xdfff)return 0; // low surrogate already accounted for
 return 3;
}
function utf8BytesOfString(s){
 let n=0;
 for(let i=0;i<s.length;i++)n+=utf8BytesOfCharCode(s.charCodeAt(i));
 return n;
}

// Strict canonical base64, including pad bits. Decode bounded blocks so a
// large provider b64_json string never needs to be materialized in full.
function decodeBlock(value,final){
 if(!value.length||value.length%4||!(/^[A-Za-z0-9+/]+={0,2}$/.test(value))||(!final&&value.includes('=')))throw fail('INVALID_BASE64');
 const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
 if(value.endsWith('==')&&(alphabet.indexOf(value.at(-3))&15)||value.endsWith('=')&&!value.endsWith('==')&&(alphabet.indexOf(value.at(-2))&3))throw fail('INVALID_BASE64');
 try{
  if(typeof Uint8Array.fromBase64==='function')return Uint8Array.fromBase64(value,{lastChunkHandling:'strict'});
  const str=atob(value),out=new Uint8Array(str.length);
  for(let i=0;i<str.length;i++)out[i]=str.charCodeAt(i);
  return out;
 }catch{throw fail('INVALID_BASE64')}
}
function validateFraming(bytes,meta){
 const end=bytes.length;
 if(meta.format==='png'&&![0,0,0,0,73,69,78,68,174,66,96,130].every((b,i)=>bytes[end-12+i]===b)||
    meta.format==='jpeg'&&(bytes[end-2]!==255||bytes[end-1]!==217)||
    meta.format==='webp'&&(new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(4,true)+8!==end))throw fail('INVALID_IMAGE_BYTES');
}
export async function verifiedImage(bytes,expectedFormat){
 let meta;try{meta=validateImageMetadata(bytes);validateFraming(bytes,meta)}catch(e){if(e?.diagnostic)throw e;throw fail('INVALID_IMAGE_BYTES')}
 if(expectedFormat&&meta.format!==expectedFormat)throw fail('FORMAT_MISMATCH');
 return {bytes,meta:Object.freeze({...meta,sha256:hex(await hash(bytes))})};
}

// Strict stack-based incremental JSON parser. Recognizes canonical b64_json
// ONLY at JSON structural path $.data[i].b64_json (including escaped property
// names), meters non-image metadata in exact UTF-8 bytes, detects duplicate
// image properties / URL-only responses / unexpected media types, and emits
// safe structural diagnostics without raw image bytes, base64, prompts or keys.
export async function decodeProviderImageStream(response,signal,expectedCount){
 const mediaType=safeMediaType(response?.headers?.get?.('content-type'));
 const httpStatus=Number.isSafeInteger(response?.status)?response.status:null;
 let seen=0,metaBytes=0,imageFields=0,discardedEditStateBytes=0;
 const fieldMap=new Map();
 const fieldOrder=[];
 const trackField=(path,type,byteDelta)=>{
  const sp=safePath(path);
  let entry=fieldMap.get(sp);
  if(!entry){
   if(fieldOrder.length>=16)return;
   entry={path:sp,type,bytes:0};
   fieldMap.set(sp,entry);
   fieldOrder.push(entry);
  }else if(type&&type!=='unknown'){
   entry.type=type;
  }
  entry.bytes+=byteDelta;
 };
 const diag=(phase,extra={})=>({
  phase,
  ...(mediaType?{media_type:mediaType}:{}),
  ...(httpStatus!==null?{http_status:httpStatus}:{}),
  bytes_read:seen,
  meta_bytes:metaBytes,
  image_fields:imageFields,
   discarded_edit_state_bytes:discardedEditStateBytes,
  field_summary:fieldOrder.slice(0,16).map(e=>({path:e.path,type:e.type,bytes:e.bytes})),
  ...extra,
 });
 if(!isJsonMediaType(response?.headers?.get?.('content-type'))){
  try{await response?.body?.cancel?.()}catch{}
  throw fail('PROVIDER_UNEXPECTED_CONTENT_TYPE',diag('PROVIDER_HEADERS'));
 }
 const reader=response.body?.getReader();if(!reader)throw fail('RESPONSE_BODY_MISSING',diag('PROVIDER_HEADERS'));
 const onAbort=()=>{void reader.cancel(signal?.reason).catch(()=>{})};
 signal?.addEventListener?.('abort',onAbort,{once:true});
 const decoder=text(),blockChars=65536;
 const encodedCap=Math.ceil(maxBatch/3)*4+expectedCount*4+maxMeta;
 const wireCap=encodedCap+maxEditState;
 let total=0,meta='',str='',inString=false,stringIsKey=false,escaped=false,stringPath='$';
 let insideB64=false,b64Escaped=false,b64Unicode=null,b64Path='$',b64Bytes=0;
 let discardEditState=false,discardEscape=false,discardUnicode=0,discardPath='$';
 let block='',parts=[],imageBytes=0;
 let rootState='value'; // 'value' | 'done'
 let inLiteral=false,literalToken='',literalPath='$';
 const stack=[];
 const images=[];
 let activePhase='PROVIDER_JSON_STREAM';

 const currentPath=()=>{
  let p='$';
  for(const frame of stack){
   if(frame.kind==='object'){
    if(frame.currentKey!==null)p+='.'+safeFieldName(frame.currentKey);
   }else{
    p+='['+frame.index+']';
   }
  }
  return p;
 };
 const isCanonicalB64Slot=()=>stack.length===3&&stack[0].kind==='object'&&stack[0].currentKey==='data'&&stack[1].kind==='array'&&stack[2].kind==='object'&&stack[2].currentKey==='b64_json';
 const isCanonicalDataItem=()=>stack.length===3&&stack[0].kind==='object'&&stack[0].currentKey==='data'&&stack[1].kind==='array'&&stack[2].kind==='object';
 const appendMeta=(chunk,pathHint=null,typeHint='unknown')=>{
  const b=utf8BytesOfString(chunk);
  metaBytes+=b;
  if(pathHint)trackField(pathHint,typeHint,b);
  if(metaBytes>maxMeta)throw fail('PROVIDER_METADATA_LIMIT',diag(activePhase,{limit_field:pathHint||currentPath()}));
  meta+=chunk;
 };
 const appendMetaChar=(ch,pathHint=null,typeHint='unknown')=>{
  const b=utf8BytesOfCharCode(ch.charCodeAt(0));
  metaBytes+=b;
  if(pathHint)trackField(pathHint,typeHint,b);
  if(metaBytes>maxMeta)throw fail('PROVIDER_METADATA_LIMIT',diag(activePhase,{limit_field:pathHint||currentPath()}));
  meta+=ch;
 };
 const finishValue=()=>{
  if(!stack.length){rootState='done';return;}
  const top=stack[stack.length-1];
  top.expect='comma';
 };
 const pushBlock=(value,final)=>{
  let b;
  try{b=decodeBlock(value,final);}catch(e){
   throw fail(e?.diagnostic?.reason_code||'INVALID_BASE64',diag('PROVIDER_JSON_STREAM'));
  }
  imageBytes+=b.byteLength;total+=b.byteLength;
  if(imageBytes>policy.maxImageBytes||total>maxBatch)throw fail('DECODED_SIZE_LIMIT',diag('PROVIDER_JSON_STREAM'));
  parts.push(b);
 };
 function imageText(value,final){
  if(value.length){
   b64Bytes+=value.length;
   trackField(b64Path,'b64_string',value.length);
   block+=value;
   // Retain one quantum for the final padding check.
   while(block.length>blockChars){const piece=block.slice(0,blockChars);block=block.slice(blockChars);pushBlock(piece,false);}
  }
  if(final){
   pushBlock(block,true);block='';
   const bytes=new Uint8Array(imageBytes);let offset=0;
   for(const part of parts){bytes.set(part,offset);offset+=part.byteLength;}
   images.push(bytes);parts=[];imageBytes=0;
  }
 }
 const isExpectingValue=()=>{
  if(!stack.length)return rootState==='value';
  const top=stack[stack.length-1];
  return top.expect==='value';
 };
 const startValueToken=(ch)=>{
  const path=currentPath();
  if(isCanonicalB64Slot()&&ch!=='"')throw fail('INVALID_IMAGE_FIELD_TYPE',diag('PROVIDER_JSON_STREAM',{limit_field:path}));
  if(ch==='{'){
   if(stack.length>=32)throw fail('INVALID_JSON',diag('PROVIDER_JSON_STREAM'));
   stack.push({kind:'object',expect:'key_or_end',currentKey:null,seenKeys:new Set()});
   appendMetaChar(ch,path,'object');
   return true;
  }
  if(ch==='['){
   if(stack.length>=32)throw fail('INVALID_JSON',diag('PROVIDER_JSON_STREAM'));
   stack.push({kind:'array',expect:'value_or_end',index:0});
   appendMetaChar(ch,path,'array');
   return true;
  }
  if(ch==='"'){
   if(isCanonicalB64Slot()){
    if(images.length>=expectedCount)throw fail('IMAGE_COUNT_MISMATCH',diag('PROVIDER_JSON_STREAM'));
    const marker=JSON.stringify('__cluster_image_'+images.length+'__');
    appendMeta(marker,path,'b64_string');
    insideB64=true;b64Escaped=false;b64Unicode=null;b64Path=path;b64Bytes=0;imageFields++;
    return true;
   }
   // OpenAI ImagesResponse may contain an opaque encrypted_edit_state alongside
   // b64_json. Generate/publish does not use it (edit is not this code path).
   // Keep only a JSON null placeholder; do not retain or decode the opaque state.
   if(isCanonicalDataItem()&&stack[2].currentKey==='encrypted_edit_state'){
    appendMeta('null',path,'discarded_string');
    discardEditState=true;discardEscape=false;discardUnicode=0;discardPath=path;
    return true;
   }
   inString=true;stringIsKey=false;escaped=false;str='"';stringPath=path;
   appendMetaChar(ch,path,'string');
   return true;
  }
  if((ch>='0'&&ch<='9')||ch==='-'||ch==='t'||ch==='f'||ch==='n'){
   inLiteral=true;literalToken=ch;literalPath=path;
   const t=ch==='t'||ch==='f'?'boolean':ch==='n'?'null':'number';
   appendMetaChar(ch,path,t);
   return true;
  }
  throw fail('INVALID_JSON',diag('PROVIDER_JSON_STREAM'));
 };
 const closeLiteral=()=>{
  if(!inLiteral)return;
  const tok=literalToken;
  inLiteral=false;literalToken='';literalPath='$';
  if(tok!=='true'&&tok!=='false'&&tok!=='null'&&!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(tok)){
   throw fail('INVALID_JSON',diag('PROVIDER_JSON_STREAM'));
  }
  finishValue();
 };
 function consume(s){
  for(let i=0;i<s.length;){
   if(discardEditState){
    // Validate JSON string syntax across chunk boundaries without materializing it.
    // Fast path scans runs of ordinary characters, and accounts wire UTF-8 bytes.
    const account=part=>{
     const b=utf8BytesOfString(part);
     discardedEditStateBytes+=b;trackField(discardPath,'discarded_string',b);
     if(discardedEditStateBytes>maxEditState)throw fail('PROVIDER_EDIT_STATE_LIMIT',diag(activePhase,{limit_field:discardPath}));
    };
    if(discardUnicode){
     const c=s[i++];account(c);
     if(!/^[0-9a-fA-F]$/.test(c))throw fail('INVALID_JSON',diag(activePhase,{limit_field:discardPath}));
     discardUnicode--;continue;
    }
    if(discardEscape){
     const c=s[i++];account(c);discardEscape=false;
     if(c==='u')discardUnicode=4;
     else if(!/^["\\/bfnrt]$/.test(c))throw fail('INVALID_JSON',diag(activePhase,{limit_field:discardPath}));
     continue;
    }
    const special=/["\\\x00-\x1f]/g;special.lastIndex=i;
    const match=special.exec(s),end=match?match.index:s.length;
    if(end>i){account(s.slice(i,end));i=end;}
    if(!match)continue;
    const c=s[i++];
    if(c==='"'){discardEditState=false;finishValue();continue;}
    if(c==='\\'){account(c);discardEscape=true;continue;}
    throw fail('INVALID_JSON',diag(activePhase,{limit_field:discardPath}));
   }
   if(insideB64){
    if(b64Unicode!==null){
     const ch=s[i++];b64Unicode+=ch;
     if(b64Unicode.length===4){
      if(!/^[0-9a-fA-F]{4}$/.test(b64Unicode))throw fail('INVALID_BASE64',diag('PROVIDER_JSON_STREAM'));
      const decoded=String.fromCharCode(parseInt(b64Unicode,16));
      if(!/^[A-Za-z0-9+/=]$/.test(decoded))throw fail('INVALID_BASE64',diag('PROVIDER_JSON_STREAM'));
      imageText(decoded,false);b64Unicode=null;
     }
     continue;
    }
    if(b64Escaped){
     const ch=s[i++];b64Escaped=false;
     if(ch==='/'){imageText('/',false);continue;}
     if(ch==='u'){b64Unicode='';continue;}
     throw fail('INVALID_BASE64',diag('PROVIDER_JSON_STREAM'));
    }
    const nextQuote=s.indexOf('"',i),nextSlash=s.indexOf('\\',i);
    if(nextQuote<0&&nextSlash<0){
     const slice=s.slice(i);
     if(/[\x00-\x1f]/.test(slice))throw fail('INVALID_BASE64',diag('PROVIDER_JSON_STREAM'));
     imageText(slice,false);return;
    }
    const stop=(nextQuote>=0&&(nextSlash<0||nextQuote<nextSlash))?nextQuote:nextSlash;
    if(stop>i){
     const slice=s.slice(i,stop);
     if(/[\x00-\x1f]/.test(slice))throw fail('INVALID_BASE64',diag('PROVIDER_JSON_STREAM'));
     imageText(slice,false);
    }
    if(stop===nextSlash){b64Escaped=true;i=stop+1;continue;}
    imageText('',true);insideB64=false;i=stop+1;finishValue();continue;
   }
   if(inString){
    const c=s[i++];
    appendMetaChar(c,stringIsKey?null:stringPath,stringIsKey?'unknown':'string');
    str+=c;
    if(escaped){escaped=false;continue;}
    if(c==='\\'){escaped=true;continue;}
    if(c==='"'){
     inString=false;
     let parsed;
     try{parsed=JSON.parse(str);}catch{throw fail('INVALID_JSON',diag('PROVIDER_JSON_STREAM'));}
     str='';
     if(stringIsKey){
      const top=stack[stack.length-1];
      if(top.seenKeys.has(parsed)){
       if(isCanonicalDataItem()&&parsed==='b64_json')throw fail('DUPLICATE_IMAGE_FIELD',diag('PROVIDER_JSON_STREAM'));
       throw fail('INVALID_JSON',diag('PROVIDER_JSON_STREAM'));
      }
      top.seenKeys.add(parsed);
      top.currentKey=parsed;
      top.expect='colon';
      stringIsKey=false;
     }else{
      finishValue();
     }
    }
    continue;
   }
   const c=s[i];
   if(inLiteral){
    if(isJsonWs(c)||c===','||c==='}'||c===']'){closeLiteral();continue;}
    i++;literalToken+=c;
    const t=literalToken[0]==='t'||literalToken[0]==='f'?'boolean':literalToken[0]==='n'?'null':'number';
    appendMetaChar(c,literalPath,t);
    continue;
   }
   i++;
   if(isJsonWs(c)){appendMetaChar(c);continue;}
   if(!stack.length){
    if(rootState==='value'){startValueToken(c);continue;}
    throw fail('INVALID_JSON',diag('PROVIDER_JSON_STREAM'));
   }
   const top=stack[stack.length-1];
   if(top.kind==='object'){
    if(top.expect==='key_or_end'){
     if(c==='}'){appendMetaChar(c);stack.pop();finishValue();continue;}
     if(c==='"'){inString=true;stringIsKey=true;escaped=false;str='"';stringPath=currentPath();appendMetaChar(c);continue;}
     throw fail('INVALID_JSON',diag('PROVIDER_JSON_STREAM'));
    }
    if(top.expect==='key'){
     if(c==='"'){inString=true;stringIsKey=true;escaped=false;str='"';stringPath=currentPath();appendMetaChar(c);continue;}
     throw fail('INVALID_JSON',diag('PROVIDER_JSON_STREAM'));
    }
    if(top.expect==='colon'){
     if(c===':'){appendMetaChar(c);top.expect='value';continue;}
     throw fail('INVALID_JSON',diag('PROVIDER_JSON_STREAM'));
    }
    if(top.expect==='value'){
     startValueToken(c);continue;
    }
    if(top.expect==='comma'){
     if(c===','){appendMetaChar(c);top.currentKey=null;top.expect='key';continue;}
     if(c==='}'){appendMetaChar(c);top.currentKey=null;stack.pop();finishValue();continue;}
     throw fail('INVALID_JSON',diag('PROVIDER_JSON_STREAM'));
    }
   }else{
    if(top.expect==='value_or_end'){
     if(c===']'){appendMetaChar(c);stack.pop();finishValue();continue;}
     top.expect='value';startValueToken(c);continue;
    }
    if(top.expect==='value'){
     startValueToken(c);continue;
    }
    if(top.expect==='comma'){
     if(c===','){appendMetaChar(c);top.index++;top.expect='value';continue;}
     if(c===']'){appendMetaChar(c);stack.pop();finishValue();continue;}
     throw fail('INVALID_JSON',diag('PROVIDER_JSON_STREAM'));
    }
   }
   throw fail('INVALID_JSON',diag('PROVIDER_JSON_STREAM'));
  }
 }
 try{
  if(!positive(expectedCount)||expectedCount>policy.maxImagesPerTask)throw fail('IMAGE_COUNT_MISMATCH',diag('PROVIDER_HEADERS'));
  if(Number(response.headers.get('content-length'))>wireCap)throw fail('ENCODED_SIZE_LIMIT',diag('PROVIDER_HEADERS'));
  while(true){
   signal?.throwIfAborted();
   const {value,done}=await reader.read();
   if(done)break;
   seen+=value.byteLength;
   if(seen>wireCap)throw fail('ENCODED_SIZE_LIMIT',diag('PROVIDER_JSON_STREAM'));
   consume(decoder.decode(value,{stream:true}));
   if(seen-discardedEditStateBytes>encodedCap)throw fail('ENCODED_SIZE_LIMIT',diag('PROVIDER_JSON_STREAM'));
  }
  consume(decoder.decode());
  if(inLiteral)closeLiteral();
  if(discardEditState||discardEscape||discardUnicode||insideB64||b64Escaped||b64Unicode!==null||inString||escaped||stack.length||rootState!=='done'){
   throw fail('RESPONSE_BODY_INTERRUPTED',diag('PROVIDER_JSON_STREAM'));
  }
  activePhase='PROVIDER_JSON_PARSE';
  let data;try{data=JSON.parse(meta);}catch{throw fail('INVALID_JSON',diag('PROVIDER_JSON_PARSE'));}
  if(!images.length&&Array.isArray(data?.data)&&data.data.some(item=>item&&typeof item.url==='string')){
   throw fail('PROVIDER_URL_OUTPUT_UNSUPPORTED',diag('PROVIDER_JSON_PARSE'));
  }
  if(images.length!==expectedCount||!Array.isArray(data?.data)||data.data.length!==expectedCount||data.data.some((item,i)=>item?.b64_json!=='__cluster_image_'+i+'__')){
   throw fail('IMAGE_COUNT_MISMATCH',diag('PROVIDER_JSON_PARSE'));
  }
  return {data:data.data.map((_,i)=>({bytes:images[i]})),usage:data.usage,diagnostics:diag('PROVIDER_JSON_PARSE')};
 }finally{
  signal?.removeEventListener?.('abort',onAbort);
  try{await reader.cancel()}catch{}
  try{reader.releaseLock()}catch{}
 }
}

// Framing: 4 byte manifest length, UTF-8 manifest, then fixed ordered chunks.
// Each chunk has a 4 byte length, SHA256 digest (32 bytes), then raw bytes.
// Browser verifies known length and chunk/full hashes before exposing images.
export function createImagineBinaryResponse(out,{headers={},signal,onClose=()=>{}}={}){
 const manifest={version:1,chunkBytes:chunkSize,images:out.images.map(i=>({size:i.bytes.byteLength,mime:i.meta.mime,format:i.meta.format,sha256:i.meta.sha256})),usage:safeUsage(out.usage),timing:safeTiming(out.timing)};
 const raw=utf8.encode(JSON.stringify(manifest));let index=0,offset=0,closed=false,ctrl=null;
 const onAbort=()=>{
  const reason=signal?.reason||fail('PLUGIN_CANCELLED');
  close();
  try{ctrl?.error(reason)}catch{}
 };
 const close=()=>{
  if(closed)return;
  closed=true;
  signal?.removeEventListener?.('abort',onAbort);
  onClose();
 };
 signal?.addEventListener?.('abort',onAbort,{once:true});
 const stream=new ReadableStream({
  start(controller){
   ctrl=controller;
   if(signal?.aborted){onAbort();return;}
   controller.enqueue(u32(raw.length));controller.enqueue(raw);
  },
  async pull(controller){
   try{signal?.throwIfAborted();
    if(index>=out.images.length){close();controller.close();return}
    const bytes=out.images[index].bytes,part=bytes.subarray(offset,Math.min(offset+chunkSize,bytes.length)),sum=await hash(part);
    signal?.throwIfAborted();
    if(closed)return;
    controller.enqueue(u32(part.length));controller.enqueue(sum);controller.enqueue(part);
    offset+=part.length;if(offset===bytes.length){index++;offset=0}
   }catch(e){close();try{controller.error(e)}catch{}}
  },cancel(){close()}
 });
 return new Response(stream,{headers:{...headers,'Content-Type':IMAGINE_STREAM_TYPE}});
}
export async function readImagineBinaryResponse(response,signal,{count,format}={}){
 const mediaType=safeMediaType(response?.headers?.get?.('content-type'));
 const httpStatus=Number.isSafeInteger(response?.status)?response.status:null;
 let bytesRead=0,declaredManifestBytes=null,phase='BINARY_MANIFEST_HEADER';
 const diag=(extra={})=>({
  phase,
  ...(mediaType?{media_type:mediaType}:{}),
  ...(httpStatus!==null?{http_status:httpStatus}:{}),
  bytes_read:bytesRead,
  ...(declaredManifestBytes!==null?{declared_manifest_bytes:declaredManifestBytes}:{}),
  ...extra,
 });
 const reader=response.body?.getReader();if(!reader)throw fail('RESPONSE_BODY_MISSING',diag());
 const onAbort=()=>{void reader.cancel(signal?.reason).catch(()=>{})};
 signal?.addEventListener?.('abort',onAbort,{once:true});
 let current=new Uint8Array(),pos=0;const images=[];
 const fill=async()=>{signal?.throwIfAborted();const next=await reader.read();if(next.done)return false;current=next.value;bytesRead+=next.value.byteLength;pos=0;return true};
 async function exact(n){
  const dst=new Uint8Array(n);let copied=0;
  while(copied<n){if(pos===current.length){if(!await fill())throw fail('RESPONSE_BODY_INTERRUPTED',diag());continue}
   const take=Math.min(n-copied,current.length-pos);dst.set(current.subarray(pos,pos+take),copied);pos+=take;copied+=take}
  return dst;
 }
 try{
  const n=readU32(await exact(4));declaredManifestBytes=n;
  if(!positive(n)||n>maxMeta)throw fail('BINARY_MANIFEST_LIMIT',diag());
  phase='BINARY_MANIFEST_BODY';
  let m;try{m=JSON.parse(text().decode(await exact(n)))}catch(e){if(e?.diagnostic)throw e;throw fail('INVALID_JSON',diag())}
  if(m?.version!==1||m.chunkBytes!==chunkSize||!Array.isArray(m.images)||m.images.length!==count||!positive(count)||count>policy.maxImagesPerTask)throw fail('IMAGE_COUNT_MISMATCH',diag({image_fields:Array.isArray(m?.images)?m.images.length:0}));
  let size=0;
  for(const info of m.images){if(!positive(info?.size)||info.size>policy.maxImageBytes||!/^([0-9a-f]{64})$/.test(info.sha256)||info.format!==format)throw fail('INVALID_IMAGE_MANIFEST',diag({image_fields:m.images.length}));size+=info.size}
  if(size>maxBatch)throw fail('DECODED_SIZE_LIMIT',diag({image_fields:m.images.length}));
  phase='BINARY_CHUNK';
  for(const info of m.images){
   const bytes=new Uint8Array(info.size);let offset=0;
   while(offset<bytes.length){const len=readU32(await exact(4));if(len!==Math.min(chunkSize,bytes.length-offset))throw fail('INVALID_CHUNK_LENGTH',diag({image_fields:m.images.length}));
    const expected=await exact(32),part=await exact(len),actual=await hash(part);
    if(!actual.every((x,i)=>expected[i]===x))throw fail('CHUNK_HASH_MISMATCH',diag({image_fields:m.images.length}));bytes.set(part,offset);offset+=len}
   phase='IMAGE_VALIDATE';
   const image=await verifiedImage(bytes,format);if(image.meta.sha256!==info.sha256||image.meta.mime!==info.mime)throw fail('HASH_MISMATCH',diag({image_fields:m.images.length}));images.push(image);
   phase='BINARY_CHUNK';
  }
  phase='BINARY_TRAILING';
  if(pos<current.length||await fill())throw fail('UNEXPECTED_TRAILING_BYTES',diag({image_fields:images.length}));
  return {images,usage:safeUsage(m.usage),timing:safeTiming(m.timing)};
 }finally{
  signal?.removeEventListener?.('abort',onAbort);
  try{await reader.cancel()}catch{}
  try{reader.releaseLock()}catch{}
 }
}
