// Chat binds artifact tools to the actor, current room lease and an actual
// message; provider payloads never supply any of those identities.
import {CHAT_POLICY} from '../core/ai-profile.mjs';
import {RENDER_POLICY,STORAGE_POLICY} from '../core/ai-main-core.mjs';
import {createArtifactCli} from '../artifact/cli.mjs';
import {defaultTextFormats,isValidTextAttachment} from '../artifact/text-engine.mjs';
import {analyzeExample} from './pdf-analysis.mjs';
import {renderPdf} from './pdf-render.mjs';
const mdType='text/markdown';
const enc=new TextEncoder();
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const fail=code=>Object.assign(new Error(code),{code});
export const isMarkdownFile=file=>/\.(md|markdown)$/i.test(file?.name||'')&&Number.isSafeInteger(file?.size)&&file.size>=0&&file.size<=(file.artifactId?CHAT_POLICY.artifactFileBytes:STORAGE_POLICY.attachmentUploadBytes);
export const isTextFile=file=>!isMarkdownFile(file)&&isValidTextAttachment(file);
export const textMimeFor=name=>defaultTextFormats.mimeFor(name);
export function markdownText(file,{preview=false}={}){
 if(!isMarkdownFile(file)||typeof file.data!=='string')throw fail('INVALID_MARKDOWN');
 const comma=file.data.indexOf(',');
 if(comma<0||!file.data.slice(0,comma).endsWith(';base64'))throw fail('INVALID_MARKDOWN');
 const start=comma+1;
 if(file.data.length-start!==4*Math.ceil(file.size/3))throw fail('INVALID_MARKDOWN');
 const partial=preview&&file.size>RENDER_POLICY.markdownRenderBytes;
 const cap=RENDER_POLICY.markdownSourcePreviewBytes;
 const end=partial?start+4*Math.ceil(cap/3):file.data.length;
 const raw=atob(file.data.slice(start,end));
 if(!partial&&raw.length!==file.size)throw fail('INVALID_MARKDOWN');
 const bytes=new Uint8Array(partial?Math.min(cap,raw.length):raw.length);
 for(let i=0;i<bytes.length;i++)bytes[i]=raw.charCodeAt(i);
 if(!partial)return decoder.decode(bytes);
 // The prefix may end mid-codepoint; leave that incomplete character out.
 return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes,{stream:true});
}
function fileFor(record){
 if(record.kind==='pdf'&&record.blob instanceof Blob)return {name:record.name,type:'application/pdf',size:record.size,artifactId:record.artifact_id,artifactVersion:record.version,artifactHash:record.sha256,_file:crypto.randomUUID(),_blob:record.blob};
 if(record.kind==='pdf'){const raw=atob(record.data),bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));if(bytes.length!==record.size)throw fail('PDF_SIZE_MISMATCH');return {name:record.name,type:'application/pdf',size:record.size,artifactId:record.artifact_id,artifactVersion:record.version,artifactHash:record.sha256,_file:crypto.randomUUID(),_blob:new Blob([bytes],{type:'application/pdf'})};}
 if(record.kind==='text'){
  const mime=record.mimeType||defaultTextFormats.mimeFor(record.name);
  const meta={name:record.name,type:mime,size:record.size,artifactId:record.artifact_id,artifactVersion:record.version,artifactHash:record.sha256,_file:crypto.randomUUID(),...(record.security?.sandbox_required?{_sandbox:true,_noExecute:true}:{})};
  if(record.blob instanceof Blob)return {...meta,_blob:record.blob};
  const bytes=enc.encode(record.text??'');
  if(bytes.length>RENDER_POLICY.markdownRenderBytes)return {...meta,_blob:new Blob([bytes],{type:mime})};
  let raw='';
  for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return {...meta,size:bytes.length,data:`data:${mime};base64,`+btoa(raw)};
 }
 const bytes=enc.encode(record.text);
 const meta={name:record.name,type:mdType,size:bytes.length,artifactId:record.artifact_id,artifactVersion:record.version,artifactHash:record.sha256,_file:crypto.randomUUID()};
 if(bytes.length>RENDER_POLICY.markdownRenderBytes)return {...meta,_blob:new Blob([bytes],{type:mdType})};
 let raw='';
 for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
 return {...meta,data:'data:text/markdown;base64,'+btoa(raw)};
}
export function createChatArtifacts({actorId,roomId,store,authorize,audit,publish,templateStore,templateMount}){
 let context=null, serial=Promise.resolve();
 const cli=createArtifactCli({actorId,roomId,store,authorize,audit,renderPdf,reviewPdfPage:async options=>(await import('./pdf-review-page.mjs')).reviewPdfPage(options),templateStore,templateMount,analyzeExample,
  exportAttachment:async record=>{
   if(!context?.target)throw fail('ARTIFACT_TARGET_UNAVAILABLE');
   await publish(context.target,fileFor(record),record.guard);
  }});
 function run(options,target){
  const job=serial.then(async()=>{
   context={target};
   try{
    return await cli.run({...options,messageId:target?.id});
   }finally{context=null;}
  });
  serial=job.catch(()=>{});
  return job;
 }
 return {run};
}
