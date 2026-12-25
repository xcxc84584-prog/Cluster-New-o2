import {CHAT_POLICY,byteSize} from '../core/ai-profile.mjs';
// Both parsers remain authoritative. Root recognition selects a parser only.
import {parse} from '../command-core/registry.mjs';
import {parsePluginCommand} from '../plugin-core/gateway.mjs';
import {defaultPluginRegistry} from '../plugin-core/registry.mjs';
import {IMAGINE_WEB_POLICY} from '../core/ai-main-core.mjs';
import {DETERMINISTIC_NATIVE_WEB_ERRORS} from '../web/native-search.mjs';
import {DETERMINISTIC_LPS_ERRORS,DETERMINISTIC_COLLAB_ERRORS} from '../core/execution-contract.mjs';
const classification={'document.index':'SEARCH','document.search':'SEARCH','document.patch':'UPDATE','file.inspect':'READ','file.append':'UPDATE','file.read':'READ','file.create':'WRITE','file.write':'UPDATE','file.delete':'DELETE','fold.create':'WRITE','fold.list':'SEARCH','mount.list':'SEARCH'};
const pluginRoots=new Set(defaultPluginRegistry.commands.map(c=>c.plugin));
const dedicated={imagine_cli:'imagine',web_cli:'web'};
const errorCode=(e,fallback)=>typeof e?.code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(e.code)?e.code:fallback;
const fail=code=>Object.assign(Error(code),{code});
const deterministic=new Set(['INVALID_TOOL_ARGUMENT','UNKNOWN_TOOL','UNKNOWN_COMMAND','MODE_NOT_IMPLEMENTED','INVALID_ARGUMENT','PLUGIN_UNKNOWN_COMMAND','PLUGIN_INVALID_COMMAND','PLUGIN_INVALID_ARGUMENTS','PLUGIN_INLINE_BINARY_REJECTED','PLUGIN_PAYLOAD_REQUIRED','PLUGIN_UNAVAILABLE','PLUGIN_AUTH_NOT_CONFIGURED','PLUGIN_PROVIDER_UNAVAILABLE','IMAGINE_PROVIDER_UNAVAILABLE','IMAGINE_PROVIDER_NOT_CONFIGURED','IMAGINE_MODEL_UNSUPPORTED','IMAGINE_AUTH_FAILED','IMAGINE_QUOTA_EXCEEDED','IMAGINE_PROVIDER_TIMEOUT','IMAGINE_INVALID_RESPONSE','IMAGINE_PERMISSION_DENIED','IMAGINE_BUDGET_EXCEEDED','IMAGINE_INVALID_ARGUMENTS','IMAGINE_DUPLICATE_REQUEST','IMAGINE_PROVIDER_REJECTED','IMAGINE_RATE_LIMITED','WEB_SEARCH_PROVIDER_UNAVAILABLE','WEB_PROBE_UNAVAILABLE','IMAGINE_CODEC_UNAVAILABLE','PLUGIN_MCP_UNAVAILABLE','COMMAND_DENIED','PLUGIN_PERMISSION_DENIED','RWXD_DENIED','WEB_SSRF_BLOCKED','WEB_EGRESS_UNPINNED','WEB_INVALID_URL','WEB_UNSAFE_PROTOCOL','WEB_URL_CREDENTIALS_FORBIDDEN','WEB_INVALID_CONFIG','WEB_PROVIDER_NOT_FOUND','WEB_UNSUPPORTED_METHOD','IMAGINE_INVALID_HEADER','IMAGINE_MIME_MISMATCH','IMAGINE_DIMENSIONS_EXCEEDED','IMAGINE_UNSUPPORTED_FORMAT',...DETERMINISTIC_LPS_ERRORS,...DETERMINISTIC_COLLAB_ERRORS,...DETERMINISTIC_NATIVE_WEB_ERRORS]);

export const confirmedToolFailure=result=>{
 const code=typeof result?.error==='string'?result.error:result?.error?.code||result?.error_code;
 return ['ERROR','DENIED'].includes(result?.status)&&deterministic.has(code)&&
  (Boolean(result.diagnostic)||typeof result.error==='object'||['COMMAND_DENIED','RWXD_DENIED'].includes(code));
};
const safeStreamFields=error=>{
 if(!error||typeof error!=='object')return {};
 const out={};
 if(typeof error.phase==='string'&&/^[A-Z0-9_]{1,48}$/.test(error.phase))out.phase=error.phase;
 if(typeof error.media_type==='string'&&/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(error.media_type))out.media_type=error.media_type.slice(0,64);
 if(Number.isSafeInteger(error.http_status)&&error.http_status>=100&&error.http_status<=599)out.http_status=error.http_status;
 for(const k of ['bytes_read','meta_bytes','image_fields','declared_manifest_bytes'])if(Number.isSafeInteger(error[k])&&error[k]>=0)out[k]=error[k];
 if(Array.isArray(error.field_summary)){
  out.field_summary=error.field_summary.slice(0,16).map(x=>x&&typeof x==='object'?{
   path:typeof x.path==='string'&&x.path.startsWith('$')?x.path.replace(/[^A-Za-z0-9_.\[\]$-]/g,'_').slice(0,96):'$',
   type:/^(object|array|string|number|boolean|null|b64_string|unknown)$/.test(x.type||'')?x.type:'unknown',
   bytes:Number.isSafeInteger(x.bytes)&&x.bytes>=0?x.bytes:0,
  }:null).filter(Boolean);
 }
 return out;
};
export function toolFailure(error,descriptor=null){
 const code=errorCode(error,'INVALID_TOOL_ARGUMENT');
 const spec=descriptor?.spec||defaultPluginRegistry.resolve(error?.command);
 const retryable=!deterministic.has(code);
 const retryAfterMs=retryable?(/RATE_LIMITED/.test(code)?1000:/TIMEOUT|NETWORK_ERROR/.test(code)?500:null):null;
 const stage=/^(PREFLIGHT|PROVIDER_RESOLUTION|PROVIDER_REQUEST|PROVIDER_RESPONSE|PUBLISH)$/.test(error?.stage||'')?error.stage:null;
 const imageDiagnostic=code.startsWith('IMAGINE_')&&stage?{
  error_code:code,stage,provider:error.provider==='openai'?'openai':null,
  model:IMAGINE_WEB_POLICY.imagineModels.includes(error.model)?error.model:null,
  ...(typeof error.reason_code==='string'&&/^[A-Z_]{1,64}$/.test(error.reason_code)?{reason_code:error.reason_code}:{}),
  ...(typeof error.provider_request_submitted==='boolean'?{provider_request_submitted:error.provider_request_submitted}:{}),
  ...(typeof error.location==='string'&&/^modules\/[a-z0-9/_-]+\.mjs(?::[A-Za-z0-9_.-]+)?$/.test(error.location)?{location:error.location,module:error.location.split(':')[0]}:{}),
  ...safeStreamFields(error),
 }:{};
 const safeArgDiag=error?.diagnostic&&typeof error.diagnostic==='object'?error.diagnostic:null;
 const cliDiag=(code==='MODE_NOT_IMPLEMENTED'||code==='UNKNOWN_COMMAND'||code==='INVALID_ARGUMENT'||code==='PLUGIN_INVALID_ARGUMENTS')&&safeArgDiag?{
  ...(typeof safeArgDiag.command_path==='string'?{command_path:safeArgDiag.command_path.slice(0,96)}:{}),
  ...(typeof safeArgDiag.command==='string'&&!spec?{command:safeArgDiag.command.slice(0,96)}:{}),
  ...(safeArgDiag.schema_version!==undefined?{schema_version:safeArgDiag.schema_version}:{}),
  ...(typeof safeArgDiag.requested_mode==='string'?{requested_mode:safeArgDiag.requested_mode.slice(0,32)}:{}),
  ...(Array.isArray(safeArgDiag.expected_modes)?{expected_modes:safeArgDiag.expected_modes.slice(0,8)}:{}),
  ...(typeof safeArgDiag.reason_code==='string'&&/^[A-Z_]{1,64}$/.test(safeArgDiag.reason_code)?{reason_code:safeArgDiag.reason_code}:{}),
  ...(Array.isArray(safeArgDiag.invalid_fields)?{invalid_fields:safeArgDiag.invalid_fields.slice(0,16).map(v=>String(v).slice(0,48))}:{}),
  ...(safeArgDiag.expected_types&&typeof safeArgDiag.expected_types==='object'?{expected_types:safeArgDiag.expected_types}:{}),
 }:{};
 const diagnostic={code,retryable,...imageDiagnostic,...cliDiag,...(retryAfterMs!==null?{retry_after_ms:retryAfterMs}:{}),...(spec?{command:spec.path}:{}),
  ...(Array.isArray(error?.missing)?{missing:spec?error.missing.filter(k=>spec.required.includes(k)):error.missing.slice(0,16).map(v=>String(v).slice(0,48))}:{}),
  ...(code==='PLUGIN_PAYLOAD_REQUIRED'?{hint:'Use the dedicated plugin tool with its structured payload.'}:{}),
  ...(/PROVIDER_UNAVAILABLE$|PROBE_UNAVAILABLE$/.test(code)?{hint:'Configure the required provider before retrying.'}:{}),
 };
 return descriptor?.plugin||error?.plugin||code.startsWith('PLUGIN_')?{status:'ERROR',error:diagnostic,...(error?.receipt?{receipt:error.receipt}:{})}:{status:'ERROR',error:code,diagnostic,...(error?.receipt?{receipt:error.receipt}:{})};
}
function parsePluginPayload(raw,plugin){
 if(raw==null)return null;
 if(typeof raw==='object'&&!Array.isArray(raw))return raw;
 if(typeof raw==='string'){
  let parsed;
  try{parsed=JSON.parse(raw)}catch{throw Object.assign(fail('PLUGIN_INVALID_ARGUMENTS'),{plugin});}
  if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))return parsed;
  throw Object.assign(fail('PLUGIN_INVALID_ARGUMENTS'),{plugin});
 }
 throw Object.assign(fail('PLUGIN_INVALID_ARGUMENTS'),{plugin});
}
export function describeCall(call){
 const name=call?.function?.name,expected=Object.hasOwn(dedicated,name)?dedicated[name]:null;
 if(name!=='wps'&&!expected)throw fail('UNKNOWN_TOOL');
 let args;try{args=JSON.parse(call.function.arguments)}catch{throw fail('INVALID_TOOL_ARGUMENT')}
 if(!args||typeof args!=='object'||Array.isArray(args)||typeof args.command!=='string'||
  (expected?Object.keys(args).some(k=>k!=='command'&&k!=='payload'):Object.keys(args).length!==1))throw fail('INVALID_TOOL_ARGUMENT');
 const root=args.command.trim().split(/\s+/,1)[0];
 if(expected||pluginRoots.has(root)){
  try{
   const payload=expected?parsePluginPayload(args.payload,expected):null;
   const {spec,params}=parsePluginCommand(args.command);
   if(expected&&spec.plugin!==expected)throw Object.assign(fail('PLUGIN_INVALID_ARGUMENTS'),{command:spec.path});
   const op=spec.rwxd==='W'?'WRITE':spec.rwxd==='D'?'DELETE':spec.rwxd==='X'?'USE':spec.plugin==='web'?'SEARCH':'READ';
   return {command:args.command,plugin:spec.plugin,action:spec.action,op,target:spec.plugin.toUpperCase()+' · '+spec.action,spec,params,payload};
  }catch(error){error.plugin=expected||root;throw error;}
 }
 const parsed=parse(args.command,64,{internal:true});
 return {command:args.command,op:classification[parsed.action]||'USE',target:parsed.md?'MD · '+parsed.action:parsed.pdf?'PDF · '+parsed.action:parsed.command,parsedArgs:parsed.args};
}

// Same registered plugin call regardless of wrapper, flag order or JSON spacing.
// The signature is only held in the existing per-run repetition map, never logged.
export function toolSignature(call,descriptor=null,error=null){
 const fallback=call.function?.name+'\u001f'+call.function?.arguments;
 const canonical=value=>JSON.stringify(value,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
 try{
  if(descriptor?.plugin)return canonical([descriptor.spec.id,descriptor.params,descriptor.payload]);
  if(error?.plugin){const args=JSON.parse(call.function.arguments);return canonical(['plugin-invalid',args.command.trim(),args.payload??null]);}
 }catch{}
 return fallback;
}
export async function invokeWPSTool(call,invoke,emit,signal,{descriptor=null,error=null,cached=null}={}){
 const start=performance.now(),id=call.id;
 try{if(error)throw error;descriptor??=describeCall(call);if(descriptor.plugin)throw Object.assign(fail('PLUGIN_UNAVAILABLE'),{plugin:descriptor.plugin})}catch(e){const result=toolFailure(e,descriptor);emit({type:'tool',id,op:descriptor?.op||'USE',target:descriptor?.target||'wps',data:{state:'error',status:'ERROR',error:result.diagnostic?.code||result.error?.code,durationMs:Math.round(performance.now()-start)}});return result}
 emit({type:'tool',id,op:descriptor.op,target:descriptor.target,data:{state:'running'}});
 let result;
 try{signal.throwIfAborted();result=cached||await invoke(descriptor.command,signal,progress=>{
   emit({type:'tool',id,op:descriptor.op,target:descriptor.target,data:{...progress,state:'running',intermediate:true}});
  })}catch(e){result={status:'ERROR',error:signal.aborted?'CANCELLED':/^[A-Z_]{1,64}$/.test(e?.code||'')?e.code:'WPS_UNAVAILABLE'}}
 const status=result?.status||'ERROR',errorCodeValue=result?.error||null;
 emit({type:'tool',id,op:descriptor.op,target:descriptor.target,data:{state:status==='SUCCESS'?'done':status==='CANCELLED'?'stopped':'error',status,error:errorCodeValue,durationMs:Math.round(performance.now()-start),operationId:result?.id||null,intermediate:false,
 ...(result?.result?.state?{phase:result.result.state==='TRANSFERRING'&&result.result.missing?.length?'WAIT_CHUNK':result.result.state,done:result.result.bytes,total:result.result.size}:{}),resultSummary:result?.result?{bytes:typeof result.result.bytes==='number'?result.result.bytes:null,entries:Array.isArray(result.result.entries)?result.result.entries.length:null}:null}});
 const encoded=JSON.stringify(result);
 if(byteSize(encoded)>CHAT_POLICY.maxToolResultBytes)return {status:'ERROR',error:'MODEL_RESULT_LIMIT',execution_status:status};
 return result;
}
