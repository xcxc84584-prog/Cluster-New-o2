// Actor-scoped LPS command store with idempotent registration, optimistic revision control,
// and one-time permission snapshot semantics independent of WPS (PR-05, PR-06).
import {LPS_POLICY} from '../core/ai-main-core.mjs';
import {LPS_MODES,lpsError,validateRootId} from './contracts.mjs';
import {validateLpsRootSpec} from './registry.mjs';

const VALID_MODE=new Set(LPS_MODES);

export function migrateLpsStore(raw){
 if(raw===null||raw===undefined)return {schema:1,revision:0,commands:[]};
 const parsed=typeof raw==='string'?JSON.parse(raw):raw;
 // Migrate v0 flat array snapshots cleanly without broadening permissions.
 if(Array.isArray(parsed)){
  const commands=[];
  const seen=new Set();
  for(const item of parsed){
   if(!item||typeof item!=='object')continue;
   const spec=validateLpsRootSpec({
    id:item.id,
    name:item.name||item.id,
    description:item.description||item.desc||'',
    source_command:item.source_command||null,
    execution_kind:item.execution_kind??'executable',
   });
   if(seen.has(spec.id))continue;
   seen.add(spec.id);
   const mode=VALID_MODE.has(item.permission||item.perm)?(item.permission||item.perm):'QUERY';
   commands.push({
    id:spec.id,
    name:spec.name,
    description:spec.description,
    permission:mode,
    inherited_from:spec.source_command,
    executable:spec.executable,
    execution_kind:spec.execution_kind,
    fixed_args:[...spec.fixed_args],
    arg_schema:{...spec.arg_schema},
    default_working_directory:spec.default_working_directory,
    allowed_working_directories:[...spec.allowed_working_directories],
    timeout_sec:spec.timeout_sec,
    registered_at:item.registered_at||new Date(0).toISOString(),
    registered_by:item.registered_by||'legacy',
    revision:Number.isInteger(item.revision)&&item.revision>=1?item.revision:1,
   });
  }
  return {schema:1,revision:1,commands};
 }
 if(!parsed||typeof parsed!=='object'||parsed.schema!==1||!Number.isSafeInteger(parsed.revision)||parsed.revision<0||!Array.isArray(parsed.commands)){
  throw lpsError('LPS_STORE_CORRUPTED','Invalid LPS command store schema');
 }
 return {
  schema:1,
  revision:parsed.revision,
  commands:parsed.commands.map(c=>{
   const spec=validateLpsRootSpec({
    id:c.id,
    name:c.name||c.id,
    description:c.description||'',
    source_command:c.inherited_from??c.source_command??null,
    executable:c.executable??null,
    execution_kind:c.execution_kind??'executable',
    fixed_args:c.fixed_args??null,
    arg_schema:c.arg_schema??null,
    default_working_directory:c.default_working_directory??null,
    allowed_working_directories:c.allowed_working_directories??null,
    timeout_sec:c.timeout_sec??null,
   });
   return {
    id:spec.id,
    name:spec.name,
    description:spec.description,
    permission:VALID_MODE.has(c.permission)?c.permission:'QUERY',
    inherited_from:spec.source_command,
    executable:spec.executable,
    execution_kind:spec.execution_kind,
    fixed_args:[...spec.fixed_args],
    arg_schema:{...spec.arg_schema},
    default_working_directory:spec.default_working_directory,
    allowed_working_directories:[...spec.allowed_working_directories],
    timeout_sec:spec.timeout_sec,
    registered_at:c.registered_at||new Date(0).toISOString(),
    registered_by:c.registered_by||null,
    revision:Number.isInteger(c.revision)&&c.revision>=1?c.revision:1,
   };
  }),
 };
}

export function createLpsCommandStore({storage,actorId,now=Date.now}){
 if(!storage||typeof storage.getItem!=='function'||typeof storage.setItem!=='function'){
  throw new TypeError('LPS_STORE_STORAGE_REQUIRED');
 }
 const storageKey='cluster-o2:lps-commands:'+String(actorId||'anonymous');
 let cachedRaw=undefined;
 let cachedDoc=null;
 let cachedById=null;

 function buildIndex(doc){
  const map=new Map();
  for(const c of doc.commands)map.set(c.id,c);
  return map;
 }

 function read(){
  let raw;
  try{raw=storage.getItem(storageKey);}catch{throw lpsError('LPS_STORE_UNAVAILABLE');}
  if(raw===cachedRaw&&cachedDoc)return {doc:cachedDoc,byId:cachedById};
  try{
   const doc=migrateLpsStore(raw);
   cachedRaw=raw;
   cachedDoc=doc;
   cachedById=buildIndex(doc);
   return {doc,byId:cachedById};
  }catch(err){throw err?.code?err:lpsError('LPS_STORE_CORRUPTED');}
 }

 function readMutable(){
  const {doc}=read();
  return {
   schema:doc.schema,
   revision:doc.revision,
   commands:doc.commands.map(c=>({...c,fixed_args:[...c.fixed_args],arg_schema:{...c.arg_schema},allowed_working_directories:[...c.allowed_working_directories]})),
  };
 }

 function write(next){
  const serialized=JSON.stringify(next);
  try{storage.setItem(storageKey,serialized);}catch{cachedRaw=undefined;cachedDoc=null;cachedById=null;throw lpsError('LPS_STORE_UNAVAILABLE');}
  cachedRaw=serialized;
  cachedDoc=next;
  cachedById=buildIndex(next);
  return next;
 }

 function checkRevision(doc,expectedRevision){
  if(expectedRevision!==undefined&&expectedRevision!==null&&doc.revision!==expectedRevision){
   throw lpsError('LPS_REVISION_CONFLICT',`Expected revision ${expectedRevision}, got ${doc.revision}`);
  }
 }

 function register({
  id,
  name,
  description='',
  sourceCommand=null,
  executable=null,
  executionKind='executable',
  fixedArgs=null,
  argSchema=null,
  defaultWorkingDirectory=null,
  allowedWorkingDirectories=null,
  timeoutSec=null,
  resolveSourcePermission=null,
  registeredBy=null,
  expectedRevision=null,
 }={}){
  const spec=validateLpsRootSpec({
   id,
   name,
   description,
   source_command:sourceCommand,
   executable,
   execution_kind:executionKind,
   fixed_args:fixedArgs,
   arg_schema:argSchema,
   default_working_directory:defaultWorkingDirectory,
   allowed_working_directories:allowedWorkingDirectories,
   timeout_sec:timeoutSec,
  });
  const doc=readMutable();
  checkRevision(doc,expectedRevision);
  // Idempotent duplicate protection: NEVER overwrite existing permission or metadata.
  if(doc.commands.some(c=>c.id===spec.id)){
   throw lpsError('LPS_COMMAND_ALREADY_EXISTS',`ROOT command "${spec.id}" is already registered`);
  }
  if(doc.commands.length>=LPS_POLICY.maxCommandsPerActor){
   throw lpsError('LPS_COMMAND_LIMIT_EXCEEDED',`Maximum ${LPS_POLICY.maxCommandsPerActor} ROOT commands reached`);
  }
  // One-time snapshot from source command; fail closed to QUERY if unavailable.
  let snapshotMode='QUERY';
  if(spec.source_command&&typeof resolveSourcePermission==='function'){
   try{
    const candidate=resolveSourcePermission(spec.source_command);
    if(VALID_MODE.has(candidate))snapshotMode=candidate;
   }catch{
    snapshotMode='QUERY';
   }
  }
  const entry={
   id:spec.id,
   name:spec.name,
   description:spec.description,
   permission:snapshotMode,
   inherited_from:spec.source_command,
   executable:spec.executable,
   execution_kind:spec.execution_kind,
   fixed_args:[...spec.fixed_args],
   arg_schema:{...spec.arg_schema},
   default_working_directory:spec.default_working_directory,
   allowed_working_directories:[...spec.allowed_working_directories],
   timeout_sec:spec.timeout_sec,
   registered_at:new Date(now()).toISOString(),
   registered_by:registeredBy?String(registeredBy):null,
   revision:1,
  };
  doc.commands.push(entry);
  doc.revision++;
  write(doc);
  return Object.freeze({...entry,store_revision:doc.revision});
 }

 function unregister(id,{expectedRevision=null}={}){
  const cleanId=validateRootId(id);
  const doc=readMutable();
  checkRevision(doc,expectedRevision);
  const idx=doc.commands.findIndex(c=>c.id===cleanId);
  if(idx<0)throw lpsError('LPS_COMMAND_NOT_FOUND',`ROOT command "${cleanId}" not found`);
  const [removed]=doc.commands.splice(idx,1);
  doc.revision++;
  write(doc);
  return Object.freeze({removed:Object.freeze(removed),store_revision:doc.revision});
 }

 function bulkDelete(ids,{expectedRevision=null}={}){
  if(!Array.isArray(ids)||!ids.length)return Object.freeze({deleted:[],store_revision:read().doc.revision});
  const targets=new Set(ids.map(validateRootId));
  const doc=readMutable();
  checkRevision(doc,expectedRevision);
  const deleted=[];
  doc.commands=doc.commands.filter(c=>{
   if(targets.has(c.id)){deleted.push(c.id);return false;}
   return true;
  });
  if(deleted.length){
   doc.revision++;
   write(doc);
  }
  return Object.freeze({deleted,store_revision:doc.revision});
 }

 function setPermission(id,mode,expectedRevision=null){
  const cleanId=validateRootId(id);
  if(!VALID_MODE.has(mode))throw lpsError('LPS_INVALID_PERMISSION',`Invalid mode: ${mode}`);
  const doc=readMutable();
  checkRevision(doc,expectedRevision);
  const item=doc.commands.find(c=>c.id===cleanId);
  if(!item)throw lpsError('LPS_COMMAND_NOT_FOUND',`ROOT command "${cleanId}" not found`);
  item.permission=mode;
  item.revision=(item.revision||1)+1;
  doc.revision++;
  write(doc);
  return Object.freeze({...item,store_revision:doc.revision});
 }

 function setAllPermissions(mode,expectedRevision=null){
  if(!VALID_MODE.has(mode))throw lpsError('LPS_INVALID_PERMISSION',`Invalid mode: ${mode}`);
  const doc=readMutable();
  checkRevision(doc,expectedRevision);
  for(const item of doc.commands){
   item.permission=mode;
   item.revision=(item.revision||1)+1;
  }
  doc.revision++;
  write(doc);
  return Object.freeze({updated:doc.commands.length,mode,store_revision:doc.revision});
 }

 function list({query='',filter=''}={}){
  const {doc}=read();
  const q=String(query||'').trim().toLocaleLowerCase();
  const f=String(filter||'').trim().toUpperCase();
  return doc.commands
   .filter(c=>(!f||f==='ALL'||c.permission===f)&&(!q||`${c.id} ${c.name} ${c.description}`.toLocaleLowerCase().includes(q)))
   .map(c=>Object.freeze({...c}));
 }

 function inspect(id){
  const cleanId=validateRootId(id);
  const found=read().byId.get(cleanId);
  return found?Object.freeze({...found}):null;
 }

 function state(){
  const {doc}=read();
  return Object.freeze({
   schema:doc.schema,
   revision:doc.revision,
   commands:Object.freeze(doc.commands.map(c=>Object.freeze({...c}))),
  });
 }

 return Object.freeze({
  storageKey,
  register,
  unregister,
  bulkDelete,
  setPermission,
  setAllPermissions,
  list,
  inspect,
  state,
 });
}
