// S7 (PRD-05, PRD-15): Hardened Plugin Task Ledger with explicit state machine,
// actor/command/input-scoped idempotency keys, durable-worker attestation check,
// publish checkpoints, cancellation intent, and recovery.
import {createLocatedError} from '../artifact/text-security.mjs';
import {sha256} from '../stream/vendor/sha256.mjs';

const SCOPES=new Set(['SAME_DOCUMENT','BACKEND_PERSISTED']);
const STATES=new Set(['QUEUED','RUNNING','PUBLISHING','CANCEL_REQUESTED','DONE','FAILED','CANCELLED','INTERRUPTED']);
const TERMINAL_STATES=new Set(['DONE','FAILED','CANCELLED']);

const VALID_TRANSITIONS=Object.freeze({
 QUEUED:new Set(['RUNNING','CANCEL_REQUESTED','CANCELLED','FAILED','INTERRUPTED']),
 RUNNING:new Set(['PUBLISHING','DONE','FAILED','CANCEL_REQUESTED','CANCELLED','INTERRUPTED']),
 PUBLISHING:new Set(['DONE','FAILED','CANCEL_REQUESTED','INTERRUPTED']),
 CANCEL_REQUESTED:new Set(['CANCELLED','FAILED','DONE','INTERRUPTED']),
 INTERRUPTED:new Set(['QUEUED','RUNNING','PUBLISHING','CANCELLED','FAILED']),
 DONE:new Set(['DONE']),
 FAILED:new Set(['QUEUED','RUNNING','FAILED']),
 CANCELLED:new Set(['CANCELLED']),
});

/**
 * PRD-05: Build a strictly tenant/command/input-scoped idempotency key so
 * separate actors or differing inputs can never collide.
 */
export function makeScopedIdempotencyKey({actorId,command,inputDigest='',userKey=''}={}){
 if(!actorId||!command){
  throw createLocatedError('PLUGIN_INVALID_IDEMPOTENCY','modules/plugin-core/task-ledger.mjs:makeScopedIdempotencyKey','actorId and command are required');
 }
 const raw=JSON.stringify([String(actorId),String(command),String(inputDigest||''),String(userKey||'')]);
 return 'idem_'+sha256(new TextEncoder().encode(raw)).slice(0,32);
}

export function createPluginTaskLedger({storage=null,namespace='cluster:plugin-tasks:v1',now=Date.now,maxEntries=256}={}){
 const tasks=new Map();
 const byIdempotency=new Map();

 function persist(){
  if(!storage||typeof storage.setItem!=='function')return;
  const rows=[...tasks.values()];
  storage.setItem(namespace,JSON.stringify({schema:2,tasks:rows}));
 }

 function hydrate(){
  if(!storage||typeof storage.getItem!=='function')return;
  try{
   const raw=storage.getItem(namespace);
   if(!raw)return;
   const parsed=JSON.parse(raw);
   if((parsed?.schema!==1&&parsed?.schema!==2)||!Array.isArray(parsed.tasks))return;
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
  hasPersistentStorage:Boolean(storage&&typeof storage.getItem==='function'&&typeof storage.setItem==='function'),
  begin({
   taskId,
   operationId=null,
   actorId='local',
   plugin,
   action,
   executionScope='SAME_DOCUMENT',
   hasDurableWorker=false,
   idempotencyKey=null,
   initialState='RUNNING',
   quotaReservationId=null,
  }={}){
   if(!SCOPES.has(executionScope)){
    throw createLocatedError('PLUGIN_INVALID_TASK_SCOPE','modules/plugin-core/task-ledger.mjs:begin',`Unsupported execution_scope: ${executionScope}`);
   }
   // R2 §4 / PRD-05: BACKEND_PERSISTED must never be used as an unbacked label.
   if(executionScope==='BACKEND_PERSISTED'&&hasDurableWorker!==true){
    throw createLocatedError('PLUGIN_DURABLE_WORKER_REQUIRED','modules/plugin-core/task-ledger.mjs:begin','BACKEND_PERSISTED requires verified durable Worker/Lease/Heartbeat');
   }
   if(!STATES.has(initialState)){
    throw createLocatedError('PLUGIN_INVALID_TASK_STATE','modules/plugin-core/task-ledger.mjs:begin',`Unsupported state: ${initialState}`);
   }
   if(idempotencyKey&&byIdempotency.has(idempotencyKey)){
    const existing=tasks.get(byIdempotency.get(idempotencyKey));
    if(existing&&existing.actor_id===actorId){
     return Object.freeze({...existing,deduplicated:true});
    }
   }
   const id=taskId||`task_${crypto.randomUUID().replaceAll('-','')}`;
   const ts=new Date(now()).toISOString();
   const record=Object.freeze({
    task_id:id,
    operation_id:operationId||`op_${crypto.randomUUID().replaceAll('-','')}`,
    actor_id:String(actorId),
    plugin:String(plugin||'unknown'),
    action:String(action||'run'),
    execution_scope:executionScope,
    state:initialState,
    stage:initialState,
    result_ref:null,
    published_refs:Object.freeze([]),
    quota_reservation_id:quotaReservationId||null,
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
   const nextState=patch.state!==undefined?String(patch.state):current.state;
   if(!STATES.has(nextState)){
    throw createLocatedError('PLUGIN_INVALID_TASK_STATE','modules/plugin-core/task-ledger.mjs:update',`Unsupported state: ${nextState}`);
   }
   if(patch.state!==undefined&&nextState!==current.state&&!VALID_TRANSITIONS[current.state]?.has(nextState)){
    throw createLocatedError('PLUGIN_INVALID_TRANSITION','modules/plugin-core/task-ledger.mjs:update',`Illegal task transition ${current.state} -> ${nextState}`);
   }
   const next=Object.freeze({
    ...current,
    state:nextState,
    ...(patch.stage!==undefined?{stage:String(patch.stage)}:{stage:nextState}),
    ...(patch.result_ref!==undefined?{result_ref:patch.result_ref}:{}),
    ...(Array.isArray(patch.published_refs)?{published_refs:Object.freeze(patch.published_refs.slice())}:{}),
    ...(patch.quota_reservation_id!==undefined?{quota_reservation_id:patch.quota_reservation_id}:{}),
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
  findByIdempotencyKey:(key,actorId=null)=>{
   if(!key||!byIdempotency.has(key))return null;
   const rec=tasks.get(byIdempotency.get(key))||null;
   if(!rec)return null;
   if(actorId!==null&&rec.actor_id!==actorId)return null;
   return rec;
  },
  list:(actorId=null)=>Object.freeze([...tasks.values()].filter(r=>actorId===null||r.actor_id===actorId)),
  recover(){
   const recovered=[];
   for(const [id,rec] of tasks.entries()){
    if(!TERMINAL_STATES.has(rec.state)&&rec.execution_scope==='SAME_DOCUMENT'){
     const interrupted=Object.freeze({
      ...rec,
      state:rec.cancel_intent?'CANCELLED':'INTERRUPTED',
      stage:rec.cancel_intent?'CANCELLED':'INTERRUPTED',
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
