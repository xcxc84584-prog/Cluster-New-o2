import {scan,route,fail} from '../stream/core.mjs';
import {TRANSFER_POLICY as policy} from '../core/ai-main-core.mjs';
const enc=new TextEncoder();
const decoder=()=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
// Report ATX headings and literal matches. Byte offsets always refer to the source snapshot.
export async function locate(blob,args,{verify,progress}){
 const query=args.query,from=Number(args.offset??0),matches=[];
 if(!Number.isSafeInteger(from)||from<0||from>blob.size||query===''||query?.length>256)throw fail('INVALID_ARGUMENT');
 const decode=decoder();
 let pending='',position=0,next=null,fence=null;
 function line(raw){
  const offset=position;position+=enc.encode(raw).length;
  const value=raw.replace(/\r?\n$/,'').replace(/^\uFEFF/,'');
  const marker=value.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
  if(marker){
   if(!fence)fence=marker[1];
   else if(marker[1][0]===fence[0]&&marker[1].length>=fence.length&&!marker[2].trim())fence=null;
  }
  if(offset<from||next!==null)return;
  if(query!==undefined?value.includes(query):!fence&&/^ {0,3}#{1,6}[ \t]+/.test(value)){
   if(matches.length>=64){next=offset;return}
   matches.push({offset,length:position-offset,preview:Array.from(value.slice(0,512)).slice(0,240).join('')});
  }
 }
 try{
  const version=await scan(blob,{verify,progress,phase:'SLICING',consume:block=>{
   const lines=(pending+decode.decode(block,{stream:true})).split('\n');
   pending=lines.pop();
   if(pending.length>policy.chunkBytes)throw fail('MD_LINE_LIMIT');
   for(const text of lines)line(text+'\n');
  }});
  pending+=decode.decode();if(pending)line(pending);
  if(args['if-version']&&args['if-version']!==version)throw fail('STREAM_VERSION_CONFLICT');
  return {version,bytes:blob.size,mode:route({size:blob.size}),matches,next};
 }catch(e){if(e instanceof TypeError)throw fail('UNSUPPORTED_ENCODING');throw e}
}
// The caller owns publication. Invalid/truncated UTF-8 or interrupted writes
// must reject before the caller closes the native temporary writer.
export async function writeMarkdownBlob(target,writer,context){
 if(target.size>policy.stageBytes)throw fail('STREAM_SIZE_LIMIT');
 const decode=decoder();
 function validate(block,{stream=false}={}){
  let text;
  try{text=decode.decode(block,{stream})}catch{throw fail('UNSUPPORTED_ENCODING')}
  if(text.includes('\0'))throw fail('ARTIFACT_INVALID_MARKDOWN');
 }
 const version=await scan(target,{...context,phase:'REASSEMBLING',consume:async block=>{
  validate(block,{stream:true});await writer.write(block);
 }});
 validate();
 return {bytes:target.size,version};
}
export async function patchBlob(blob,args){
 const start=Number(args.offset),length=Number(args.length);
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(length)||start<0||length<0||start+length>blob.size)throw fail('INVALID_RANGE');
 for(const offset of [start,start+length]){
  const byte=new Uint8Array(await blob.slice(offset,offset+1).arrayBuffer())[0];
  if((byte&192)===128)throw fail('INVALID_RANGE');
 }
 const insert=enc.encode(args.data);
 return new Blob([blob.slice(0,start),insert,blob.slice(start+length)]);
}
export async function patchSource(blob,args,writer,context){
 const target=await patchBlob(blob,args);
 await writeMarkdownBlob(target,writer,context);
 return target.size;
}
