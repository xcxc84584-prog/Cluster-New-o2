// Binary image transport, independent of the legacy JSON envelope. Keeps
// Provider metadata bounded, streams base64 decoding, and verifies every
// transport chunk plus the full image before returning any attachment.
import {IMAGINE_WEB_POLICY as policy} from '../core/ai-main-core.mjs';
import {createLocatedError} from '../artifact/text-security.mjs';
import {validateImageMetadata} from './image-validator.mjs';

export const IMAGINE_STREAM_TYPE='application/x-cluster-imagine-stream';
const chunkSize=policy.imagineStreamChunkBytes,maxMeta=policy.imagineStreamMetadataBytes,maxBatch=policy.imagineStreamBatchBytes;
const utf8=new TextEncoder(),text=()=>new TextDecoder('utf-8',{fatal:true});
const fail=reason=>createLocatedError('IMAGINE_INVALID_RESPONSE','modules/imagine/image-stream.mjs',reason,null,{diagnostic:{code:'IMAGINE_INVALID_RESPONSE',stage:'PROVIDER_RESPONSE',reason_code:reason,provider_request_submitted:true,retryable:false}});
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const hash=async bytes=>new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
const u32=n=>{const a=new Uint8Array(4);new DataView(a.buffer).setUint32(0,n);return a};
const readU32=a=>new DataView(a.buffer,a.byteOffset,4).getUint32(0);
const positive=n=>Number.isSafeInteger(n)&&n>0;
const safeUsage=u=>({tokens:Number.isSafeInteger(u?.tokens)&&u.tokens>=0?u.tokens:null,provider:'openai',model:policy.imagineModels.includes(u?.model)?u.model:null,...(Number.isFinite(u?.preflight_ms)&&u.preflight_ms>=0?{preflight_ms:u.preflight_ms}:{})});
const safeTiming=t=>Object.fromEntries(['provider_ms','validate_ms','storage_ms'].filter(k=>Number.isFinite(t?.[k])&&t[k]>=0).map(k=>[k,t[k]]));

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

// Recognizes JSON property strings, not arbitrary substrings. Replaces each
// canonical b64_json value with a bounded marker; parses the remaining JSON
// using the native parser. Count/index checks reject duplicate/discarded
// image properties and b64_json outside the actual provider data array.
export async function decodeProviderImageStream(response,signal,expectedCount){
 const reader=response.body?.getReader();if(!reader)throw fail('RESPONSE_BODY_MISSING');
 const decoder=text(),blockChars=65536;
 const encodedCap=Math.ceil(maxBatch/3)*4+expectedCount*4+maxMeta;
 let seen=0,total=0,meta='',str='',inString=false,escaped=false,key=false,colon=false,inside=false,block='',parts=[],imageBytes=0;
 const images=[];
 const append=c=>{meta+=c;if(meta.length>maxMeta)throw fail('RESPONSE_METADATA_LIMIT')};
 const push=(value,final)=>{const b=decodeBlock(value,final);imageBytes+=b.byteLength;total+=b.byteLength;if(imageBytes>policy.maxImageBytes||total>maxBatch)throw fail('DECODED_SIZE_LIMIT');parts.push(b)};
 function imageText(value,final){
  block+=value;
  // Retain one quantum for the final padding check.
  while(block.length>blockChars){const piece=block.slice(0,blockChars);block=block.slice(blockChars);push(piece,false)}
  if(final){push(block,true);block='';const bytes=new Uint8Array(imageBytes);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.byteLength}
   images.push(bytes);parts=[];imageBytes=0;}
 }
 function consume(s){
  for(let i=0;i<s.length;){
   if(inside){const end=s.indexOf('"',i);
    if(end<0){imageText(s.slice(i),false);return}
    imageText(s.slice(i,end),true);inside=false;i=end+1;continue;
   }
   const c=s[i++];
   if(inString){
    append(c);str+=c;
    if(escaped){escaped=false;continue}
    if(c==='\\'){escaped=true;continue}
    if(c==='"'){inString=false;try{key=JSON.parse(str)==='b64_json'}catch{throw fail('INVALID_JSON')}str=''}
    continue;
   }
   if(colon){
    if(/\s/.test(c)){append(c);continue}
    if(c!=='"'||images.length>=expectedCount)throw fail('IMAGE_COUNT_MISMATCH');
    append(JSON.stringify('__cluster_image_'+images.length+'__'));inside=true;colon=false;continue;
   }
   if(key){
    if(/\s/.test(c)){append(c);continue}
    key=false;
    if(c===':'){append(c);colon=true;continue}
   }
   append(c);if(c==='"'){inString=true;str='"';escaped=false}
  }
 }
 try{
  if(!positive(expectedCount)||expectedCount>policy.maxImagesPerTask)throw fail('IMAGE_COUNT_MISMATCH');
  if(Number(response.headers.get('content-length'))>encodedCap)throw fail('ENCODED_SIZE_LIMIT');
  while(true){signal?.throwIfAborted();const {value,done}=await reader.read();if(done)break;seen+=value.byteLength;if(seen>encodedCap)throw fail('ENCODED_SIZE_LIMIT');consume(decoder.decode(value,{stream:true}))}
  consume(decoder.decode());
  if(inside||inString||colon)throw fail('RESPONSE_BODY_INTERRUPTED');
  let data;try{data=JSON.parse(meta)}catch{throw fail('INVALID_JSON')}
  if(images.length!==expectedCount||!Array.isArray(data?.data)||data.data.length!==expectedCount||data.data.some((item,i)=>item?.b64_json!=='__cluster_image_'+i+'__'))throw fail('IMAGE_COUNT_MISMATCH');
  return {data:data.data.map((_,i)=>({bytes:images[i]})),usage:data.usage};
 }finally{try{await reader.cancel()}catch{}reader.releaseLock()}
}

// Framing: 4 byte manifest length, UTF-8 manifest, then fixed ordered chunks.
// Each chunk has a 4 byte length, SHA256 digest (32 bytes), then raw bytes.
// Browser verifies known length and chunk/full hashes before exposing images.
export function createImagineBinaryResponse(out,{headers={},signal,onClose=()=>{}}={}){
 const manifest={version:1,chunkBytes:chunkSize,images:out.images.map(i=>({size:i.bytes.byteLength,mime:i.meta.mime,format:i.meta.format,sha256:i.meta.sha256})),usage:safeUsage(out.usage),timing:safeTiming(out.timing)};
 const raw=utf8.encode(JSON.stringify(manifest));let index=0,offset=0,closed=false;
 const close=()=>{if(closed)return;closed=true;onClose()};
 const stream=new ReadableStream({
  start(controller){controller.enqueue(u32(raw.length));controller.enqueue(raw)},
  async pull(controller){
   try{signal?.throwIfAborted();
    if(index>=out.images.length){close();controller.close();return}
    const bytes=out.images[index].bytes,part=bytes.subarray(offset,Math.min(offset+chunkSize,bytes.length)),sum=await hash(part);
    signal?.throwIfAborted();controller.enqueue(u32(part.length));controller.enqueue(sum);controller.enqueue(part);
    offset+=part.length;if(offset===bytes.length){index++;offset=0}
   }catch(e){close();controller.error(e)}
  },cancel(){close()}
 });
 return new Response(stream,{headers:{...headers,'Content-Type':IMAGINE_STREAM_TYPE}});
}
export async function readImagineBinaryResponse(response,signal,{count,format}={}){
 const reader=response.body?.getReader();if(!reader)throw fail('RESPONSE_BODY_MISSING');
 let current=new Uint8Array(),pos=0;const images=[];
 const fill=async()=>{signal?.throwIfAborted();const next=await reader.read();if(next.done)return false;current=next.value;pos=0;return true};
 async function exact(n){
  const dst=new Uint8Array(n);let copied=0;
  while(copied<n){if(pos===current.length){if(!await fill())throw fail('RESPONSE_BODY_INTERRUPTED');continue}
   const take=Math.min(n-copied,current.length-pos);dst.set(current.subarray(pos,pos+take),copied);pos+=take;copied+=take}
  return dst;
 }
 try{
  const n=readU32(await exact(4));if(!positive(n)||n>maxMeta)throw fail('RESPONSE_METADATA_LIMIT');
  let m;try{m=JSON.parse(text().decode(await exact(n)))}catch(e){if(e?.diagnostic)throw e;throw fail('INVALID_JSON')}
  if(m?.version!==1||m.chunkBytes!==chunkSize||!Array.isArray(m.images)||m.images.length!==count||!positive(count)||count>policy.maxImagesPerTask)throw fail('IMAGE_COUNT_MISMATCH');
  let size=0;
  for(const info of m.images){if(!positive(info?.size)||info.size>policy.maxImageBytes||!/^([0-9a-f]{64})$/.test(info.sha256)||info.format!==format)throw fail('INVALID_IMAGE_MANIFEST');size+=info.size}
  if(size>maxBatch)throw fail('DECODED_SIZE_LIMIT');
  for(const info of m.images){
   const bytes=new Uint8Array(info.size);let offset=0;
   while(offset<bytes.length){const len=readU32(await exact(4));if(len!==Math.min(chunkSize,bytes.length-offset))throw fail('INVALID_CHUNK_LENGTH');
    const expected=await exact(32),part=await exact(len),actual=await hash(part);
    if(!actual.every((x,i)=>expected[i]===x))throw fail('CHUNK_HASH_MISMATCH');bytes.set(part,offset);offset+=len}
   const image=await verifiedImage(bytes,format);if(image.meta.sha256!==info.sha256||image.meta.mime!==info.mime)throw fail('HASH_MISMATCH');images.push(image);
  }
  if(pos<current.length||await fill())throw fail('UNEXPECTED_TRAILING_BYTES');
  return {images,usage:safeUsage(m.usage),timing:safeTiming(m.timing)};
 }finally{try{await reader.cancel()}catch{}reader.releaseLock()}
}
