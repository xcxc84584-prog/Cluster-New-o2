// S2 (PRD-07): Shared binary Image Input Validator.
// Validates PNG, JPEG, WebP, and GIF headers & dimensions directly from bytes
// without trusting filename extensions or declared MIME alone.
import {IMAGINE_WEB_POLICY} from '../core/ai-main-core.mjs';
import {createLocatedError} from '../artifact/text-security.mjs';
import {sha256} from '../stream/vendor/sha256.mjs';

const uint32BE=(b,i)=>((b[i]<<24)|(b[i+1]<<16)|(b[i+2]<<8)|b[i+3])>>>0;
const uint16BE=(b,i)=>(b[i]<<8)|b[i+1];
const uint16LE=(b,i)=>b[i]|(b[i+1]<<8);
const uint24LE=(b,i)=>b[i]|(b[i+1]<<8)|(b[i+2]<<16);

function parsePng(bytes){
 const sig=[137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82];
 if(bytes.byteLength<33||!sig.every((v,i)=>bytes[i]===v))return null;
 return {mime:'image/png',format:'png',width:uint32BE(bytes,16),height:uint32BE(bytes,20)};
}

function parseJpeg(bytes){
 if(bytes.byteLength<4||bytes[0]!==0xff||bytes[1]!==0xd8)return null;
 for(let i=2;i+3<bytes.byteLength;){
  if(bytes[i++]!==0xff)return null;
  while(i<bytes.byteLength&&bytes[i]===0xff)i++;
  const tag=bytes[i++];
  if(!tag||tag===0xda||tag===0xd9)return null;
  if(i+1>=bytes.byteLength)return null;
  const len=uint16BE(bytes,i);
  if(len<2||i+len>bytes.byteLength)return null;
  if(tag>=0xc0&&tag<=0xcf&&![0xc4,0xc8,0xcc].includes(tag)){
   if(len<8)return null;
   return {mime:'image/jpeg',format:'jpeg',width:uint16BE(bytes,i+5),height:uint16BE(bytes,i+3)};
  }
  i+=len;
 }
 return null;
}

function parseGif(bytes){
 if(bytes.byteLength<10)return null;
 const hdr=String.fromCharCode(...bytes.subarray(0,6));
 if(hdr!=='GIF87a'&&hdr!=='GIF89a')return null;
 return {mime:'image/gif',format:'gif',width:uint16LE(bytes,6),height:uint16LE(bytes,8)};
}

function parseWebp(bytes){
 if(bytes.byteLength<30)return null;
 const riff=String.fromCharCode(...bytes.subarray(0,4));
 const webp=String.fromCharCode(...bytes.subarray(8,12));
 if(riff!=='RIFF'||webp!=='WEBP')return null;
 const chunk=String.fromCharCode(...bytes.subarray(12,16));
 if(chunk==='VP8X'){
  return {mime:'image/webp',format:'webp',width:uint24LE(bytes,24)+1,height:uint24LE(bytes,27)+1};
 }
 if(chunk==='VP8 '){
  if(bytes[23]!==0x9d||bytes[24]!==0x01||bytes[25]!==0x2a)return null;
  return {mime:'image/webp',format:'webp',width:uint16LE(bytes,26)&0x3fff,height:uint16LE(bytes,28)&0x3fff};
 }
 if(chunk==='VP8L'){
  if(bytes[20]!==0x2f)return null;
  const bits=bytes[21]|(bytes[22]<<8)|(bytes[23]<<16)|(bytes[24]<<24);
  return {mime:'image/webp',format:'webp',width:(bits&0x3fff)+1,height:((bits>>14)&0x3fff)+1};
 }
 return null;
}

export function parseImageHeader(bytes){
 if(!(bytes instanceof Uint8Array)||bytes.byteLength<10)return null;
 return parsePng(bytes)||parseJpeg(bytes)||parseGif(bytes)||parseWebp(bytes);
}

/**
 * Validate image bytes against binary header, declared MIME, pixel limits, and size limits.
 */
export function validateImageMetadata(bytes,{
 declaredMime=null,
 maxBytes=IMAGINE_WEB_POLICY.maxImageBytes,
 maxSide=IMAGINE_WEB_POLICY.maxImageSide,
 maxPixels=IMAGINE_WEB_POLICY.maxImagePixels,
}={}){
 if(!(bytes instanceof Uint8Array)||bytes.byteLength===0){
  throw createLocatedError('IMAGINE_EMPTY_IMAGE','modules/imagine/image-validator.mjs:validateImageBytes','Image payload is empty or invalid');
 }
 if(bytes.byteLength>maxBytes){
  throw createLocatedError('IMAGINE_TOO_LARGE','modules/imagine/image-validator.mjs:validateImageBytes',`Image size ${bytes.byteLength} exceeds limit ${maxBytes}`);
 }
 const header=parseImageHeader(bytes);
 if(!header){
  throw createLocatedError('IMAGINE_INVALID_HEADER','modules/imagine/image-validator.mjs:validateImageBytes','Unrecognized or truncated image header');
 }
 if(declaredMime&&declaredMime!=='application/octet-stream'){
  const norm=String(declaredMime).toLowerCase().replace('image/jpg','image/jpeg');
  if(norm!==header.mime){
   throw createLocatedError('IMAGINE_MIME_MISMATCH','modules/imagine/image-validator.mjs:validateImageBytes',`Declared MIME ${declaredMime} does not match binary header ${header.mime}`);
  }
 }
 if(header.width<=0||header.height<=0||header.width>maxSide||header.height>maxSide||header.width*header.height>maxPixels){
  throw createLocatedError('IMAGINE_DIMENSIONS_EXCEEDED','modules/imagine/image-validator.mjs:validateImageBytes',`Image dimensions ${header.width}x${header.height} exceed safety limits`);
 }
 return Object.freeze({
  mime:header.mime,
  format:header.format,
  width:header.width,
  height:header.height,
  pixels:header.width*header.height,
  size:bytes.byteLength,
 });
}

export function validateImageBytes(bytes,options){
 return Object.freeze({...validateImageMetadata(bytes,options),sha256:sha256(bytes)});
}
