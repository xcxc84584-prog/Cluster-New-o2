// Scope is captured by the trusted runtime, not supplied by model arguments.
// No generic shell, direct native writer, or unrestricted remote command port.
import {parse,commandFor,usage} from '../../modules/command-core/registry.mjs';
import {encode} from '../../modules/stream/core.mjs';
const fail=code=>Object.assign(Error(code),{code});
const supported=['wps direct file inspect','wps direct file read','wps direct file create','wps direct file write','wps direct file delete','wps stream read'];
const hash=/^[a-f0-9]{64}$/;
const maxRead=65536;
export function createScopedCommandGateway({staging,authorizeCommand,delegateCommand=null}){
 if(!staging?.attach||!staging?.stage||!staging?.read||typeof authorizeCommand!=='function')throw fail('COLLAB_COMMAND_PORT_REQUIRED');
 function bind(scope,signal){
  const trusted=Object.freeze({...scope});
  // This is a capability-aware implementation catalogue, not an authorization
  // receipt. Every actual call requires independent current policy approval.
  const check=()=>signal?.throwIfAborted();
  async function invoke(command,{operationId}={}){
   check();
   const request=parse(command,64,{internal:true});
   if(!supported.includes(request.command)){
    if(typeof delegateCommand!=='function')throw fail('COLLAB_COMMAND_NOT_IMPLEMENTED');
    const policyGuard=await authorizeCommand(trusted,request);
    if(typeof policyGuard!=='function')throw fail('COMMAND_DENIED');
    const guard=async()=>{check();if(await policyGuard()===false)throw fail('COMMAND_DENIED');check()};
    await guard();
    const res=await delegateCommand(command,{scope:trusted,operationId,signal,guard});
    return res;
   }
   const policyGuard=await authorizeCommand(trusted,request);
   if(typeof policyGuard!=='function')throw fail('COMMAND_DENIED');
   const guard=async()=>{check();if(await policyGuard()===false)throw fail('COMMAND_DENIED');check()};
   await guard();
   const args=request.args,resource=Object.freeze({resource:args.resource,path:args.path??null});
   const version=args['if-version'];
   if(['file.write','file.delete'].includes(request.action)&&!hash.test(version||''))throw fail('VERSION_REQUIRED');
   await staging.attach(trusted,resource,{guard});
   const info=await staging.inspect(trusted,resource,{guard});
   await guard();
   if(request.action==='file.inspect')return {resource:info.entry.resource,revision:info.revision,version:info.entry.current?.hash??null,size:info.entry.current?.size??null,staged:true};
   if(['file.read','stream.read'].includes(request.action)){
    const current=info.entry.current;if(!current)throw fail('COLLAB_WORKSPACE_NOT_FOUND');
    if(version!==undefined&&version!==current.hash)throw fail('COLLAB_WORKSPACE_VERSION_CONFLICT');
    const number=(value,fallback)=>value===undefined?fallback:/^\d+$/.test(value)&&Number.isSafeInteger(Number(value))?Number(value):NaN;
    const offset=number(args.offset,0),length=number(args.length,current.size-offset);
    if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||length<0||length>maxRead||offset+length>current.size)throw fail('COLLAB_CONTENT_LIMIT');
    const output=new Uint8Array(length);let cursor=0;
    // Keep response memory bounded, even while manifest integrity is checked.
    for await(const part of staging.read(trusted,resource,{guard,version:current.hash})){
     await guard();const start=Math.max(offset,cursor),end=Math.min(offset+length,cursor+part.length);
     if(end>start)output.set(part.subarray(start-cursor,end-cursor),start-offset);
     cursor+=part.length;
    }
    await guard();
    return {staged:true,version:current.hash,bytes:output.length,offset,total:current.size,encoding:request.action==='stream.read'||args.encoding==='base64'?'base64':'utf8',data:request.action==='stream.read'||args.encoding==='base64'?encode(output):new TextDecoder('utf-8',{fatal:true}).decode(output)};
   }
   const kind={'file.create':'CREATE','file.write':'UPDATE','file.delete':'DELETE'}[request.action];
   const blob=kind==='DELETE'?null:new Blob([args.encoding==='base64'?Uint8Array.from(atob(args.data??''),c=>c.charCodeAt(0)):args.data??'']);
   await guard();
   const receipt=await staging.stage(trusted,{resource,operationId,kind,before:kind==='CREATE'?null:version,blob,expected:info.revision,guard});
   // Never relabel a persisted staged operation as a failed write on a late
   // cancellation. The caller can replay the same operationId safely.
   return {...receipt,staged:true};
  }
  return Object.freeze({catalog:Object.freeze(supported.map(id=>usage(commandFor(id)))),invoke});
 }
 return Object.freeze({bind});
}
