// Chat binds artifact tools to the actor, current room lease and an actual
// message; provider payloads never supply any of those identities.
import {createArtifactCli} from '../artifact/cli.mjs';
const mdType='text/markdown';
const enc=new TextEncoder();
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const fail=code=>Object.assign(new Error(code),{code});
export const isMarkdownFile=file=>/\.(md|markdown)$/i.test(file?.name||'')&&Number.isSafeInteger(file?.size)&&file.size>=0&&file.size<=2*1024*1024;
export function markdownText(file){
 if(!isMarkdownFile(file)||typeof file.data!=='string')throw fail('INVALID_MARKDOWN');
 const comma=file.data.indexOf(',');
 if(comma<0||!file.data.slice(0,comma).endsWith(';base64'))throw fail('INVALID_MARKDOWN');
 const raw=atob(file.data.slice(comma+1));
 if(raw.length!==file.size)throw fail('INVALID_MARKDOWN');
 return decoder.decode(Uint8Array.from(raw,c=>c.charCodeAt(0)));
}
function fileFor(record){
 const bytes=enc.encode(record.text);
 let raw='';
 for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
 return {name:record.name,type:mdType,size:bytes.length,data:'data:text/markdown;base64,'+btoa(raw),
  artifactId:record.artifact_id,artifactVersion:record.version,artifactHash:record.sha256,_file:crypto.randomUUID()};
}
export function createChatArtifacts({actorId,roomId,store,authorize,audit,publish}){
 let context=null, serial=Promise.resolve();
 const cli=createArtifactCli({actorId,roomId,store,authorize:detail=>authorize(detail,context?.remote),audit,
  exportAttachment:async record=>{
   if(!context?.target)throw fail('ARTIFACT_TARGET_UNAVAILABLE');
   await publish(context.target,fileFor(record),record.guard);
  }});
 function run(options,target){
  const job=serial.then(async()=>{
   context={target,remote:options.source==='mcp'?options.remote:undefined};
   try{
    return await cli.run({...options,messageId:target?.id});
   }finally{context=null;}
  });
  serial=job.catch(()=>{});
  return job;
 }
 return {run};
}
