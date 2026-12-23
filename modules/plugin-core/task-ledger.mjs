// S7 (PRD-34): Plugin Task Ledger for persistence, idempotency deduplication,
// explicit execution scope tagging, recovery, and cancellation intent.
// Local tasks are explicitly tagged SAME_DOCUMENT and never pretend to keep
// executing after a browser tab closes.
import {createLocatedError} from '../artifact/text-security.mjs';

const SCOPES=new Set(['SAME_DOCUMENT','BACKEND_PERSISTED']);
const TERMINAL_STATES=new Set(['DONE','FAILED','CANCELLED']);

export function createPluginTaskLedger({storage=null,namespace='cluster:plugin-tasks:v1',now=Date.now,maxEntries=256}={}){
 const tasks=new Map();
 const byIdempotency=new Map();

 function persist(){
  if(!storage||typeof storage.setItem!=='function')return;
  const rows=[...tasks.values()];
  storage.setItem(namespace,JSON.stringify({schema:1,tasks:rows}));
 }

 function hydrate(){
  if(!storage||typeof storage.getItem!=='function')return;
  try{
   const raw=storage.getItem(namespace);
   if(!raw)return;
   const parsed=JSON.parse(raw);
   if(parsed?.schema!==1||!Array.isArray(parsed.tasks))return;
   for(const rec of parsed.tasks){
    if(rec&&typeof rec.task_id==='string'){
     tasks.set(rec.task_id,rec);
     if(rec.idempotency_key)byIdempotency.set(rec.idempotency_key,rec.task_id);
    }
   }
  }catch{/* Ignore corrupt local cache entries; recover() exposes clean state. */}
 }

 hydrate();

 return Object.freeze({
  begin({taskId,operationId=null,plugin,action,executionScope='SAME_DOCUMENT',idempotencyKey=null}={}){
   if(!SCOPES.has(executionScope)){
    throw createLocatedError('PLUGIN_INVALID_TASK_SCOPE','modules/plugin-core/task-ledger.mjs:begin',`Unsupported execution_scope: ${executionScope}`);
   }
   if(idempotencyKey&&byIdempotency.has(idempotencyKey)){
    const existing=tasks.get(byIdempotency.get(idempotencyKey));
    if(existing){
     return Object.freeze({...existing,deduplicated:true});
    }
   }
   const id=taskId||`task_${crypto.randomUUID().replaceAll('-','')}`;
   const ts=new Date(now()).toISOString();
   const record=Object.freeze({
    task_id:id,
    operation_id:operationId||`op_${crypto.randomUUID().replaceAll('-','')}`,
    plugin:String(plugin||'unknown'),
    action:String(action||'run'),
    execution_scope:executionScope,
    state:'RUNNING',
    result_ref:null,
    idempotency_key:idempotencyKey||null,
    cancel_intent:false,
    error_code:null,
    created_at:ts,
    updated_at:ts,
   });
   tasks.set(id,record);
   if(idempotencyKey)byIdempotency.set(idempotencyKey,id);
   while(tasks.size>maxEntries){
    const oldest=tasks.keys().next().value;
    const oldRec=tasks.get(oldest);
    if(oldRec?.idempotency_key)byIdempotency.delete(oldRec.idempotency_key);
    tasks.delete(oldest);
   }
   persist();
   return Object.freeze({...record,deduplicated:false});
  },
  update(taskId,patch={}){
   const current=tasks.get(taskId);
   if(!current)throw createLocatedError('PLUGIN_TASK_NOT_FOUND','modules/plugin-core/task-ledger.mjs:update',`Unknown task: ${taskId}`);
   const next=Object.freeze({
    ...current,
    ...(patch.state!==undefined?{state:String(patch.state)}:{}),
    ...(patch.result_ref!==undefined?{result_ref:patch.result_ref}:{}),
    ...(patch.error_code!==undefined?{error_code:patch.error_code}:{}),
    ...(patch.cancel_intent!==undefined?{cancel_intent:Boolean(patch.cancel_intent)}:{}),
    updated_at:new Date(now()).toISOString(),
   });
   tasks.set(taskId,next);
   persist();
   return next;
  },
  requestCancel(taskId){
   const current=tasks.get(taskId);
   if(!current)return null;
   if(TERMINAL_STATES.has(current.state))return current;
   return this.update(taskId,{cancel_intent:true,state:'CANCEL_REQUESTED'});
  },
  get:taskId=>tasks.get(taskId)||null,
  findByIdempotencyKey:key=>key&&byIdempotency.has(key)?tasks.get(byIdempotency.get(key))||null:null,
  list:()=>Object.freeze([...tasks.values()]),
  recover(){
   const recovered=[];
   for(const [id,rec] of tasks.entries()){
    if(!TERMINAL_STATES.has(rec.state)&&rec.execution_scope==='SAME_DOCUMENT'){
     const interrupted=Object.freeze({
      ...rec,
      state:rec.cancel_intent?'CANCELLED':'INTERRUPTED',
      updated_at:new Date(now()).toISOString(),
     });
     tasks.set(id,interrupted);
     recovered.push(interrupted);
    }else{
     recovered.push(rec);
    }
   }
   persist();
   return Object.freeze(recovered);
  },
 });
}
