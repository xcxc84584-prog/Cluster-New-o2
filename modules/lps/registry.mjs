// Flat ROOT LPS command specification, structured argument validator, and export (PR-03).
// Never builds shell command strings via unchecked concatenation.
import {LPS_POLICY} from '../core/ai-main-core.mjs';
import {lpsError,validateRootId} from './contracts.mjs';

const SHELL_META_RE=/[;&|`$<>\r\n]/;
const EXE_META_RE=/[;&|`$<>"\r\n\0]/;
const PS_TARGET_RE=/^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const PS_ARG_META_RE=/[;&|`$(){}<>\r\n\0]/;
const ARG_KEY_RE=/^[a-zA-Z0-9_.-]{1,64}$/;
const FLAG_RE=/^-{1,2}[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/;
const MAX_ARGS_BYTES=65536;
const MAX_FIXED_ARGS=32;
const MAX_SCHEMA_KEYS=32;
const MAX_ALLOWED_DIRS=16;
export const LPS_EXECUTION_KINDS=Object.freeze(['executable','powershell_cmdlet','powershell_alias']);

export function validateExecutionKind(kind){
 if(kind===null||kind===undefined||kind==='')return 'executable';
 const s=String(kind).trim().toLowerCase();
 if(!LPS_EXECUTION_KINDS.includes(s)){
  throw lpsError('LPS_INVALID_COMMAND',`Unsupported execution_kind: ${s}`);
 }
 return s;
}

export function validateExecutable(exe){
 if(exe===null||exe===undefined||exe==='')return null;
 const s=String(exe).trim();
 if(!s||s.length>260||EXE_META_RE.test(s)){
  throw lpsError('LPS_INVALID_EXECUTABLE','Invalid executable path or name');
 }
 if(s.split(/[\\/]/).some(part=>part==='..')){
  throw lpsError('LPS_INVALID_EXECUTABLE','Path traversal rejected in executable');
 }
 return s;
}

function validateFixedArgs(raw){
 if(raw===null||raw===undefined)return Object.freeze([]);
 if(!Array.isArray(raw)||raw.length>MAX_FIXED_ARGS){
  throw lpsError('LPS_INVALID_COMMAND','fixed_args must be an array of at most 32 strings');
 }
 return Object.freeze(raw.map(item=>{
  if(typeof item!=='string'||item.length>1024||item.includes('\0')){
   throw lpsError('LPS_INVALID_COMMAND','Each fixed_args entry must be a string <= 1024 chars without NUL');
  }
  return item;
 }));
}

function validateArgSchema(raw){
 if(raw===null||raw===undefined)return Object.freeze({});
 if(typeof raw!=='object'||Array.isArray(raw)){
  throw lpsError('LPS_INVALID_COMMAND','arg_schema must be a plain object');
 }
 const entries=Object.entries(raw);
 if(entries.length>MAX_SCHEMA_KEYS){
  throw lpsError('LPS_INVALID_COMMAND','arg_schema exceeds 32 entries');
 }
 const out=Object.create(null);
 for(const [key,rule] of entries){
  if(!ARG_KEY_RE.test(key)||!rule||typeof rule!=='object'||Array.isArray(rule)){
   throw lpsError('LPS_INVALID_COMMAND',`Invalid arg_schema entry: ${key}`);
  }
  if(!['string','number','boolean'].includes(rule.type)){
   throw lpsError('LPS_INVALID_COMMAND',`Unsupported arg_schema type for ${key}`);
  }
  if(rule.flag!==undefined&&rule.flag!==null&&!FLAG_RE.test(String(rule.flag))){
   throw lpsError('LPS_INVALID_COMMAND',`Invalid flag in arg_schema for ${key}`);
  }
  if(rule.pattern!==undefined&&rule.pattern!==null){
   const pat=String(rule.pattern);
   if(pat.length>128)throw lpsError('LPS_INVALID_COMMAND',`Pattern too long for ${key}`);
   try{new RegExp(pat);}catch{throw lpsError('LPS_INVALID_COMMAND',`Invalid regex pattern for ${key}`);}
  }
  if(rule.enum!==undefined&&rule.enum!==null){
   if(!Array.isArray(rule.enum)||rule.enum.length>64||!rule.enum.every(v=>typeof v===rule.type)){
    throw lpsError('LPS_INVALID_COMMAND',`Invalid enum in arg_schema for ${key}`);
   }
  }
  if(rule.maxLength!==undefined&&rule.maxLength!==null){
   if(!Number.isInteger(rule.maxLength)||rule.maxLength<1||rule.maxLength>8192){
    throw lpsError('LPS_INVALID_COMMAND',`Invalid maxLength in arg_schema for ${key}`);
   }
  }
  out[key]=Object.freeze({
   type:rule.type,
   ...(rule.flag?{flag:String(rule.flag)}:{}),
   required:Boolean(rule.required),
   positional:Boolean(rule.positional),
   ...(rule.pattern?{pattern:String(rule.pattern)}:{}),
   ...(rule.enum?{enum:Object.freeze([...rule.enum])}:{}),
   ...(rule.maxLength?{maxLength:rule.maxLength}:{}),
  });
 }
 return Object.freeze(out);
}

function validateAllowedDirs(raw){
 if(raw===null||raw===undefined)return Object.freeze([]);
 if(!Array.isArray(raw)||raw.length>MAX_ALLOWED_DIRS){
  throw lpsError('LPS_INVALID_PATH','allowed_working_directories must be an array of at most 16 directories');
 }
 return Object.freeze(raw.map(validateWorkingDirectory).filter(Boolean));
}

function validateTimeoutSec(raw){
 if(raw===null||raw===undefined||raw==='')return LPS_POLICY.defaultTaskTimeoutSec;
 const n=typeof raw==='number'?raw:typeof raw==='string'&&/^\d+$/.test(raw.trim())?Number(raw.trim()):NaN;
 if(!Number.isInteger(n)||n<1||n>LPS_POLICY.maxTaskTimeoutSec){
  throw lpsError('LPS_INVALID_COMMAND',`timeout_sec must be an integer between 1 and ${LPS_POLICY.maxTaskTimeoutSec}`);
 }
 return n;
}

export function validateLpsRootSpec({
 id,
 name,
 description='',
 source_command=null,
 executable=null,
 execution_kind='executable',
 fixed_args=null,
 arg_schema=null,
 default_working_directory=null,
 allowed_working_directories=null,
 timeout_sec=null,
}={}){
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
 const cleanExecKind=validateExecutionKind(execution_kind);
 const cleanExecutable=validateExecutable(executable);
 if(cleanExecKind!=='executable'&&cleanExecutable&&!PS_TARGET_RE.test(cleanExecutable)){
  throw lpsError('LPS_INVALID_EXECUTABLE','PowerShell cmdlet/alias target must match /^[A-Za-z][A-Za-z0-9_-]{0,63}$/');
 }
 const cleanFixedArgs=validateFixedArgs(fixed_args);
 if(cleanExecKind!=='executable'&&cleanFixedArgs.some(a=>PS_ARG_META_RE.test(a))){
  throw lpsError('LPS_SHELL_INJECTION_REJECTED','PowerShell metacharacters are forbidden in fixed_args');
 }
 return Object.freeze({
  id:cleanId,
  name:cleanName,
  description:cleanDesc,
  source_command:cleanSource,
  executable:cleanExecutable,
  execution_kind:cleanExecKind,
  fixed_args:cleanFixedArgs,
  arg_schema:validateArgSchema(arg_schema),
  default_working_directory:validateWorkingDirectory(default_working_directory),
  allowed_working_directories:validateAllowedDirs(allowed_working_directories),
  timeout_sec:validateTimeoutSec(timeout_sec),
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
 if(rawArgs===undefined||rawArgs===null||rawArgs==='')return Object.freeze(Object.create(null));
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

function normalizeDirPrefix(p){
 return String(p).trim().replaceAll('\\','/').replace(/\/+/g,'/').replace(/\/$/,'').toLowerCase();
}

export function resolveLpsExecutionPlan(spec,rawArgs,{workingDirectory=null,expectedRevision=null}={}){
 if(!spec||typeof spec!=='object')throw lpsError('LPS_COMMAND_NOT_FOUND','ROOT command spec missing');
 if(expectedRevision!==null&&expectedRevision!==undefined&&expectedRevision!==''&&Number(expectedRevision)!==Number(spec.revision)){
  throw lpsError('LPS_COMMAND_VERSION_MISMATCH',`Expected revision ${expectedRevision}, got ${spec.revision}`);
 }
 const executionKind=validateExecutionKind(spec.execution_kind??'executable');
 const rawExecutable=validateExecutable(spec.executable);
 if(!rawExecutable){
  throw lpsError('LPS_COMMAND_NOT_EXECUTABLE',`ROOT command "${spec.id}" has no registered executable`);
 }
 if(executionKind!=='executable'&&!PS_TARGET_RE.test(rawExecutable)){
  throw lpsError('LPS_INVALID_EXECUTABLE','PowerShell cmdlet/alias target must match /^[A-Za-z][A-Za-z0-9_-]{0,63}$/');
 }
 const parsedArgs=parseLpsExecutionArgs(rawArgs);
 const schema=spec.arg_schema&&typeof spec.arg_schema==='object'?spec.arg_schema:{};
 const schemaEntries=Object.entries(schema);
 for(const key of Object.keys(parsedArgs)){
  if(!Object.hasOwn(schema,key)){
   throw lpsError('LPS_INVALID_ARGUMENTS',`Undeclared argument "${key}" for command "${spec.id}"`);
  }
 }
 const fixedArgs=validateFixedArgs(spec.fixed_args||[]);
 const argv=[...fixedArgs];
 for(const [key,rule] of schemaEntries){
  const hasVal=Object.hasOwn(parsedArgs,key)&&parsedArgs[key]!==undefined&&parsedArgs[key]!==null;
  if(!hasVal){
   if(rule.required)throw lpsError('LPS_INVALID_ARGUMENTS',`Missing required argument "${key}"`);
   continue;
  }
  const val=parsedArgs[key];
  if(typeof val!==rule.type){
   throw lpsError('LPS_INVALID_ARGUMENTS',`Argument "${key}" must be ${rule.type}`);
  }
  if(rule.type==='string'){
   if(rule.maxLength&&val.length>rule.maxLength)throw lpsError('LPS_INVALID_ARGUMENTS',`Argument "${key}" exceeds maxLength ${rule.maxLength}`);
   if(rule.pattern&&!(new RegExp(rule.pattern)).test(val))throw lpsError('LPS_INVALID_ARGUMENTS',`Argument "${key}" failed pattern check`);
  }
  if(rule.enum&&!rule.enum.includes(val)){
   throw lpsError('LPS_INVALID_ARGUMENTS',`Argument "${key}" must be one of allowed enum values`);
  }
  if(rule.type==='boolean'){
   if(val&&rule.flag)argv.push(rule.flag);
   else if(rule.positional)argv.push(String(val));
  }else{
   if(rule.flag)argv.push(rule.flag,String(val));
   else if(rule.positional)argv.push(String(val));
  }
 }
 if(executionKind!=='executable'){
  for(const item of argv){
   if(PS_ARG_META_RE.test(item)){
    throw lpsError('LPS_SHELL_INJECTION_REJECTED','PowerShell metacharacters are forbidden in command arguments');
   }
  }
 }
 const effectiveDir=validateWorkingDirectory(workingDirectory??spec.default_working_directory??null);
 const allowedDirs=Array.isArray(spec.allowed_working_directories)?spec.allowed_working_directories:[];
 if(allowedDirs.length){
  if(!effectiveDir)throw lpsError('LPS_WORKING_DIR_DENIED','Working directory is required and must match allowlist');
  const normEff=normalizeDirPrefix(effectiveDir);
  const ok=allowedDirs.some(root=>{
   const normRoot=normalizeDirPrefix(root);
   return normEff===normRoot||normEff.startsWith(normRoot+'/');
  });
  if(!ok)throw lpsError('LPS_WORKING_DIR_DENIED',`Working directory "${effectiveDir}" is outside allowed roots`);
 }
 const timeoutSec=validateTimeoutSec(spec.timeout_sec);
 const compiledExecutable=executionKind==='executable'?rawExecutable:'powershell.exe';
 const compiledArgv=executionKind==='executable'?argv:['-NoProfile','-NonInteractive','-Command',rawExecutable,...argv];
 return Object.freeze({
  command_id:spec.id,
  command_revision:Number.isInteger(spec.revision)?spec.revision:1,
  execution_kind:executionKind,
  original_target:rawExecutable,
  executable:compiledExecutable,
  argv:Object.freeze(compiledArgv),
  args:parsedArgs,
  working_directory:effectiveDir,
  timeout_sec:timeoutSec,
 });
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
   executable:c.executable??null,
   execution_kind:c.execution_kind??'executable',
   fixed_args:Array.isArray(c.fixed_args)?c.fixed_args:[],
   arg_schema:c.arg_schema??{},
   default_working_directory:c.default_working_directory??null,
   allowed_working_directories:Array.isArray(c.allowed_working_directories)?c.allowed_working_directories:[],
   timeout_sec:c.timeout_sec??LPS_POLICY.defaultTaskTimeoutSec,
   revision:c.revision??1,
   registered_at:c.registered_at??null,
  })),
 },null,2);
}
