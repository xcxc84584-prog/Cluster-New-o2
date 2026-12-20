import {CHAT_POLICY,byteSize} from '../core/ai-profile.mjs';
// Uses the public registered command parser, never shell execution.
import {parse} from '../command-core/registry.mjs';
const classification={'document.index':'SEARCH','document.search':'SEARCH','document.patch':'UPDATE','file.inspect':'READ','file.append':'UPDATE','file.read':'READ','file.create':'WRITE','file.write':'UPDATE','file.delete':'DELETE','fold.create':'WRITE','fold.list':'SEARCH','mount.list':'SEARCH'};
export function describeCall(call){
 if(call.function?.name!=='wps')throw Object.assign(Error('UNKNOWN_TOOL'),{code:'UNKNOWN_TOOL'});
 const args=JSON.parse(call.function.arguments);if(typeof args.command!=='string'||Object.keys(args).length!==1)throw Error('INVALID_TOOL_ARGUMENT');
 const parsed=parse(args.command,64,{internal:true});
 return {command:args.command,op:classification[parsed.action]||'USE',target:parsed.md?'MD · '+parsed.action:parsed.pdf?'PDF · '+parsed.action:parsed.command};
}
export async function invokeWPSTool(call,invoke,emit,signal){
 const start=performance.now(),id=call.id;let descriptor;
 try{descriptor=describeCall(call)}catch{const error='INVALID_TOOL_ARGUMENT';emit({type:'tool',id,op:'USE',target:'wps',data:{state:'error',status:'ERROR',error,durationMs:Math.round(performance.now()-start)}});return {status:'ERROR',error}}
 emit({type:'tool',id,op:descriptor.op,target:descriptor.target,data:{state:'running'}});
 let result;
 try{signal.throwIfAborted();result=await invoke(descriptor.command,signal,progress=>{
   emit({type:'tool',id,op:descriptor.op,target:descriptor.target,data:{...progress,state:'running',intermediate:true}});
  })}catch(e){result={status:'ERROR',error:signal.aborted?'CANCELLED':/^[A-Z_]{1,64}$/.test(e?.code||'')?e.code:'WPS_UNAVAILABLE'}}
 const status=result?.status||'ERROR',error=result?.error||null;
 emit({type:'tool',id,op:descriptor.op,target:descriptor.target,data:{state:status==='SUCCESS'?'done':status==='CANCELLED'?'stopped':'error',status,error,durationMs:Math.round(performance.now()-start),operationId:result?.id||null,intermediate:false,
 ...(result?.result?.state?{phase:result.result.state==='TRANSFERRING'&&result.result.missing?.length?'WAIT_CHUNK':result.result.state,done:result.result.bytes,total:result.result.size}:{}),resultSummary:result?.result?{bytes:typeof result.result.bytes==='number'?result.result.bytes:null,entries:Array.isArray(result.result.entries)?result.result.entries.length:null}:null}});
 // No accidental unbounded data transfer, and no claim of a successful read if omitted.
 const encoded=JSON.stringify(result);
 if(byteSize(encoded)>CHAT_POLICY.maxToolResultBytes)return {status:'ERROR',error:'MODEL_RESULT_LIMIT',execution_status:status};
 return result;
}
