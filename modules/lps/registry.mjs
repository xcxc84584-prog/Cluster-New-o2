// Flat ROOT LPS command specification, structured argument validator, and export (PR-03).
// Never builds shell command strings via unchecked concatenation.
import {lpsError,validateRootId} from './contracts.mjs';

const SHELL_META_RE=/[;&|`$<>\r\n]/;
const ARG_KEY_RE=/^[a-zA-Z0-9_.-]{1,64}$/;
const MAX_ARGS_BYTES=65536;

export function validateLpsRootSpec({id,name,description='',source_command=null}={}){
 const cleanId=validateRootId(id);
 const cleanName=String(name||cleanId).trim();
 if(!cleanName||cleanName.length>128||/[\r\n\0]/.test(cleanName)){
  throw lpsError('LPS_INVALID_COMMAND','Invalid ROOT command display name');
 }
 if(SHELL_META_RE.test(cleanName)){
  throw lpsError('LPS_SHELL_INJECTION_REJECTED','Shell metacharacters are forbidden in command name');
 }
 const cleanDesc=String(description||'').trim();
 if(cleanDesc.length>512||/[\0]/.test(cleanDesc)){
  throw lpsError('LPS_INVALID_COMMAND','Description exceeds 512 characters or contains NUL');
 }
 let cleanSource=null;
 if(source_command!==null&&source_command!==undefined&&String(source_command).trim()!==''){
  cleanSource=String(source_command).trim();
  if(cleanSource.length>200||SHELL_META_RE.test(cleanSource)){
   throw lpsError('LPS_INVALID_COMMAND','Invalid source_command reference');
  }
 }
 return Object.freeze({
  id:cleanId,
  name:cleanName,
  description:cleanDesc,
  source_command:cleanSource,
  kind:'ROOT',
 });
}

function validateArgValue(val,depth=0){
 if(depth>1)throw lpsError('LPS_INVALID_ARGUMENTS','Nested argument objects are not permitted');
 if(val===null||typeof val==='boolean'||(typeof val==='number'&&Number.isFinite(val)))return val;
 if(typeof val==='string'){
  if(val.length>8192||val.includes('\0'))throw lpsError('LPS_INVALID_ARGUMENTS','Argument string exceeds limit or contains NUL');
  return val;
 }
 if(Array.isArray(val)){
  if(val.length>64)throw lpsError('LPS_INVALID_ARGUMENTS','Argument array exceeds 64 items');
  return Object.freeze(val.map(item=>{
   if(typeof item!=='string'&&typeof item!=='number'&&typeof item!=='boolean')throw lpsError('LPS_INVALID_ARGUMENTS','Array arguments must be primitive');
   return validateArgValue(item,depth+1);
  }));
 }
 throw lpsError('LPS_INVALID_ARGUMENTS','Unsupported argument value type');
}

export function parseLpsExecutionArgs(rawArgs){
 if(rawArgs===undefined||rawArgs===null||rawArgs==='')return Object.freeze({});
 let parsed=rawArgs;
 if(typeof rawArgs==='string'){
  if(new TextEncoder().encode(rawArgs).byteLength>MAX_ARGS_BYTES){
   throw lpsError('LPS_INVALID_ARGUMENTS','Arguments exceed 64 KiB limit');
  }
  try{parsed=JSON.parse(rawArgs);}catch{throw lpsError('LPS_INVALID_ARGUMENTS','Arguments must be valid JSON object');}
 }
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)){
  throw lpsError('LPS_INVALID_ARGUMENTS','Arguments must be a JSON object');
 }
 const entries=Object.entries(parsed);
 if(entries.length>64)throw lpsError('LPS_INVALID_ARGUMENTS','Too many argument keys');
 const out=Object.create(null);
 for(const [k,v] of entries){
  if(!ARG_KEY_RE.test(k))throw lpsError('LPS_INVALID_ARGUMENTS',`Invalid argument key: ${k}`);
  out[k]=validateArgValue(v,0);
 }
 const serialized=JSON.stringify(out);
 if(new TextEncoder().encode(serialized).byteLength>MAX_ARGS_BYTES){
  throw lpsError('LPS_INVALID_ARGUMENTS','Serialized arguments exceed 64 KiB limit');
 }
 return Object.freeze(out);
}

export function validateWorkingDirectory(dir){
 if(dir===undefined||dir===null||dir==='')return null;
 const s=String(dir).trim();
 if(!s||s.length>1024||/[\0\r\n;|&|`$<>]/.test(s))throw lpsError('LPS_INVALID_PATH','Invalid working directory');
 if(s.split(/[\\/]/).some(part=>part==='..'))throw lpsError('LPS_INVALID_PATH','Path traversal rejected in working directory');
 return s;
}

export function exportLpsCommandCatalog(commands,locale='zh'){
 return JSON.stringify({
  schema:1,
  type:'lps-command-registry',
  locale,
  exported_at:new Date().toISOString(),
  commands:commands.map(c=>({
   id:c.id,
   name:c.name,
   description:c.description,
   permission:c.permission,
   inherited_from:c.inherited_from??null,
   revision:c.revision??1,
   registered_at:c.registered_at??null,
  })),
 },null,2);
}
