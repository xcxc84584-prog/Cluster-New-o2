// Responses API on the existing authenticated BYOK path. No Files API upload,
// external URL, provider-side file ID, or implicit transmission of local files.
// https://developers.openai.com/api/docs/guides/file-inputs
import {CHAT_POLICY,STORAGE_POLICY} from '../../core/ai-main-core.mjs';
import {byteSize,fault} from '../../core/ai-profile.mjs';

// Known incompatible families, not a speculative deny-list for custom models.
export const knownUnsupportedAttachmentModel=model=>/^(?:gpt-image-|text-embedding-|whisper-|tts-|omni-moderation-|sora-)/i.test(model||'');
const imageMimes=Object.freeze({png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif'});
const textExtensions=new Set('asm bat c cc conf cpp css cxx def dic eml h hh htm html ics ifb in js json ksh list log markdown md mht mhtml mime mjs nws pl py rst s sql srt text txt vcf vtt xml ts tsx jsx yaml yml toml java go rs sh bash rb php swift kt ini diff patch tex'.split(' '));
const documentMimes=Object.freeze({
 pdf:'application/pdf',csv:'text/csv',doc:'application/msword',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
 rtf:'application/rtf',odt:'application/vnd.oasis.opendocument.text',ppt:'application/vnd.ms-powerpoint',
 pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',xls:'application/vnd.ms-excel',
 xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
});
const textMimes=Object.freeze({md:'text/markdown',markdown:'text/markdown',json:'application/json',xml:'text/xml',js:'application/javascript',mjs:'application/javascript',html:'text/html',htm:'text/html',css:'text/css'});
const extOf=name=>name.slice(name.lastIndexOf('.')+1).toLowerCase();
const validName=name=>typeof name==='string'&&name.length>0&&name.length<=255&&!/[\\/\x00-\x1f\x7f]/.test(name)&&name.includes('.')&&name!=='.'&&name!=='..';
const mimeFor=name=>{if(!validName(name))throw fault('CHAT_ATTACHMENT_FORMAT_UNSUPPORTED');const ext=extOf(name);return (Object.hasOwn(imageMimes,ext)?imageMimes[ext]:null)||(Object.hasOwn(documentMimes,ext)?documentMimes[ext]:null)||(textExtensions.has(ext)?(Object.hasOwn(textMimes,ext)?textMimes[ext]:'text/plain'):null)};
function decodeData(data){
 if(typeof data!=='string')throw fault('CHAT_ATTACHMENT_BYTES_INVALID');
 const comma=data.indexOf(',');
 if(comma<0||!/^data:[^,]*;base64$/i.test(data.slice(0,comma))||data.slice(0,comma).length>160)throw fault('CHAT_ATTACHMENT_BYTES_INVALID');
 const b64=data.slice(comma+1);
 if(!b64||b64.length%4||! /^[A-Za-z0-9+/]+={0,2}$/.test(b64))throw fault('CHAT_ATTACHMENT_BYTES_INVALID');
 const size=b64.length/4*3-(b64.endsWith('==')?2:b64.endsWith('=')?1:0);
 if(size>STORAGE_POLICY.attachmentUploadBytes)throw fault('CHAT_ATTACHMENT_LIMIT');
 return {b64,size,mime:data.slice(5,comma-7).toLowerCase()};
}
function validMagic(mime,b64){
 const head=atob(b64.slice(0,Math.min(24,b64.length))),starts=s=>head.startsWith(s);
 if(mime==='image/png')return starts('\x89PNG\r\n\x1a\n');
 if(mime==='image/jpeg')return starts('\xff\xd8\xff');
 if(mime==='image/webp')return starts('RIFF')&&head.slice(8,12)==='WEBP';
 if(mime==='image/gif')return starts('GIF87a')||starts('GIF89a');
 if(mime==='application/pdf')return starts('%PDF-');
 return true; // provider validates remaining formats (including encrypted/invalid documents).
}
function checkedBytes(data,mime,size){
 const decoded=decodeData(data);
 if((size!==undefined&&decoded.size!==size)||!validMagic(mime,decoded.b64))throw fault('CHAT_ATTACHMENT_BYTES_INVALID');
 return {size:decoded.size,data:'data:'+mime+';base64,'+decoded.b64,mime:decoded.mime};
}
const exact=(part,names)=>Object.keys(part).every(k=>names.includes(k));
// Server-side authoritative allowlist also rejects URLs/files from any external
// location, tools posing as users, and arbitrary content object keys.
export function validateUserAttachmentContent(content){
 if(!Array.isArray(content)||!content.length||content.length>STORAGE_POLICY.attachmentGroupFiles+1)throw fault('CHAT_ATTACHMENT_LIMIT');
 let attachments=0,textParts=0;
 const value=content.map(part=>{
  if(!part||typeof part!=='object'||Array.isArray(part))throw fault('CHAT_ATTACHMENT_BYTES_INVALID');
  if(part.type==='input_text'){
   if(!exact(part,['type','text'])||typeof part.text!=='string'||!part.text.trim()||++textParts>1)throw fault('CHAT_ATTACHMENT_BYTES_INVALID');
   return {type:'input_text',text:part.text};
  }
  if(++attachments>STORAGE_POLICY.attachmentGroupFiles)throw fault('CHAT_ATTACHMENT_LIMIT');
  if(part.type==='input_image'&&exact(part,['type','image_url','detail'])&&part.detail==='auto'){
   const mime=decodeData(part.image_url).mime;
   if(!Object.values(imageMimes).includes(mime))throw fault('CHAT_ATTACHMENT_FORMAT_UNSUPPORTED');
   return {type:'input_image',image_url:checkedBytes(part.image_url,mime).data,detail:'auto'};
  }
  if(part.type==='input_file'&&exact(part,['type','filename','file_data'])){
   const mime=mimeFor(part.filename);
   if(!mime||mime.startsWith('image/'))throw fault('CHAT_ATTACHMENT_FORMAT_UNSUPPORTED');
   const checked=checkedBytes(part.file_data,mime);
   if(checked.mime!==mime)throw fault('CHAT_ATTACHMENT_BYTES_INVALID');
   return {type:'input_file',filename:part.filename,file_data:checked.data};
  }
  throw fault('CHAT_ATTACHMENT_FORMAT_UNSUPPORTED');
 });
 if(!attachments)throw fault('CHAT_ATTACHMENT_BYTES_INVALID');
 return value;
}
// Preflight before decrypting/allocating attachment bodies. This is an upper
// bound on attachment wire bytes, not a token estimate. Final request size is
// enforced by the existing model task on every round, including continuations.
export async function prepareUserAttachmentContent(messages,{readFile,limit,signal}){
 const batch=messages.filter(m=>m.role==='user'&&m.modelAttachments===true&&!m.quotaStopped);
 // Only the concrete files selected at send time are eligible. An attachment
 // appended later for local viewing must not be implicitly transmitted.
 const selected=m=>(m.files||[]).filter(f=>Array.isArray(m.modelAttachmentIds)&&m.modelAttachmentIds.includes(f._file));
 const cap=Math.min(limit,CHAT_POLICY.maxBodyBytes);
 let bytes=byteSize(messages.map(m=>m.text||''))+2048,files=0;
 for(const m of batch){
  for(const f of selected(m)){
   signal?.throwIfAborted();
   if(!mimeFor(f?.name))throw fault('CHAT_ATTACHMENT_FORMAT_UNSUPPORTED');
   if(!Number.isSafeInteger(f.size)||f.size<1)throw fault('CHAT_ATTACHMENT_BYTES_INVALID');
   if(f.size>STORAGE_POLICY.attachmentUploadBytes)throw fault('CHAT_ATTACHMENT_LIMIT');
   if(++files>STORAGE_POLICY.attachmentGroupFiles)throw fault('CHAT_ATTACHMENT_LIMIT');
   bytes+=Math.ceil(f.size/3)*4+byteSize(f.name)+256;
   if(bytes>cap)throw fault('CHAT_ATTACHMENT_LIMIT');
  }
 }
 const out=new Map();
 for(const m of batch){
  const content=[];
  if(m.text?.trim())content.push({type:'input_text',text:m.text});
  for(const f of selected(m)){
   signal?.throwIfAborted();
   const mime=mimeFor(f.name);
   let stored;
   try{stored=await readFile(f,m)}catch(e){signal?.throwIfAborted();throw fault(e?.code==='CHAT_FOREGROUND_REQUIRED'?'CHAT_FOREGROUND_REQUIRED':'CHAT_ATTACHMENT_MISSING');}
   signal?.throwIfAborted();
   const data=checkedBytes(stored?.data,mime,f.size).data;
   content.push(mime.startsWith('image/')?{type:'input_image',image_url:data,detail:'auto'}:{type:'input_file',filename:f.name,file_data:data});
  }
  if(content.some(p=>p.type!=='input_text'))out.set(m,content);
 }
 return out;
}
